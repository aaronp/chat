import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBus, createChat } from '../store.mjs';
import * as c from '../commands.mjs';
import * as index from '../index.mjs';
import { newId } from '../commands.mjs';

let n = 0;
const mk = (bus) => createChat({ chat: 'c', bus, newId: () => 'i' + ++n, now: () => 1 });
const send = (chat, name, input) => { const r = c[name](chat.state(), input, chat.ctx); assert.equal(r.error, undefined); chat.send(r.event); };

test('two chats on one bus end deep-equal', () => {
  const bus = createBus();
  const a = mk(bus), b = mk(bus);
  send(a, 'join', { author: 'p1', name: 'Ada' });
  send(b, 'join', { author: 'p2', name: 'Bo' });
  send(a, 'say', { author: 'p1', text: 'hi' });
  assert.deepEqual(a.state(), b.state());
  assert.equal(a.events().length, 3);
  assert.deepEqual(a.events(), b.events());
});

test('send does not change state until the bus delivers', () => {
  const sent = [];
  const chat = mk({ publish: (e) => sent.push(e), join: () => () => {} });
  send(chat, 'join', { author: 'p1', name: 'Ada' });
  assert.equal(sent.length, 1);
  assert.equal(chat.events().length, 0);
});

test('subscribers get the event, the state before and the state after', () => {
  const bus = createBus();
  const chat = mk(bus);
  const seen = [];
  const off = chat.subscribe((e, before, after) => seen.push([e.kind, before.log.seq, after.log.seq]));
  send(chat, 'join', { author: 'p1', name: 'Ada' });
  off();
  send(chat, 'say', { author: 'p1', text: 'hi' });
  assert.deepEqual(seen, [['participant.joined', 0, 1]]);
});

test('an event that would be rejected still reaches every chat, and all record the same rejection', () => {
  const bus = createBus();
  const a = mk(bus), b = mk(bus);
  send(a, 'join', { author: 'p1', name: 'Ada' });
  const late = { v: 1, id: 'dup', chat: 'c', room: null, author: 'p1', at: 0, kind: 'pin.added', data: { message: 'none' } };
  bus.publish(late);
  assert.equal(a.state().log.rejected.length, 1);
  assert.deepEqual(a.state(), b.state());
  assert.equal(b.events().at(-1), late);
});

test('the bus delivers in publish order, queues reentrant publishes, and a late joiner misses history', () => {
  const bus = createBus();
  const log = [];
  bus.join((e) => { log.push('A' + e); if (e === 1) bus.publish(3); });
  bus.publish(1);
  const off = bus.join((e) => log.push('B' + e));
  bus.join((e) => { if (e === 2) bus.publish(4); });
  bus.publish(2);
  assert.deepEqual(log, ['A1', 'A3', 'A2', 'B2', 'A4', 'B4']);
  off();
  bus.publish(5);
  assert.equal(log.at(-1), 'A5');
});

test('newId is unique and index re-exports the API', () => {
  assert.equal(new Set(Array.from({ length: 1000 }, newId)).size, 1000);
  for (const k of ['commands', 'createChat', 'createBus', 'newId', 'replay', 'apply', 'initialState', 'isRejected', 'parseBody', 'inferEffect', 'DeliverySchema', 'EFFECTS', 'MAX_EVENT_BYTES', 'visibility', 'rooms', 'messages', 'outcomes']) {
    assert.ok(k in index, k);
  }
});
