import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChat, decodeEvent, encodeEvent } from '../store.mjs';
import * as c from '../commands.mjs';
import * as index from '../index.mjs';
import { newId } from '../commands.mjs';
import { participants } from '../index.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';

let n = 0;
const mk = (hub) => createChat({ chat: 'c', transport: hub.connect(), newId: () => 'i' + ++n, now: () => 1 });
const send = (chat, name, input) => { const r = c[name](chat.state(), input, chat.ctx); assert.equal(r.error, undefined); chat.send(r.event); };

test('two chats on one hub end deep-equal', () => {
  const hub = createMemoryHub();
  const a = mk(hub), b = mk(hub);
  send(a, 'join', { author: 'p1', name: 'Ada' });
  send(b, 'join', { author: 'p2', name: 'Bo' });
  send(a, 'say', { author: 'p1', text: 'hi' });
  assert.deepEqual(a.state(), b.state());
  assert.equal(a.events().length, 3);
  assert.deepEqual(a.events(), b.events());
});

test('send does not change state until the transport delivers', () => {
  const hub = createMemoryHub({ held: true });
  const chat = mk(hub);
  send(chat, 'join', { author: 'p1', name: 'Ada' });
  assert.equal(chat.events().length, 0);
  hub.release();
  assert.equal(chat.events().length, 1);
});

test('subscribers get the event, the state before and the state after', () => {
  const chat = mk(createMemoryHub());
  const seen = [];
  const off = chat.subscribe((e, before, after) => seen.push([e.kind, before.log.seq, after.log.seq]));
  send(chat, 'join', { author: 'p1', name: 'Ada' });
  off();
  send(chat, 'say', { author: 'p1', text: 'hi' });
  assert.deepEqual(seen, [['participant.joined', 0, 1]]);
});

test('an event that would be rejected still reaches every chat, and all record the same rejection', async () => {
  const hub = createMemoryHub();
  const a = mk(hub), b = mk(hub);
  send(a, 'join', { author: 'p1', name: 'Ada' });
  const late = { v: 1, id: 'dup', chat: 'c', room: null, author: 'p1', at: 0, kind: 'pin.added', data: { message: 'none' } };
  await a.send(late);
  assert.equal(a.state().log.rejected.length, 1);
  assert.deepEqual(a.state(), b.state());
  assert.deepEqual(b.events().at(-1), late);
});

test('a payload that is not JSON is dropped and the chat carries on', async () => {
  const hub = createMemoryHub();
  const other = hub.connect();
  const chat = createChat({ chat: 'c', transport: hub.connect(), newId: () => 'e1', now: () => 1 });
  await other.send(Uint8Array.of(0xff, 0xfe));
  assert.equal(chat.dropped().length, 1);
  assert.equal(chat.events().length, 0);
  send(chat, 'join', { author: 'p1', name: 'Ada' });
  assert.equal(participants.list(chat.state()).length, 1);
});

test('an event whose author is not the transport sender is dropped', async () => {
  const hub = createMemoryHub();
  const a = hub.connect({ sender: 'pa' });
  const chat = createChat({ chat: 'c', transport: hub.connect({ sender: 'pb' }), newId: () => 'e1', now: () => 1 });
  await a.send(encodeEvent({ kind: 'participant.joined', author: 'pa', name: 'Ada' }));
  assert.equal(chat.events().length, 1);
  await a.send(encodeEvent({ kind: 'participant.joined', author: 'pb', name: 'Bo' }));
  assert.equal(chat.events().length, 1);
  assert.equal(chat.dropped().length, 1);
  assert.equal(chat.dropped()[0].reason, 'author does not match sender');
});

test('with no sender, authors are not checked', async () => {
  const hub = createMemoryHub();
  const chat = mk(hub);
  await hub.connect().send(encodeEvent({ kind: 'participant.joined', author: 'pz', name: 'Zed' }));
  assert.equal(chat.events().length, 1);
  assert.equal(chat.dropped().length, 0);
});

test('JSON that is not an event is recorded as rejected, the same on every replica', async () => {
  const hub = createMemoryHub();
  const other = hub.connect();
  const a = mk(hub), b = mk(hub);
  for (const text of ['42', '[]', '{"kind":"x"}', '"s"']) await other.send(new TextEncoder().encode(text));
  assert.equal(a.state().log.rejected.length, 4);
  assert.equal(a.dropped().length, 0);
  assert.deepEqual(a.state(), b.state());
});

test('held delivery: two concurrent sends end in the same state everywhere, rejection included', () => {
  const hub = createMemoryHub({ held: true });
  const a = mk(hub), b = mk(hub);
  send(a, 'join', { author: 'p1', name: 'Ada' });
  send(b, 'join', { author: 'p2', name: 'Ada' });
  hub.release();
  assert.deepEqual(a.state(), b.state());
  assert.equal(participants.list(a.state()).length, 1);
  assert.equal(a.state().log.rejected.length, 1);
});

test('a late chat replays the history to a deep-equal state', () => {
  const hub = createMemoryHub();
  const a = mk(hub);
  send(a, 'join', { author: 'p1', name: 'Ada' });
  send(a, 'say', { author: 'p1', text: 'hi' });
  const late = mk(hub);
  assert.deepEqual(late.state(), a.state());
  assert.deepEqual(late.events(), a.events());
});

test('ready resolves after history; lost resolves with the reason from onLost', async () => {
  const hub = createMemoryHub();
  send(mk(hub), 'join', { author: 'p1', name: 'Ada' });
  const late = mk(hub);
  await late.ready;
  assert.equal(late.events().length, 1);
  let lose;
  const stub = { send: async () => {}, close() {}, subscribe: ({ onLost }) => { lose = onLost; return () => {}; } };
  const chat = createChat({ chat: 'c', transport: stub, newId, now: () => 1 });
  lose('socket closed');
  assert.equal(await chat.lost, 'socket closed');
});

test('events encode as UTF-8 JSON and decode back; anything else decodes to null', () => {
  const event = { id: 'e', text: 'héllo' };
  assert.deepEqual(decodeEvent(encodeEvent(event)), event);
  assert.equal(decodeEvent(Uint8Array.of(0xff)), null);
  assert.equal(decodeEvent(new TextEncoder().encode('{nope')), null);
});

test('newId is unique and index re-exports the API', () => {
  assert.equal(new Set(Array.from({ length: 1000 }, newId)).size, 1000);
  for (const k of ['commands', 'createChat', 'encodeEvent', 'decodeEvent', 'newId', 'replay', 'apply', 'initialState', 'isRejected', 'parseBody', 'inferEffect', 'DeliverySchema', 'EFFECTS', 'MAX_EVENT_BYTES', 'visibility', 'rooms', 'messages', 'outcomes']) {
    assert.ok(k in index, k);
  }
  assert.ok(!('createBus' in index));
});
