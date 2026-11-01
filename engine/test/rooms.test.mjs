import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as rooms from '../rooms.mjs';

let n = 0;
const ev = (kind, data, at = 0) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author: 'p1', at, kind, data });
const join = (id, name) => ev('participant.joined', { id, name });
const start = (id, parent, members, name = id, priv = false, at = 0) => ev('room.started', { id, parent, name, private: priv, members }, at);
const members = (room, m, at = 0) => ev('room.membersChanged', { room, members: m }, at);
const end = (room) => ev('room.ended', { room });
const max = (room) => ev('room.maximised', { room });
const close = (room) => ev('room.closed', { room });
const people = [join('p1', 'Ada'), join('p2', 'Bo'), join('p3', 'Cy'), join('p4', 'Di')];
const run = (...events) => replay([...people, ...events]);
const lastReason = (s) => s.log.rejected.at(-1)?.reason;

test('starting a breakout creates a room at that table', () => {
  const s = run(start('r1', null, ['p1', 'p2'], ' Lunch ', true, 5));
  const r = rooms.get(s, 'r1');
  assert.deepEqual({ ...r, log: undefined }, { id: 'r1', parent: null, name: 'Lunch', private: true, members: ['p1', 'p2'], open: false, startedSeq: 5, endedSeq: null, startedAt: 5, endedAt: null, log: undefined });
  assert.equal(rooms.activeBreakout(s, null), 'r1');
  assert.equal(rooms.get(s, 'nope'), null);
  assert.equal(rooms.get(s, 'constructor'), null);
});

test('a second breakout at the same table is rejected', () => {
  const s = run(start('r1', null, ['p1', 'p2']), start('r2', null, ['p3', 'p4']));
  assert.equal(rooms.get(s, 'r2'), null);
  assert.equal(s.log.rejected.length, 1);
});

test('duplicate room IDs and blank names are rejected', () => {
  const s = run(start('r1', null, ['p1']), end('r1'), start('r1', null, ['p2']), start('r2', null, ['p2'], '  '));
  assert.match(s.log.rejected[0].reason, /already exists/);
  assert.equal(s.log.rejected.length, 2);
});

test('members must be at that table', () => {
  const s = run(start('r1', null, ['p1', 'p2']), max('r1'), start('r2', null, ['p3', 'p4']), start('r3', 'r1', ['p1', 'p3']));
  assert.match(s.log.rejected.at(-1).reason, /Cy is at another table/);
  assert.equal(rooms.get(s, 'r3'), null);
});

test('a member listed twice is rejected; so is an unknown participant', () => {
  const s = run(start('r1', null, ['p1', 'p1']), start('r2', null, ['p1', 'zz']));
  assert.match(s.log.rejected[0].reason, /twice/);
  assert.equal(s.log.rejected.length, 2);
});

test('a nested room needs its parent maximised', () => {
  const s = run(start('r1', null, ['p1', 'p2']), start('r2', 'r1', ['p1', 'p2']));
  assert.equal(lastReason(s), 'room "r1" is not open, so it cannot hold a breakout');
  assert.equal(rooms.get(s, 'r2'), null);
});

test('changing members updates the room and its log; membersAt answers from the log', () => {
  const s = run(start('r1', null, ['p1', 'p2'], 'r1', false, 1), members('r1', ['p1', 'p2', 'p3'], 2));
  assert.deepEqual(rooms.get(s, 'r1').members, ['p1', 'p2', 'p3']);
  assert.deepEqual(rooms.get(s, 'r1').log.map((e) => [e.kind, e.at]), [['start', 1], ['members', 2]]);
  const startSeq = rooms.get(s, 'r1').startedSeq;
  assert.deepEqual(rooms.membersAt(s, 'r1', startSeq), ['p1', 'p2']);
  assert.deepEqual(rooms.membersAt(s, 'r1', startSeq + 1), ['p1', 'p2', 'p3']);
  assert.deepEqual(rooms.membersAt(s, 'r1', startSeq - 1), []);
  assert.deepEqual(rooms.membersAt(s, 'nope', 99), []);
});

test('ending a room ends every running room inside it', () => {
  const s = run(start('r1', null, ['p1', 'p2']), max('r1'), start('r2', 'r1', ['p1', 'p2']), close('r1'), end('r1'));
  assert.equal(s.log.rejected.length, 0);
  for (const id of ['r1', 'r2']) assert.notEqual(rooms.get(s, id).endedSeq, null);
  assert.equal(rooms.activeBreakout(s, null), null);
  const s2 = run(start('r1', null, ['p1', 'p2']), end('r1'), members('r1', ['p1']));
  assert.equal(s2.log.rejected.length, 1);
});

test('maximise moves members to its own table', () => {
  const s = run(start('r1', null, ['p1', 'p2']), max('r1'));
  assert.equal(rooms.tableOf(s, 'p1'), 'r1');
  assert.equal(rooms.tableOf(s, 'p2'), 'r1');
  assert.equal(rooms.tableOf(s, 'p3'), null);
});

