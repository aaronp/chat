import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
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
