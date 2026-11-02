// The transport contract against a real local relay. Needs the local server from README.md ("Running on relay":
// `spacetime start --listen-addr 127.0.0.1:3010 --data-dir "$(mktemp -d)"`) and `make relay-setup` (auth off), so it is
// not named *.test.mjs and `make test` skips it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { transportContract } from './contract.mjs';
import { connectRelay, provision, listChats } from '../relay.mjs';
import { connect } from '../../vendor/relay-client.js';
import { DEFAULT_SERVER, DEFAULT_DB, randomRelayId, addressKey } from '../relay-link.mjs';

const fresh = () => ({ server: DEFAULT_SERVER, db: DEFAULT_DB, group: randomRelayId('g'), topic: randomRelayId('t') });
const until = async (ok, what) => {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await ok()) return;
  assert.fail(`timed out waiting for ${what}`);
};

transportContract('relay', async () => {
  const link = fresh();
  await provision(link);
  const probe = await connect({ uri: link.server, db: link.db });
  const subs = new Set();
  const opened = [];
  // Settled: a probe sees N messages stored, and every live subscription has been ready and given all N.
  const settle = async () => {
    let steady = 0;
    await until(async () => {
      const n = (await probe.pull(addressKey(link))).length;
      const done = [...subs].every((s) => s.ready && s.count === n);
      steady = done ? steady + 1 : 0;
      return steady >= 3;
    }, 'delivery to settle');
  };
  const connectOne = async () => {
    const t = await connectRelay(link);
    opened.push(t);
    return {
      // A send racing a subscribe may land in its history or after it, and either is right. The contract tests mean
      // "after", so a send waits until every live subscription is ready.
      send: async (p) => { await until(() => [...subs].every((s) => s.ready), 'subscriptions to be ready'); return t.send(p); },
      subscribe(h) {
        const s = { ready: false, count: 0 };
        subs.add(s);
        const stop = t.subscribe({
          ...h,
          onPayload: (p) => { s.count++; h.onPayload(p); },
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

test('provision reuses an existing group', async () => {
  const link = fresh();
  await provision(link);
  await provision({ ...link, topic: randomRelayId('t') });
});

test('provision on an existing topic rejects, naming it', async () => {
  const link = fresh();
  await provision(link);
  await assert.rejects(provision(link), (e) => e.message.includes(addressKey(link)));
});

test('subscribing to a missing topic reports through onLost, naming it', async () => {
  const link = fresh();
  const t = await connectRelay(link);
  const lost = [];
  t.subscribe({ onPayload() {}, onReady() { lost.push('ready'); }, onLost: (r) => lost.push(r) });
  await until(() => lost.length, 'onLost');
  await new Promise((r) => setTimeout(r, 100));
  t.close();
  assert.equal(lost.length, 1);
  assert.match(lost[0], new RegExp(addressKey(link).replace('.', '\\.')));
});

test('closing a transport fires no onLost', async () => {
  const link = fresh();
  await provision(link);
  const t = await connectRelay(link);
  t.subscribe({ onPayload() {}, onLost: () => assert.fail('close() is not a loss') });
  t.close();
  await new Promise((r) => setTimeout(r, 200));
});

test('a second stop is harmless', async () => {
  const link = fresh();
  await provision(link);
  const t = await connectRelay(link);
  let ready = false;
  const stop = t.subscribe({ onPayload() {}, onReady: () => { ready = true; }, onLost: () => assert.fail('stop is not a loss') });
  await until(() => ready, 'ready');
  stop();
  stop();
  t.close();
});

test('a dropped connection reports through onLost once, and stop and close afterwards do not throw', async () => {
  const link = fresh();
  await provision(link);
  const sockets = new Set();
  const proxy = net.createServer((down) => {
    const up = net.connect(3010, '127.0.0.1');
    for (const s of [down, up]) { sockets.add(s); s.on('error', () => {}); s.on('close', () => { sockets.delete(s); down.destroy(); up.destroy(); }); }
    down.pipe(up); up.pipe(down);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  try {
    const t = await connectRelay({ ...link, server: `ws://127.0.0.1:${proxy.address().port}` });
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
  const link = fresh();
  await provision(link);
  const probe = await connect({ uri: link.server, db: link.db });
  const senders = await Promise.all([1, 2, 3, 4].map(() => connectRelay(link)));
  const subscriber = async () => {
    const t = await connectRelay(link), got = [];
    t.subscribe({ onPayload: (p) => got.push(p.join()), onLost: (r) => assert.fail(r) });
    return { t, got };
  };
  const early = [await subscriber(), await subscriber()];
  const burst = Promise.all(senders.map(async (t, i) => { for (let n = 0; n < 15; n++) await t.send(Uint8Array.of(i, n)); }));
  await new Promise((r) => setTimeout(r, 40));
  const late = await subscriber();
  await burst;
  const everyone = [...early, late];
  let want = [];
  await until(async () => {
    want = (await probe.pull(addressKey(link))).map((m) => [...m.payload].join());
    return want.length === 60 && everyone.every((s) => s.got.length >= 60);
  }, 'all 60 messages everywhere');
  await new Promise((r) => setTimeout(r, 150));
  for (const s of everyone) assert.deepEqual(s.got, want);
  for (const t of [...senders, ...everyone.map((s) => s.t)]) t.close();
  probe.close();
});

test('connecting to a closed port rejects', async () => {
  await assert.rejects(connectRelay({ ...fresh(), server: 'ws://127.0.0.1:1' }));
});

test('listChats returns each topic\'s first payload, and null for an empty one', async () => {
  const link = fresh();
  const other = { ...link, topic: randomRelayId('t') };
  await provision(link);
  await provision(other);
  const t = await connectRelay(link);
  await t.send(Uint8Array.of(7, 8));
  await t.send(Uint8Array.of(9));
  t.close();
  const chats = await listChats(link);
  const byTopic = Object.fromEntries(chats.map((c) => [c.topic, c.firstPayload && [...c.firstPayload]]));
  assert.deepEqual(byTopic, { [link.topic]: [7, 8], [other.topic]: null });
});
