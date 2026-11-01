import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, apply, applyWith, replay, isRejected } from '../chat.mjs';
import { MAX_EVENT_BYTES } from '../events.mjs';
import * as participants from '../participants.mjs';

let n = 0;
const ev = (kind, data, over = {}) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author: 'p1', at: 1000, kind, data, ...over });
const join = (id, name, over) => ev('participant.joined', { id, name }, over);
const events = () => [join('p1', 'Ada'), join('p2', 'Bo'), ev('mystery.kind', { x: 1 })];

test('same events replay to deep-equal state', () => {
  const list = events();
  assert.deepEqual(replay(list), replay(list));
});

test('apply does not mutate the state it was given', () => {
  const s = replay(events());
  const before = structuredClone(s);
  apply(s, join('p3', 'Cy'));
  apply(s, null);
  assert.deepEqual(s, before);
});

test('state survives a JSON round trip', () => {
  const s = replay([...events(), null]);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('at going backwards changes nothing', () => {
  const a = replay([join('p1', 'Ada', { at: 1 }), join('p2', 'Bo', { at: 2 })]);
  const b = replay([join('p1', 'Ada', { at: 2 }), join('p2', 'Bo', { at: 1 })]);
  assert.deepEqual(participants.list(a), participants.list(b));
});

test('unknown kind is retained and otherwise ignored', () => {
  const s = replay([ev('mystery.kind', { x: 1 })]);
  assert.equal(s.log.unknown.length, 1);
  assert.equal(s.log.rejected.length, 0);
  assert.equal(s.log.seq, 1);
});

test('a duplicate event id is ignored', () => {
  const e = join('p1', 'Ada');
  const s = replay([e, e]);
  assert.equal(participants.list(s).length, 1);
  assert.equal(s.log.rejected.length, 0);
  assert.equal(s.log.seq, 1);
});

test('malformed events are rejected, never thrown', () => {
  const valid = join('p1', 'Ada');
  for (const bad of [null, 'x', {}, { ...valid, at: 'soon' }, { ...valid, data: { id: 5 } }]) {
    const s = apply(initialState(), bad);
    assert.equal(s.log.rejected.length, 1);
    assert.equal(participants.list(s).length, 0);
  }
  const s = apply(initialState(), {});
  assert.deepEqual(s.log.rejected[0], { id: null, kind: null, seq: 1, reason: s.log.rejected[0].reason });
});

test('a rejected event is recorded once, and isRejected finds it', () => {
  const e = join('p1', '  ');
  const s = replay([e, e]);
  assert.equal(s.log.rejected.length, 1);
  assert.ok(isRejected(s, e.id));
});

test('an event over 64 KiB is rejected', () => {
  const e = join('p1', 'Ada');
  e.data.pad = 'x'.repeat(MAX_EVENT_BYTES);
  const s = apply(initialState(), e);
  assert.equal(s.log.rejected.length, 1);
  assert.match(s.log.rejected[0].reason, /over 65536/);
});

test('a non-Reject exception propagates', () => {
  const boom = { initial: {}, handlers: { 'participant.joined': () => { throw new TypeError('bug'); } } };
  assert.throws(() => applyWith({ boom }, { ...initialState(), boom: {} }, join('p1', 'Ada')), TypeError);
});

test('inherited property names as kind are unknown, not a crash', () => {
  for (const kind of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const s = apply(initialState(), ev(kind, {}));
    assert.equal(s.log.unknown.length, 1, kind);
    assert.equal(s.log.rejected.length, 0, kind);
  }
});
