import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as metadata from '../metadata.mjs';

let n = 0;
const ev = (kind, data) => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author: 'p1', at: 0, kind, data });
const set = (target, key, value) => ev('metadata.set', { target, key, value });
const run = (...events) => replay([ev('participant.joined', { id: 'p1', name: 'Ada' }), ...events]);

test('target helpers build target strings', () => {
  assert.equal(metadata.target.message('m1'), 'message:m1');
  assert.equal(metadata.target.participant('p1'), 'participant:p1');
  assert.equal(metadata.target.room('r1'), 'room:r1');
  assert.equal(metadata.target.chat, 'chat');
});

test('metadata is last-write-wins per target and key', () => {
  const s = run(set('chat', 'a', 1), set('chat', 'a', 2), set('chat', 'b', 3), set('room:r1', 'a', 9));
  assert.equal(metadata.get(s, 'chat', 'a'), 2);
  assert.deepEqual(metadata.all(s, 'chat'), { a: 2, b: 3 });
  assert.equal(metadata.get(s, 'room:r1', 'a'), 9);
});

test('null removes it', () => {
  const s = run(set('chat', 'a', 1), set('chat', 'b', 2), set('chat', 'a', null));
  assert.equal(metadata.get(s, 'chat', 'a'), undefined);
  assert.deepEqual(metadata.all(s, 'chat'), { b: 2 });
});

test('the engine stores unknown keys and values untouched, for unknown targets too', () => {
  const v = { deep: [1, { x: null }], s: 'str' };
  const s = run(set('whatever:7', 'webgl.thing', v), set('chat', '__proto__', 5), set('chat', 'constructor', 6));
  assert.deepEqual(metadata.get(s, 'whatever:7', 'webgl.thing'), v);
  assert.equal(metadata.get(s, 'chat', '__proto__'), 5);
  assert.equal(metadata.get(s, 'chat', 'constructor'), 6);
  assert.equal(metadata.get(s, 'chat', 'toString'), undefined);
  assert.equal(s.log.rejected.length, 0);
});

test('metadata for a target with no entries is empty', () => {
  assert.deepEqual(metadata.all(run(), 'constructor'), {});
});
