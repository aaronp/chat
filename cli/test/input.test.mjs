import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInput } from '../input.mjs';

test('plain lines are said', () => {
  assert.deepEqual(parseInput('hi'), { say: 'hi' });
  assert.deepEqual(parseInput('  hi there '), { say: 'hi there' });
});

test('commands', () => {
  assert.deepEqual(parseInput('/who'), { cmd: 'who' });
  assert.deepEqual(parseInput('/help'), { cmd: 'help' });
  assert.deepEqual(parseInput('/quit'), { cmd: 'quit' });
  assert.deepEqual(parseInput('/topic'), { cmd: 'topic', title: null });
  assert.deepEqual(parseInput('/topic Next  steps'), { cmd: 'topic', title: 'Next  steps' });
  assert.deepEqual(parseInput('/link'), { cmd: 'link', code: false, name: '' });
  assert.deepEqual(parseInput('/link --code --name Bo'), { cmd: 'link', code: true, name: 'Bo' });
  assert.deepEqual(parseInput('/link --name Bo Peep'), { cmd: 'link', code: false, name: 'Bo Peep' });
});

test('errors and escapes', () => {
  assert.match(parseInput('/nope').error, /\/nope/);
  assert.match(parseInput('/link --wat').error, /--wat/);
  assert.match(parseInput('/link --name').error, /--name/);
  assert.deepEqual(parseInput('//shrug'), { say: '/shrug' });
  assert.deepEqual(parseInput('/poll Q | a | b'), { say: '/poll Q | a | b' });
  assert.equal(parseInput('   ').say, undefined);
});