test('maximise needs two members and the running breakout; twice is rejected', () => {
  let s = run(start('r1', null, ['p1']), max('r1'));
  assert.match(lastReason(s), /at least two/);
  s = run(start('r1', null, ['p1', 'p2']), end('r1'), max('r1'));
  assert.match(lastReason(s), /not the running breakout/);
  s = run(start('r1', null, ['p1', 'p2']), max('r1'), max('r1'));
  assert.match(lastReason(s), /already maximised/);
  assert.equal(run(max('zz')).log.rejected.length, 1);
});

test('a breakout cannot start, change or end while one is maximised from that table', () => {
  const base = [start('r1', null, ['p1', 'p2']), max('r1')];
  for (const e of [start('r2', null, ['p3', 'p4']), members('r1', ['p1', 'p2', 'p3']), end('r1')]) {
    const s = run(...base, e);
    assert.match(lastReason(s), /maximised from this table/);
    assert.equal(s.log.rejected.length, 1);
  }
});

test('rooms nest to any depth', () => {
  const s = run(start('r1', null, ['p1', 'p2', 'p3', 'p4']), max('r1'), start('r2', 'r1', ['p1', 'p2', 'p3']), max('r2'), start('r3', 'r2', ['p1', 'p2']), max('r3'));
  assert.equal(s.log.rejected.length, 0);
  assert.deepEqual(rooms.pathTo(s, 'r3'), ['r1', 'r2', 'r3']);
  assert.deepEqual(rooms.pathTo(s, 'nope'), []);
  assert.equal(rooms.tableOf(s, 'p1'), 'r3');
  assert.equal(rooms.tableOf(s, 'p3'), 'r2');
  assert.equal(rooms.tableOf(s, 'p4'), 'r1');
  const [top] = rooms.tree(s);
  assert.equal(rooms.tree(s).length, 1);
  assert.equal(top.room.id, 'r1');
  assert.equal(top.children[0].room.id, 'r2');
  assert.equal(top.children[0].children[0].room.id, 'r3');
  assert.deepEqual(top.children[0].children[0].children, []);
});

test('closing a room closes the rooms maximised inside it and carries on as a breakout', () => {
  const s = run(start('r1', null, ['p1', 'p2', 'p3']), max('r1'), start('r2', 'r1', ['p1', 'p2']), max('r2'), close('r1'));
  assert.equal(s.log.rejected.length, 0);
  assert.equal(rooms.get(s, 'r1').open, false);
  assert.equal(rooms.get(s, 'r2').open, false);
  assert.equal(rooms.tableOf(s, 'p1'), null);
  assert.equal(rooms.activeBreakout(s, null), 'r1');
  assert.equal(rooms.get(s, 'r2').endedSeq, null);
  assert.equal(rooms.roomFor(s, 'p1'), 'r1');
  assert.equal(lastReason(run(start('r1', null, ['p1', 'p2']), close('r1'))), 'r1 is not maximised');
});

test('isMaximisedAt answers from the log', () => {
  const s = run(start('r1', null, ['p1', 'p2']), max('r1'), close('r1'));
  const { startedSeq } = rooms.get(s, 'r1');
  assert.equal(rooms.isMaximisedAt(s, 'r1', startedSeq), false);
  assert.equal(rooms.isMaximisedAt(s, 'r1', startedSeq + 1), true);
  assert.equal(rooms.isMaximisedAt(s, 'r1', startedSeq + 2), false);
  assert.equal(rooms.isMaximisedAt(s, 'nope', 99), false);
});

test('roomFor: a member gets the running breakout; a non-member gets the table room or null', () => {
  const s = run(start('r1', null, ['p1', 'p2', 'p3']), max('r1'), start('r2', 'r1', ['p1', 'p2']));
  assert.equal(rooms.roomFor(s, 'p1'), 'r2');
  assert.equal(rooms.roomFor(s, 'p3'), 'r1');
  assert.equal(rooms.roomFor(s, 'p4'), null);
  assert.equal(rooms.roomFor(run(start('r1', null, ['p1', 'p2'])), 'p1'), 'r1');
});

test('room.updated renames and changes privacy; blank is rejected; null keeps', () => {
  const upd = (name, priv) => ev('room.updated', { room: 'r1', name, private: priv });
  let s = run(start('r1', null, ['p1', 'p2'], 'Old', false), upd(' New ', true));
  assert.deepEqual([rooms.get(s, 'r1').name, rooms.get(s, 'r1').private], ['New', true]);
  s = run(start('r1', null, ['p1', 'p2'], 'Old', true), upd(null, false));
  assert.deepEqual([rooms.get(s, 'r1').name, rooms.get(s, 'r1').private], ['Old', false]);
  s = run(start('r1', null, ['p1', 'p2']), upd('  ', null));
  assert.equal(s.log.rejected.length, 1);
  assert.equal(run(ev('room.updated', { room: 'zz', name: 'x', private: null })).log.rejected.length, 1);
});

test('maximising under a closed parent is rejected with the legacy wording', () => {
  const s = run(start('r1', null, ['p1', 'p2', 'p3']), max('r1'), start('r2', 'r1', ['p1', 'p2']), close('r1'), max('r2'));
  assert.equal(lastReason(s), 'r2 sits inside a room that is not open');
  assert.equal(rooms.get(s, 'r2').open, false);
});
