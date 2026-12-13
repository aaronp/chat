import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, resolveTarget } from '../args.mjs';
import { DEFAULT_SERVER, DEFAULT_DB, buildRoomLink } from '../../transport/room-link.mjs';

test('parseArgs reads each command', () => {
  assert.deepEqual(parseArgs(['new']), { cmd: 'new' });
  assert.deepEqual(parseArgs(['new', 'lunch']), { cmd: 'new', target: 'lunch' });
  assert.deepEqual(parseArgs(['join', 'lunch']), { cmd: 'join', target: 'lunch' });
  assert.deepEqual(parseArgs(['say', 'lunch', 'hello', 'there']), { cmd: 'say', target: 'lunch', text: 'hello there' });
  assert.deepEqual(parseArgs([]), { cmd: 'help' });
  assert.deepEqual(parseArgs(['--help']), { cmd: 'help' });
  assert.deepEqual(parseArgs(['--version']), { cmd: 'version' });
});

test('parseArgs takes flags with values, before or after positionals', () => {
  const r = parseArgs(['join', '--code', 'c1', 'lunch', '--name', 'Bo', '--server', 'ws://x', '--db', 'd', '--page', 'https://p/']);
  assert.deepEqual(r, { cmd: 'join', target: 'lunch', code: 'c1', name: 'Bo', server: 'ws://x', db: 'd', page: 'https://p/' });
  assert.equal(parseArgs(['join', 'r', '--name=Bo']).name, 'Bo');
});

test('parseArgs errors', () => {
  assert.match(parseArgs(['join', 'r', '--nope']).error, /--nope/);
  assert.match(parseArgs(['join', 'r', '--code']).error, /--code/);
  assert.match(parseArgs(['frob']).error, /frob/);
  assert.match(parseArgs(['join']).error, /room/);
  assert.match(parseArgs(['say', 'room']).error, /text/);
  assert.match(parseArgs(['new', 'a', 'b']).error, /unexpected/);
  assert.equal(parseArgs(['say', 'room', '-']).text, '-');
});

test('resolveTarget: a full link round-trips', () => {
  const link = buildRoomLink('https://x.test/p.html', { phrase: 'a b-1', needsCode: true, code: 'sek', name: 'Bo', server: 'wss://s.test', db: 'mydb' });
  assert.deepEqual(resolveTarget(link, {}), { phrase: 'a b-1', needsCode: true, code: 'sek', name: 'Bo', server: 'wss://s.test', db: 'mydb' });
});

test('resolveTarget: a bare phrase takes the given or default server and db', () => {
  assert.deepEqual(resolveTarget('lunch', {}), { phrase: 'lunch', needsCode: false, code: '', name: '', server: DEFAULT_SERVER, db: DEFAULT_DB });
  const r = resolveTarget('lunch', { server: 'ws://l', db: 'd' });
  assert.equal(r.server, 'ws://l'); assert.equal(r.db, 'd');
});

test('resolveTarget: a link wins over --server and --db, but only for what it names', () => {
  const r = resolveTarget('https://p/x.html#room=r&server=wss://link.test', { server: 'ws://flag', db: 'flagdb' });
  assert.equal(r.server, 'wss://link.test');
  assert.equal(r.db, 'flagdb');
  assert.equal(resolveTarget('#room=r&private=1', {}).needsCode, true);
});

test('resolveTarget: empty or bad targets are errors', () => {
  assert.ok(resolveTarget('  ', {}).error);
  assert.ok(resolveTarget('https://p/x.html#room=', {}).error);
  assert.ok(resolveTarget('https://p/x.html#nothing', {}).error);
  assert.ok(resolveTarget('#room=r&server=http://bad', {}).error);
});

test('resolveTarget: a URL without a room is an error, a bare phrase with # is a phrase', () => {
  assert.match(resolveTarget('https://aaronp.github.io/chat/webgl/Main.dc.html', {}).error, /no room/);
  assert.match(resolveTarget('http://x.test/p', {}).error, /no room/);
  assert.equal(resolveTarget('my#room', {}).phrase, 'my#room');
});
