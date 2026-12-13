// The transport contract for rooms against a real local relay: the parent repo's `make dev` (ws://127.0.0.1:3025,
// aaronp-relay). Not named *.test.mjs, so `make test` skips it; `make relay-test` runs it.
// The server's shared rate limit (60 posts a minute across all rooms) covers this whole file, which sends about 35:
// wait a minute between runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { transportContract } from './contract.mjs';
import { connectRoom, roomLimits, privateKeySigner, generatePrivateKey } from '../room.mjs';
import { connect } from '../../vendor/relay-client.js';
import { randomPhrase } from '../room-link.mjs';

const PORT = 3025;
const SERVER = `ws://127.0.0.1:${PORT}`, DB = 'aaronp-relay';
const fresh = () => ({ phrase: randomPhrase(), server: SERVER, db: DB });
const identity = () => privateKeySigner(generatePrivateKey());
const join = (room) => connectRoom({ ...room, identity: identity() });
const until = async (ok, what) => {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await ok()) return;
  assert.fail(`timed out waiting for ${what}`);
};
// A plain client reading the room, to count what is stored.
const probeRoom = async (room) => {
  const client = await connect({ uri: room.server, db: room.db });
  const shared = await client.shared(room.phrase, { code: room.code, identity: identity() });
  return { pull: () => shared.pull(), close: () => client.close() };
};

transportContract('room', async () => {
  const room = fresh();
  const probe = await probeRoom(room);
  const subs = new Set();
  const opened = [];
  // Settled: a probe sees N messages stored, and every live subscription has been ready and given all N.
  const settle = async () => {
    let steady = 0;
    await until(async () => {
      const n = (await probe.pull()).length;
      const done = [...subs].every((s) => s.ready && s.count === n);
      steady = done ? steady + 1 : 0;
      return steady >= 3;
    }, 'delivery to settle');
  };
  const connectOne = async () => {
    const t = await join(room);
    opened.push(t);
    return {
      sender: t.sender,
      // A send racing a subscribe may land in its history or after it, and either is right. The contract tests mean
      // "after", so a send waits until every live subscription is ready.
      send: async (p) => { await until(() => [...subs].every((s) => s.ready), 'subscriptions to be ready'); return t.send(p); },
      subscribe(h) {
        const s = { ready: false, count: 0 };
        subs.add(s);
        const stop = t.subscribe({
          ...h,
          onPayload: (p, sender) => { s.count++; h.onPayload(p, sender); },
          onReady: () => { s.ready = true; h.onReady?.(); },
        });
        return () => { subs.delete(s); stop(); };
      },
      close: () => t.close(),
    };
  };
  test.after(() => { for (const t of opened) t.close(); probe.close(); });
  return { connect: connectOne, settle };
});

test('sender is the identity\'s lowercase address, and each payload carries its own signer', async () => {
  const room = fresh();
  const keys = [identity(), identity()];
  const [a, b] = await Promise.all(keys.map((k) => connectRoom({ ...room, identity: k })));
  assert.equal(a.sender, keys[0].address.toLowerCase());
  const seen = [];
  let ready = false;
  a.subscribe({ onPayload: (p, s) => seen.push(s), onReady: () => { ready = true; }, onLost: (r) => assert.fail(r) });
  await until(() => ready, 'ready');
  await a.send(Uint8Array.of(1));
  await b.send(Uint8Array.of(2));
  await until(() => seen.length === 2, 'both payloads');
  assert.deepEqual(seen, [a.sender, b.sender]);
  a.close(); b.close();
});

test('a payload over the room limit rejects with relay\'s text, and nothing is delivered', async () => {
  const t = await join(fresh());
  const seen = [];
  let ready = false;
  t.subscribe({ onPayload: (p) => seen.push([...p]), onReady: () => { ready = true; }, onLost: (r) => assert.fail(r) });
  await until(() => ready, 'ready');
  await assert.rejects(t.send(new Uint8Array(5000)), /payload too large/);
  await t.send(Uint8Array.of(9)); // resolves once delivered here, so anything before it has arrived too
  assert.deepEqual(seen, [[9]]);
  t.close();
});

test('roomLimits gives the shared retention and payload limit', async () => {
  const { retentionSecs, maxPayload } = await roomLimits({ server: SERVER, db: DB });
  assert.ok(Number.isInteger(retentionSecs) && retentionSecs >= 0);
  assert.ok(Number.isInteger(maxPayload) && maxPayload > 0);
});

test('closing a transport fires no onLost', async () => {
  const t = await join(fresh());
  t.subscribe({ onPayload() {}, onLost: () => assert.fail('close() is not a loss') });
  t.close();
  await new Promise((r) => setTimeout(r, 200));
});

test('a second stop is harmless', async () => {
  const t = await join(fresh());
  let ready = false;
  const stop = t.subscribe({ onPayload() {}, onReady: () => { ready = true; }, onLost: () => assert.fail('stop is not a loss') });
  await until(() => ready, 'ready');
  stop();
  stop();
  t.close();
});

test('a dropped connection reports through onLost once, and stop and close afterwards do not throw', async () => {
  const sockets = new Set();
  const proxy = net.createServer((down) => {
    const up = net.connect(PORT, '127.0.0.1');
    for (const s of [down, up]) { sockets.add(s); s.on('error', () => {}); s.on('close', () => { sockets.delete(s); down.destroy(); up.destroy(); }); }
    down.pipe(up); up.pipe(down);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  try {
    const t = await join({ ...fresh(), server: `ws://127.0.0.1:${proxy.address().port}` });
    const lost = [];
    let ready = false;
    const stop = t.subscribe({ onPayload() {}, onReady: () => { ready = true; }, onLost: (r) => lost.push(r) });
    await until(() => ready, 'ready');
    for (const s of sockets) s.destroy();
    await until(() => lost.length, 'onLost');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(lost.length, 1);
    assert.equal(typeof lost[0], 'string');
    assert.ok(lost[0]);
    stop();
    t.close();
  } finally { proxy.close(); }
});

test('concurrent senders and a mid-burst subscriber each get relay\'s ID order, no gaps or duplicates', async () => {
  const room = fresh();
  const probe = await probeRoom(room);
  const senders = await Promise.all([1, 2, 3].map(() => join(room)));
  const subscriber = async () => {
    const t = await join(room), got = [];
    t.subscribe({ onPayload: (p) => got.push(p.join()), onLost: (r) => assert.fail(r) });
    return { t, got };
  };
  const everyone = [await subscriber(), await subscriber()];
  try {
    const burst = Promise.all(senders.map(async (t, i) => { for (let n = 0; n < 5; n++) await t.send(Uint8Array.of(i, n)); }));
    await new Promise((r) => setTimeout(r, 40));
    everyone.push(await subscriber()); // mid-burst
    await burst;
    let want = [];
    await until(async () => {
      want = (await probe.pull()).map((m) => [...m.bytes].join());
      return want.length === 15 && everyone.every((s) => s.got.length >= 15);
    }, 'all 15 messages everywhere');
    await new Promise((r) => setTimeout(r, 150));
    for (const s of everyone) assert.deepEqual(s.got, want);
  } finally {
    for (const t of [...senders, ...everyone.map((s) => s.t)]) t.close();
    probe.close();
  }
});

test('connecting to a closed port rejects', async () => {
  await assert.rejects(join({ ...fresh(), server: 'ws://127.0.0.1:1' }));
});
