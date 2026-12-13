import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryHub } from '../memory.mjs';
import { transportContract } from './contract.mjs';

transportContract('memory', async () => {
  const hub = createMemoryHub();
  return { connect: () => hub.connect({ sender: 'pa' }), settle: async () => {} };
});

test('subscribers get the sender of a sender-bound connection, else undefined', async () => {
  const hub = createMemoryHub();
  const seen = [];
  hub.connect().subscribe({ onPayload: (p, s) => seen.push([p[0], s]), onReady() {}, onLost() {} });
  await hub.connect({ sender: 'pa' }).send(Uint8Array.of(1));
  await hub.connect().send(Uint8Array.of(2));
  assert.deepEqual(seen, [[1, 'pa'], [2, undefined]]);
});

test('held payloads arrive only after release, in send order', async () => {
  const hub = createMemoryHub({ held: true });
  const a = hub.connect(), b = hub.connect();
  const seen = [];
  b.subscribe({ onPayload: (p) => seen.push(p[0]), onReady() {}, onLost() {} });
  await a.send(Uint8Array.of(1));
  await b.send(Uint8Array.of(2));
  await a.send(Uint8Array.of(3));
  assert.deepEqual(seen, []);
  hub.release(2);
  assert.deepEqual(seen, [1, 2]);
  hub.release();
  assert.deepEqual(seen, [1, 2, 3]);
});

test('a send made during delivery waits until the current payload has reached everyone', async () => {
  const hub = createMemoryHub();
  const a = hub.connect();
  const log = [];
  a.subscribe({ onPayload: (p) => { log.push('A' + p[0]); if (p[0] === 1) a.send(Uint8Array.of(3)); }, onReady() {}, onLost() {} });
  a.subscribe({ onPayload: (p) => log.push('B' + p[0]), onReady() {}, onLost() {} });
  await a.send(Uint8Array.of(1));
  assert.deepEqual(log, ['A1', 'B1', 'A3', 'B3']);
});
