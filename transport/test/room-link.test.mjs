import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoomLink, buildRoomLink, randomPhrase, DEFAULT_SERVER, DEFAULT_DB } from '../room-link.mjs';

const PAGE = 'https://x/chat/webgl/Main.dc.html?theme=ink';
const L = { phrase: 'Lunch & #plans 🍜', needsCode: true, server: 'ws://127.0.0.1:3025', db: 'relay-dev' };
const rt = (l) => parseRoomLink(new URL(buildRoomLink(PAGE, l)).hash);

test('round trips, custom and default server/db', () => {
  assert.deepEqual(rt(L), { kind: 'room', link: L });
  const D = { ...L, server: DEFAULT_SERVER, db: DEFAULT_DB };
  assert.deepEqual(rt(D), { kind: 'room', link: D });
});

test('the query survives and defaults are left out', () => {
  const url = buildRoomLink(PAGE, { ...L, server: DEFAULT_SERVER, db: DEFAULT_DB });
  assert.ok(url.includes('?theme=ink#room='));
  assert.ok(!/server=|db=/.test(url));
});

test('codes never leak', () => {
  const url = buildRoomLink(PAGE, { ...L, code: 'secret' });
  assert.ok(!url.includes('secret'));
  for (const m of url.matchAll(/code=([^&]*)/g)) assert.equal(m[1], '1');
});

test('parsing', () => {
  assert.deepEqual(parseRoomLink(''), { kind: 'none' });
  assert.deepEqual(parseRoomLink('#theme=x'), { kind: 'none' });
  assert.equal(parseRoomLink('#room=').kind, 'invalid');
  assert.deepEqual(parseRoomLink('#room=a&server=http://x'), { kind: 'invalid', reason: 'server must be a ws:// or wss:// address' });
});

test('random phrases', () => {
  assert.match(randomPhrase(), /^[a-z]+-[a-z]+-\d{6}$/);
});

test('200 phrases are distinct', () => {
  assert.equal(new Set(Array.from({ length: 200 }, randomPhrase)).size, 200);
});

test('a phrase with + and a space survives, and empty db/server are invalid', () => {
  const l = { phrase: 'a+b c', needsCode: false, server: DEFAULT_SERVER, db: DEFAULT_DB };
  assert.deepEqual(rt(l), { kind: 'room', link: l });
  assert.equal(parseRoomLink('#room=a&db=').kind, 'invalid');
  assert.equal(parseRoomLink('#room=a&server=ws://').kind, 'invalid');
});
