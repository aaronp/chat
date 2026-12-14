import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, isRejected, replay } from '../chat.mjs';
import * as participants from '../participants.mjs';

let n = 0;
const join = (id, name) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author: id, at: 0, kind: 'participant.joined', data: { id, name } });

test('a participant joins with a name and ID', () => {
  const s = replay([join('p1', 'Ada')]);
  assert.deepEqual(participants.get(s, 'p1'), { id: 'p1', name: 'Ada' });
  assert.deepEqual(participants.list(s), [{ id: 'p1', name: 'Ada' }]);
  assert.equal(participants.get(s, 'nope'), null);
});

test('names are unique, case-insensitively', () => {
  const s = replay([join('p1', 'Ada'), join('p2', 'ada')]);
  assert.equal(participants.list(s).length, 1);
  assert.match(s.log.rejected[0].reason, /already someone called/);
});

test('names are trimmed, and blank names are rejected', () => {
  const s = replay([join('p1', '  Ada '), join('p2', '   ')]);
  assert.equal(participants.get(s, 'p1').name, 'Ada');
  assert.equal(participants.list(s).length, 1);
  assert.equal(s.log.rejected.length, 1);
});

test('over 16 characters is rejected', () => {
  const s = replay([join('p1', 'x'.repeat(17)), join('p2', 'x'.repeat(16))]);
  assert.deepEqual(participants.list(s).map((p) => p.id), ['p2']);
  assert.equal(s.log.rejected.length, 1);
});

for (const id of ['constructor', '__proto__', 'toString']) {
  test(`${id} is an ID like any other`, () => {
    const empty = replay([]);
    assert.equal(participants.get(empty, id), null);
    const s = replay([{ v: 1, id: 'e1', chat: 'c', room: null, author: id, at: 0, kind: 'participant.joined', data: { id, name: 'Ada' } }]);
    assert.deepEqual(s.log.rejected, []);
    assert.deepEqual(participants.get(s, id), { id, name: 'Ada' });
    assert.deepEqual(participants.list(s), [{ id, name: 'Ada' }]);
    assert.deepEqual(JSON.parse(JSON.stringify(s)).participants.order, [id]);
  });
}

const left = (author, id = author) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author, at: 0, kind: 'participant.left', data: { id } });

test('a participant leaves, keeps their name, and joining again brings them back', () => {
  let s = replay([join('p1', 'Ada'), join('p2', 'Bo'), left('p1')]);
  assert.equal(participants.get(s, 'p1').left, true);
  assert.equal(participants.list(s).length, 2);
  s = apply(s, join('p1', 'Whoever'));
  assert.deepEqual(participants.get(s, 'p1'), { id: 'p1', name: 'Ada' });
});

test('only the participant leaves, only while present', () => {
  const s = replay([join('p1', 'Ada'), join('p2', 'Bo')]);
  assert.ok(isRejected(apply(s, left('p2', 'p1')), 'e' + n));
  assert.ok(isRejected(apply(s, left('p9')), 'e' + n));
  const gone = apply(s, left('p1'));
  assert.ok(isRejected(apply(gone, left('p1')), 'e' + n));
  assert.ok(isRejected(apply(gone, { ...join('p1', 'Ada'), author: 'p2' }), 'e' + n), 'nobody else can bring them back');
  assert.ok(isRejected(apply(s, join('p1', 'Ada')), 'e' + n), 'joining while present is still refused');
});
