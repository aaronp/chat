import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as idmap from '../idmap.mjs';

test('put, get, remove and values behave like a map, without mutating', () => {
  const a = idmap.put(idmap.empty(), 'x', 1);
  const b = idmap.put(a, '__proto__', 2);
  assert.equal(idmap.get(a, 'x'), 1);
  assert.equal(idmap.get(a, '__proto__'), undefined);
  assert.equal(idmap.get(b, '__proto__'), 2);
  assert.equal(idmap.get(idmap.empty(), 'toString'), undefined);
  assert.deepEqual(idmap.values(b).sort(), [1, 2]);
  const c = idmap.remove(b, 'x');
  assert.equal(idmap.get(c, 'x'), undefined);
  assert.equal(idmap.get(b, 'x'), 1);
  assert.equal(idmap.remove(c, 'nope'), c);
});

test('many keys spread over buckets and survive JSON', () => {
  let m = idmap.empty();
  for (let i = 0; i < 1000; i++) m = idmap.put(m, 'k' + i, i);
  assert.ok(Object.keys(m).length <= 64 && Object.keys(m).length > 32);
  const round = JSON.parse(JSON.stringify(m));
  assert.equal(idmap.get(round, 'k777'), 777);
  assert.equal(idmap.values(round).length, 1000);
});
