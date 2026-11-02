// Relay transport. `send` is relay's send; order comes from relay's message IDs. `subscribe` pulls the history sorted,
// then treats each `watch` insert only as a signal to pull what follows the last delivered ID, because `watch` alone
// doesn't promise the order of existing messages. Pulls run one at a time; a signal that arrives meanwhile queues one more.
import { connect } from '../vendor/relay-client.js';
import { addressKey } from './relay-link.mjs';

// The client never reports a refused socket, so a dead server would hang `connect` forever.
const CONNECT_TIMEOUT_MS = 8000;
function open(link) {
  const attempt = connect({ uri: link.server, db: link.db });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`could not connect to ${link.server}`));
      attempt.then((c) => c.close(), () => {}); // it may still arrive; don't leave it open
    }, CONNECT_TIMEOUT_MS);
  });
  return Promise.race([attempt, timeout]).finally(() => clearTimeout(timer));
}
const reason = (e) => (e instanceof Error ? e.message : String(e));

export async function connectRelay(link) {
  const client = await open(link);
  const addr = addressKey(link);
  const subs = new Map(); // fail -> sync, one per live subscription
  let closing = false;
  client.closed.then(() => { if (!closing) for (const fail of [...subs.keys()]) fail('connection closed'); });

  return {
    // Resolves once the payload has also reached this transport's own subscriptions, as the in-memory one does.
    // ponytail: one extra pull per send per subscription; fine at chat size.
    async send(payload) {
      await client.send(addr, payload);
      await Promise.all([...subs.values()].map((sync) => sync()));
    },
    subscribe({ onPayload, onReady, onLost }) {
      let stopped = false, pulling = false, queued = false, ready = false, last;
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
      async function run() {
        try {
          do {
            queued = false;
            const batch = await client.pull(addr, last === undefined ? {} : { afterId: last });
            for (const m of batch) {
              if (stopped) return;
              last = m.id;
              onPayload(m.payload);
            }
            if (stopped) return;
            if (!ready) { ready = true; onReady?.(); }
          } while (queued);
        } catch (e) { fail(reason(e)); } finally { pulling = false; }
      }
      subs.set(fail, () => (stopped ? undefined : pull()));
      // ponytail: one snapshot per message; switch to trusting watch order if relay promises it.
      unwatch = client.watch(addr, () => void pull(), (e) => fail(reason(e)));
      void pull();
      return stop;
    },
    close() { closing = true; client.close(); },
  };
}

// Runs fn on a connection of its own, closed afterwards even when fn throws.
async function withClient(link, fn) {
  const client = await open(link);
  try { return await fn(client); } finally { client.close(); }
}

export const provision = ({ server, db, group, topic }) => withClient({ server, db }, async (client) => {
  try { await client.createGroup(group, { createTopicPolicies: [] }); }
  catch (e) { if (!reason(e).includes(`group "${group}" already exists`)) throw e; }
  await client.createTopic(addressKey({ group, topic }), { readPolicies: [], writePolicies: [] });
});

export const listChats = ({ server, db, group }) => withClient({ server, db }, async (client) =>
  Promise.all((await client.listTopics(group)).map(async (t) => ({
    topic: t.name,
    firstPayload: (await client.pull(t.address, { limit: 1 }))[0]?.payload ?? null,
  }))));
