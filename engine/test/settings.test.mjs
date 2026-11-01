import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as settings from '../settings.mjs';

let n = 0;
const ev = (kind, data, author = 'p1') => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author, at: 0, kind, data });
const set = (key, scope, value, author = 'p1') => ev('setting.set', { key, scope, value }, author);
const start = (id, parent, members = ['p1']) => ev('room.started', { id, parent, name: id, private: false, members });
const base = [ev('participant.joined', { id: 'p1', name: 'Ada' }), ev('participant.joined', { id: 'p2', name: 'Bo' }),
  start('r1', null, ['p1', 'p2']), ev('room.maximised', { room: 'r1' }, 'p1'), start('r2', 'r1')];
// r1 is maximised, so p1 is at its table and r2 is a breakout inside it.
const run = (...events) => replay([...base, ...events]);
const dur = (s, o = {}) => settings.effective(s, { key: 'messages.duration', ...o });
const lastReason = (s) => s.log.rejected.at(-1)?.reason;

test('default when nothing is set', () => {
  const s = run();
  assert.equal(dur(s), 1);
  assert.equal(settings.effective(s, { key: 'anonymous.room' }), false);
  assert.equal(settings.effective(s, { key: 'anonymous.self', viewer: 'p1' }), false);
  assert.equal(settings.effective(s, { key: 'messages.expiry' }), 'timer');
  assert.equal(settings.effective(s, { key: 'messages.stacking' }), 'push');
  assert.equal(settings.effective(s, { key: 'messages.replyKeepsAlive' }), true);
});

test("a room's value beats the default", () => {
  const s = run(set('messages.duration', { room: 'r1' }, 2));
  assert.equal(dur(s, { room: 'r1' }), 2);
  assert.equal(dur(s, { room: null }), 1);
});

test('a room inherits from its parent, up to the main table', () => {
  assert.equal(dur(run(set('messages.duration', { room: 'r1' }, 2)), { room: 'r2' }), 2);
  assert.equal(dur(run(set('messages.duration', { room: null }, 3)), { room: 'r2' }), 3);
});

test('a nearer room beats its parent', () => {
  const s = run(set('messages.duration', { room: null }, 3), set('messages.duration', { room: 'r1' }, 2), set('messages.duration', { room: 'r2' }, 0.5));
  assert.equal(dur(s, { room: 'r2' }), 0.5);
  assert.equal(dur(s, { room: 'r1' }), 2);
});

test("a viewer's override beats the room", () => {
  const s = run(set('messages.duration', { room: 'r1' }, 2), set('messages.duration', { participant: 'p1' }, 4));
  assert.equal(dur(s, { room: 'r1', viewer: 'p1' }), 4);
  assert.equal(dur(s, { room: 'r1' }), 2);
});

test('two viewers get different values, and other chat state is identical', () => {
  const plain = run();
  const s = run(set('messages.duration', { participant: 'p1' }, 4), set('messages.duration', { participant: 'p2' }, 0.5, 'p2'));
  assert.equal(dur(s, { viewer: 'p1' }), 4);
  assert.equal(dur(s, { viewer: 'p2' }), 0.5);
  assert.equal(dur(s, { viewer: 'p3' }), 1);
  const { settings: _a, log: _b, ...rest } = s;
  const { settings: _c, log: _d, ...plainRest } = plain;
  assert.deepEqual(rest, plainRest);
});

test('an override on a chat-affecting setting is rejected', () => {
  const s = run(set('anonymous.room', { participant: 'p1' }, true));
  assert.match(lastReason(s), /anonymous\.room/);
  assert.equal(settings.effective(s, { key: 'anonymous.room', room: 'r1', viewer: 'p1' }), false);
  assert.match(lastReason(run(set('anonymous.room', { room: 'r1' }, true), set('anonymous.self', { room: 'r1' }, true))), /anonymous\.self/);
});

test('anonymous.self is read from the participant, and room-level anonymity from the room', () => {
  const s = run(set('anonymous.self', { participant: 'p2' }, true, 'p2'), set('anonymous.room', { room: 'r1' }, true));
  assert.equal(settings.effective(s, { key: 'anonymous.self', viewer: 'p2' }), true);
  assert.equal(settings.effective(s, { key: 'anonymous.self', viewer: 'p1' }), false);
  assert.equal(settings.effective(s, { key: 'anonymous.room', room: 'r2', viewer: 'p1' }), true);
});

test("someone else's override is rejected", () => {
  const s = run(set('messages.duration', { participant: 'p2' }, 2, 'p1'));
  assert.match(lastReason(s), /own/);
  assert.equal(dur(s, { viewer: 'p2' }), 1);
});

test('an invalid value for a known setting is rejected', () => {
  const s = run(set('messages.duration', { room: 'r1' }, 9), set('messages.expiry', { room: 'r1' }, 'never'), set('messages.duration', { room: 'r1' }, 'x'));
  assert.equal(s.log.rejected.length, 3);
  assert.equal(dur(s, { room: 'r1' }), 1);
});

test('a scope naming an unknown room or participant is rejected, and an unknown room falls to the default', () => {
  const s = run(set('messages.duration', { room: 'nope' }, 2), set('messages.duration', { room: 'constructor' }, 2), set('messages.duration', { participant: 'nope' }, 2, 'nope'));
  assert.equal(s.log.rejected.length, 3);
  assert.equal(dur(run(set('messages.duration', { room: null }, 3)), { room: 'nope' }), 1);
});

test('a scope must name exactly one of room and participant', () => {
  assert.equal(run(set('messages.duration', {}, 2)).log.rejected.length, 1);
  assert.equal(run(set('messages.duration', { room: 'r1', participant: 'p1' }, 2)).log.rejected.length, 1);
});

test("asOf gives the room's value at that seq, but the override as it is now", () => {
  // base is 5 events, so the next events are seq 6, 7, 8
  const s = run(set('messages.duration', { room: 'r1' }, 2), set('messages.duration', { room: 'r1' }, 3), set('messages.duration', { participant: 'p1' }, 4));
  assert.equal(dur(s, { room: 'r1', asOf: 5 }), 1);
  assert.equal(dur(s, { room: 'r1', asOf: 6 }), 2);
  assert.equal(dur(s, { room: 'r1', asOf: 7 }), 3);
  assert.equal(dur(s, { room: 'r1', asOf: 6, viewer: 'p1' }), 4);
});

test('an unlisted key such as webgl.foo is stored, overridable and has no default', () => {
  const s = run(set('webgl.foo', { room: 'r1' }, { a: 1 }), set('webgl.foo', { participant: 'p1' }, 'mine'), set('constructor', { room: 'r1' }, 5));
  assert.equal(s.log.rejected.length, 0);
  assert.equal(settings.effective(s, { key: 'webgl.foo', room: 'r1' }).a, 1);
  assert.equal(settings.effective(s, { key: 'webgl.foo', room: 'r1', viewer: 'p1' }), 'mine');
  assert.equal(settings.effective(s, { key: 'webgl.foo', room: null }), undefined);
  assert.equal(settings.effective(s, { key: 'constructor', room: 'r1' }), 5);
  assert.equal(settings.effective(run(), { key: 'constructor' }), undefined);
  assert.equal(settings.effective(run(), { key: '__proto__', room: 'r1' }), undefined);
});
