import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, initialState, isRejected, messages, metadata, participants, replay, rooms, visibility } from '../index.mjs';

let n = 0;
const ev = (kind, data, over = {}) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author: 'p1', at: 1000, kind, data, ...over });
const join = (id, name) => ev('participant.joined', { id, name }, { author: id });
const say = (id, text, over = {}, meta = null) => ev('message.sent', { id, body: { kind: 'text', text, link: null, poll: null }, target: null, meta }, over);
const delivery = { delivery: { effect: 'plain', volume: 0.5, look: null } };

const list = () => [
  join('p1', 'Ada'), join('p2', 'Bo'), join('p3', 'Cam'),
  ev('room.started', { id: 'r1', parent: null, name: 'Side', private: false, members: ['p1', 'p2'] }),
  say('m1', 'in side', { room: 'r1' }, delivery),
  join('p9', 'ada'),                                // rejected: name taken
  say('m2', 'from nobody', { author: 'p9' }),       // rejected: not in the chat
  ev('room.ended', { room: 'r1' }),
  say('m3', 'late, after the end', { room: 'r1' }), // accepted into the room it states
  null, 42, { v: 2 },                               // malformed
];

test('replicas agree on rejected events', () => {
  const events = list();
  const a = replay(events);
  const b = events.reduce(apply, initialState());
  const c = replay([...events, ...events.filter((e) => e?.id)]); // every identified event redelivered
  assert.deepEqual(b, a);
  assert.deepEqual(c.log.rejected, a.log.rejected);
  assert.equal(a.log.rejected.length, 5);
  assert.equal(isRejected(a, events[5].id), true);
  assert.equal(isRejected(a, events[6].id), true);
  assert.deepEqual(messages.list(c).map((m) => m.id), ['m1', 'm3']);
});

const projection = (s) => ({
  people: participants.list(s).map((p) => p.name),
  rooms: rooms.tree(s).map(({ room }) => [room.name, room.members]),
  seen: ['p1', 'p3'].map((v) => visibility.forViewer(s, v).messages.map((id) => messages.get(s, id).body.text)),
  delivery: metadata.get(s, 'message:m1', 'delivery'),
});

test("an unknown kind and key on one replica's list are harmless", () => {
  const events = list();
  const plain = replay(events);
  const extra = [...events];
  extra.splice(2, 0, ev('mystery.kind', { x: 1 }), ev('metadata.set', { target: 'message:m1', key: 'zz.unknown', value: [1, { a: 2 }] }));
  extra.push(ev('another.kind', {}));
  const odd = replay(extra);
  assert.deepEqual(projection(odd), projection(plain));
  assert.equal(odd.log.unknown.length, 2);
  assert.deepEqual(metadata.get(odd, 'message:m1', 'zz.unknown'), [1, { a: 2 }]);
});

test('5,000 messages replay in under 2 seconds', () => {
  const events = [join('p1', 'Ada')];
  for (let i = 0; i < 5000; i++) events.push(say('m' + i, 'message number ' + i, {}, { delivery: { effect: i % 2 ? 'shout' : 'plain', volume: 0.5, look: null } }));
  const start = performance.now();
  const s = replay(events);
  const ms = performance.now() - start;
  assert.equal(messages.list(s).length, 5000);
  assert.equal(s.log.rejected.length, 0);
  assert.ok(ms < 2000, `took ${ms} ms`);
});
