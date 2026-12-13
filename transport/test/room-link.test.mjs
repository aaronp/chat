import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoomLink, buildRoomLink, shareLink, stripInvite, CODE_WARNING, randomPhrase, DEFAULT_SERVER, DEFAULT_DB } from '../room-link.mjs';

const PAGE = 'https://x/chat/webgl/Main.dc.html?theme=ink';
const L = { phrase: 'Lunch & #plans 🍜', needsCode: true, code: '', name: '', server: 'ws://127.0.0.1:3025', db: 'relay-dev' };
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

test('code and name round trip', () => {
  const l = { phrase: 'a', code: 'k &#+= 🔑', name: 'Bo Ng', server: DEFAULT_SERVER, db: DEFAULT_DB };
  assert.deepEqual(rt(l), { kind: 'room', link: { ...l, needsCode: true } });
});

test('shareLink: code and name are opt-in', () => {
  const l = { ...L, code: 'k' };
  const d = shareLink(PAGE, l);
  assert.ok(d.includes('private=1') && !/code=|name=/.test(d));
  const c = shareLink(PAGE, l, { includeCode: true });
  assert.ok(c.includes('code=k') && !c.includes('private'));
  assert.ok(!shareLink(PAGE, { ...L, code: '' }, { includeCode: true }).includes('code='));
  assert.ok(shareLink(PAGE, l, { name: 'Bo' }).includes('name=Bo'));
});

test('both keys, empty code, stripInvite, warning', () => {
  const a = parseRoomLink('#room=a&private=1&code=k').link;
  assert.equal(a.code, 'k'); assert.equal(a.needsCode, true);
  const b = parseRoomLink('#room=a&code=').link;
  assert.equal(b.code, ''); assert.equal(b.needsCode, false);
  assert.equal(stripInvite('#room=a&code=k&name=Bo&db=x'), 'room=a&db=x&private=1');
  assert.equal(stripInvite('#room=a&private=1&name=Bo'), 'room=a&private=1');
  assert.equal(stripInvite('#room=a&name=Bo'), 'room=a');
  assert.ok(CODE_WARNING.startsWith('Anyone with this link'));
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
  const l = { phrase: 'a+b c', needsCode: false, code: '', name: '', server: DEFAULT_SERVER, db: DEFAULT_DB };
  assert.deepEqual(rt(l), { kind: 'room', link: l });
  assert.equal(parseRoomLink('#room=a&db=').kind, 'invalid');
  assert.equal(parseRoomLink('#room=a&server=ws://').kind, 'invalid');
});

import { prepareLanding, prepareRoom } from '../room-link.mjs';
const F = { phrase: ' amber-fox ', code: '', name: ' Ann ', server: DEFAULT_SERVER, db: DEFAULT_DB };
test('landing: whitespace code is no code; trimmed; handover carries the room', () => {
  const r = prepareLanding(PAGE, { ...F, code: '   ' });
  assert.ok(!r.link.includes('code=') && !r.link.includes('private'));
  assert.equal(r.handover.code, '');
  assert.equal(r.name, 'Ann');
  const c = prepareLanding(PAGE, { ...F, code: ' s3 ' });
  assert.ok(c.link.includes('private=1') && !c.link.includes('s3'));
  assert.equal(c.handover.code, 's3');
  assert.equal(c.handover.room, new URL(c.link).hash.slice(1));
});
test('landing: empty room or name, or a bad server, is an error with no handover', () => {
  for (const bad of [{ name: '  ' }, { phrase: ' ' }, { server: 'http://x' }]) {
    const r = prepareLanding(PAGE, { ...F, ...bad });
    assert.ok(r.error, JSON.stringify(bad));
    assert.equal(r.handover, undefined);
  }
});

test('prepareRoom needs no name, keeps the code out of its link, and hands it to shareLink only when asked', () => {
  const r = prepareRoom(PAGE, { phrase: ' a b ', code: ' k ', server: 'wss://x', db: 'd' });
  assert.ok(r.link.includes('private=1') && !r.link.includes('code='));
  assert.equal(r.room.code, 'k');
  assert.ok(!shareLink(PAGE, r.room).includes('code='));
  assert.ok(shareLink(PAGE, r.room, { includeCode: true }).includes('code=k'));
  assert.deepEqual(prepareRoom(PAGE, { phrase: ' ', code: '', server: 'wss://x', db: 'd' }), { error: 'Type a room first.' });
});
