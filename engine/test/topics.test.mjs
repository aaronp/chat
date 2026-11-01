import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as topics from '../topics.mjs';

let n = 0;
const ev = (kind, data, at = 0) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author: 'p1', at, kind, data });
const add = (id, title, at = 0) => ev('topic.added', { id, title }, at);
const set = (topic) => ev('topic.set', { topic });
const run = (...events) => replay([ev('participant.joined', { id: 'p1', name: 'Ada' }), ...events]);

test("adding a topic doesn't make it current", () => {
  const s = run(add('t1', 'Budget', 7));
  assert.deepEqual(topics.list(s), [{ id: 't1', title: 'Budget', createdAt: 7 }]);
  assert.equal(topics.current(s), null);
  assert.equal(topics.get(s, 't1').title, 'Budget');
  assert.equal(topics.get(s, 'constructor'), null);
});

test('setTopic makes it current', () => {
  assert.equal(topics.current(run(add('t1', 'A'), add('t2', 'B'), set('t2'))).id, 't2');
});

test('null clears it', () => {
  assert.equal(topics.current(run(add('t1', 'A'), set('t1'), set(null))), null);
});

test('setting the current topic again is a no-op', () => {
  const s = run(add('t1', 'A'), set('t1'), set('t1'));
  assert.equal(s.topics.log.length, 1);
  assert.equal(s.log.rejected.length, 0);
  assert.equal(run(set(null)).topics.log.length, 0);
});

test('topics.at gives the topic at an earlier seq', () => {
  const s = run(add('t1', 'A'), add('t2', 'B'), set('t1'), set('t2'), set(null));
  // seq: join=1, add=2, add=3, set t1=4, set t2=5, clear=6
  assert.equal(topics.at(s, 3), null);
  assert.equal(topics.at(s, 4).id, 't1');
  assert.equal(topics.at(s, 5).id, 't2');
  assert.equal(topics.at(s, 6), null);
});

test('an unknown topic is rejected', () => {
  const s = run(set('t9'), set('constructor'));
  assert.equal(s.log.rejected.length, 2);
  assert.match(s.log.rejected[0].reason, /no topic "t9"/);
  assert.equal(topics.current(s), null);
});

test('a duplicate topic ID is rejected', () => {
  const s = run(add('t1', 'A'), add('t1', 'B'));
  assert.equal(topics.list(s).length, 1);
  assert.equal(s.log.rejected.length, 1);
});

test('a blank title is rejected', () => {
  const s = run(add('t1', '  \n '));
  assert.equal(topics.list(s).length, 0);
  assert.match(s.log.rejected[0].reason, /needs a title/);
});

test('whitespace in titles collapses', () => {
  assert.equal(topics.get(run(add('t1', '  Next \n  quarter  ')), 't1').title, 'Next quarter');
});

test('a topic whose ID is "null" is not current until set, and null still clears it', () => {
  const s = run(add('null', 'Odd'));
  assert.equal(topics.current(s), null);
  assert.equal(topics.current(run(add('null', 'Odd'), set('null'))).id, 'null');
  assert.equal(topics.current(run(add('null', 'Odd'), set('null'), set(null))), null);
});
