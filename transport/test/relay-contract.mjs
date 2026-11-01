// The transport contract against a real local relay. Needs `spacetime start --listen-addr 127.0.0.1:3010` and
// `make relay-setup` (auth off), so it is not named *.test.mjs and `make test` skips it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('a connection lost under a subscriber reports through onLost, but not our own close', async () => {
  const link = fresh();
  await provision(link);
  const a = await connectRelay(link), b = await connectRelay(link);
  const lost = [];
  a.subscribe({ onPayload() {}, onLost: (r) => lost.push(r) });
  b.subscribe({ onPayload() {}, onLost: () => assert.fail('close() is not a loss') });
  b.close();
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(lost, []);
  a.close();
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
