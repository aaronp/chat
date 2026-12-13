// Room transport: one anonymous relay room (relay client 2.0 `shared`). Payloads are each verified message's bytes,
// passed up with its signer's address. `subscribe` pulls the history sorted, then treats each `watch` delivery only as
// a signal to pull again and deliver IDs above the last delivered, because `watch` alone doesn't promise the order of
// existing messages. Pulls run one at a time; a signal that arrives meanwhile queues one more.
import { connect, privateKeySigner, generatePrivateKey } from '../vendor/relay-client.js';

export { privateKeySigner, generatePrivateKey };

// The client never reports a refused socket, so a dead server would hang `connect` forever.
const CONNECT_TIMEOUT_MS = 8000;
function open({ server, db }) {
  const attempt = connect({ uri: server, db });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`could not connect to ${server}`));
      attempt.then((c) => c.close(), () => {}); // it may still arrive; don't leave it open
    }, CONNECT_TIMEOUT_MS);
  });
  return Promise.race([attempt, timeout]).finally(() => clearTimeout(timer));
}
const reason = (e) => (e instanceof Error ? e.message : String(e));

export async function connectRoom({ phrase, code, server, db, identity }) {
  const client = await open({ server, db });
  let room;
  try { room = await client.shared(phrase, { code, identity }); } catch (e) { client.close(); throw e; }
  const subs = new Map(); // fail -> sync, one per live subscription
  let closing = false;
  client.closed.then(() => { if (!closing) for (const fail of [...subs.keys()]) fail('connection closed'); });

  return {
    address: room.address,
    sender: identity.address.toLowerCase(),
    // Rejects with relay's text (size, rate, storage). Resolves once the payload has also reached this transport's own
    // subscriptions, as the in-memory one does. ponytail: one extra pull per send per subscription; fine at chat size.
    async send(payload) {
      await room.send(payload, { contentType: 'application/json' });
      await Promise.all([...subs.values()].map((sync) => sync()));
    },
    subscribe({ onPayload, onReady, onLost }) {
      let stopped = false, pulling = false, queued = false, ready = false, last = -1n;
      let unwatch = () => {};
      const stop = () => { if (stopped) return; stopped = true; subs.delete(fail); unwatch(); };
      const fail = (why) => { if (stopped || closing) return; stop(); onLost?.(why); };
      let current = Promise.resolve();
      // Resolves once a pull that began after this call has delivered; never rejects.
      function pull() {
        if (pulling) { queued = true; return current; }
        pulling = true;
        return (current = run());
      }
      // ponytail: a room pull has no afterId, so each one fetches and decrypts the whole room; fine while rooms stay
      // small (retention and the shared rate limit cap them).
      async function run() {
        try {
          do {
            queued = false;
            for (const m of await room.pull()) {
              if (stopped) return;
              if (m.id <= last) continue;
              last = m.id;
              onPayload(m.bytes, m.publicKey);
            }
            if (stopped) return;
            if (!ready) { ready = true; onReady?.(); }
          } while (queued);
        } catch (e) { fail(reason(e)); } finally { pulling = false; }
      }
      subs.set(fail, () => (stopped ? undefined : pull()));
      unwatch = room.watch(() => void pull(), (e) => fail(reason(e)));
      void pull();
      return stop;
    },
    close() { closing = true; client.close(); },
  };
}

export async function roomLimits({ server, db }) {
  const client = await open({ server, db });
  try {
    const { retentionSecs, maxPayload } = (await client.limits()).shared;
    return { retentionSecs, maxPayload };
  } finally { client.close(); }
}
