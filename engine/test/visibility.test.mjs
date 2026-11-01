import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as visibility from '../visibility.mjs';

let n = 0;
const ev = (kind, data, author = 'p1', room = null) => ({ v: 1, id: 'e' + ++n, chat: 'c', room, author, at: 0, kind, data });
const join = (id, name) => ev('participant.joined', { id, name }, id);
const say = (id, room, author = 'p1') => ev('message.sent', { id, body: { kind: 'text', text: id, link: null, poll: null }, target: null, meta: null }, author, room);
const start = (id, members, parent = null, priv = false) => ev('room.started', { id, parent, name: id, private: priv, members });
const members = (room, ms) => ev('room.membersChanged', { room, members: ms });
const maximise = (room) => ev('room.maximised', { room });
const close = (room) => ev('room.closed', { room });
const end = (room) => ev('room.ended', { room });
const people = [join('p1', 'Ada'), join('p2', 'Bo'), join('p3', 'Cy'), join('p4', 'Di')];
const run = (...events) => replay([...people, ...events]);
const sees = (s, who, ...ids) => ids.map((id) => visibility.canSee(s, who, id));

test('everyone sees main-table messages', () => {
  const s = run(say('m1', null), say('m2', null, 'p2'));
  assert.deepEqual(sees(s, 'p3', 'm1', 'm2'), [true, true]);
});

test('a running breakout is visible to everyone at that table, public and private alike', () => {
  const s = run(start('pub', ['p1', 'p2']), say('m1', 'pub'), end('pub'), start('priv', ['p1', 'p2'], null, true), say('m2', 'priv'));
  assert.deepEqual(sees(s, 'p3', 'm1', 'm2'), [true, true]);
});

test('a maximised room\'s messages are hidden from outsiders', () => {
  const s = run(start('r1', ['p1', 'p2']), maximise('r1'), say('m1', 'r1'));
  assert.deepEqual(sees(s, 'p2', 'm1'), [true]);
  assert.deepEqual(sees(s, 'p3', 'm1'), [false]);
});

test('someone joining a maximised room doesn\'t see earlier messages, and sees later ones', () => {
  const s = run(start('r1', ['p1', 'p2']), maximise('r1'), say('early', 'r1'), close('r1'), members('r1', ['p1', 'p2', 'p3']), maximise('r1'), say('late', 'r1'));
  assert.deepEqual(sees(s, 'p3', 'early', 'late'), [false, true]);
});

test('someone leaving keeps what they saw, and doesn\'t see later ones', () => {
  const s = run(start('r1', ['p1', 'p2', 'p3']), maximise('r1'), say('early', 'r1'), close('r1'), members('r1', ['p1', 'p2']), maximise('r1'), say('late', 'r1'));
  assert.deepEqual(sees(s, 'p3', 'early', 'late'), [true, false]);
});

test('a breakout\'s messages from before it was maximised stay visible', () => {
  const s = run(start('r1', ['p1', 'p2']), say('before', 'r1'), maximise('r1'), say('during', 'r1'), close('r1'), say('after', 'r1'));
  assert.deepEqual(sees(s, 'p3', 'before', 'during', 'after'), [true, false, true]);
});

test('a room nested in a maximised room is hidden from people outside the outer room', () => {
  const s = run(start('r1', ['p1', 'p2', 'p4']), maximise('r1'), start('r2', ['p1', 'p2'], 'r1'), say('m1', 'r2'), say('m2', 'r2', 'p2'));
  assert.deepEqual(sees(s, 'p3', 'm1', 'm2'), [false, false]);
  assert.deepEqual(sees(s, 'p4', 'm1', 'm2'), [true, true]);
});

test('when a room ends, who can see its messages doesn\'t change', () => {
  const s = run(start('r1', ['p1', 'p2']), maximise('r1'), say('m1', 'r1'), close('r1'), end('r1'));
  assert.deepEqual(sees(s, 'p1', 'm1'), [true]);
  assert.deepEqual(sees(s, 'p3', 'm1'), [false]);
});

test('an unknown message is not visible', () => {
  assert.equal(visibility.canSee(run(), 'p1', 'nope'), false);
  assert.equal(visibility.canSee(run(), 'p1', 'constructor'), false);
});

test('forViewer lists visible messages in order and every room, private and ended ones included', () => {
  const s = run(start('r1', ['p1', 'p2'], null, true), say('m1', null), maximise('r1'), say('m2', 'r1'), close('r1'), end('r1'), start('r2', ['p1']), say('m3', 'r2'));
  assert.deepEqual(visibility.forViewer(s, 'p3'), { messages: ['m1', 'm3'], rooms: ['r1', 'r2'] });
  assert.deepEqual(visibility.forViewer(s, 'p1').messages, ['m1', 'm2', 'm3']);
});

test('breakoutOf reports who is in and out', () => {
  const s = run(start('r1', ['p2', 'p1']));
  assert.deepEqual(visibility.breakoutOf(s, null), { room: 'r1', inside: ['p2', 'p1'], outside: ['p3', 'p4'] });
  assert.equal(visibility.breakoutOf(s, 'r1'), null);
});

test('breakoutOf looks at one table, and is null once the breakout ends', () => {
  const s = run(start('r1', ['p1', 'p2', 'p4']), maximise('r1'), start('r2', ['p1', 'p2'], 'r1'));
  assert.deepEqual(visibility.breakoutOf(s, 'r1'), { room: 'r2', inside: ['p1', 'p2'], outside: ['p4'] });
  assert.equal(visibility.breakoutOf(s, null).room, 'r1');
  assert.equal(visibility.breakoutOf(replay([...people, start('r1', ['p1', 'p2']), end('r1')]), null), null);
});
