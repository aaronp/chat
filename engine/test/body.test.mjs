import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBody } from '../body.mjs';

test('plain text is a text body', () => {
  assert.deepEqual(parseBody('  hello there '), { kind: 'text', text: 'hello there', link: null, poll: null });
});

test('an empty message is an error', () => assert.throws(() => parseBody('   '), /empty/));

test('/poll Q | A | B makes a poll', () => {
  assert.deepEqual(parseBody('/poll Lunch? | Ramen | Tacos').poll, { question: 'Lunch?', options: ['Ramen', 'Tacos'] });
  assert.equal(parseBody('/poll Lunch? | Ramen | Tacos').kind, 'poll');
});

test('poll mistakes are errors', () => {
  assert.throws(() => parseBody('/poll Lunch? | Ramen'), /at least two options/);
  const opts = (n) => Array.from({ length: n }, (_, i) => 'o' + i).join(' | ');
  assert.equal(parseBody('/poll Q | ' + opts(12)).poll.options.length, 12);
  assert.throws(() => parseBody('/poll Q | ' + opts(13)), /at most 12/);
  assert.throws(() => parseBody('/poll | a | b'), /question is empty/);
  assert.throws(() => parseBody('/poll Q | a | '), /option 2 is empty/);
  assert.throws(() => parseBody('/nope'), /unknown command \/nope/);
});

test('a URL makes a link body, with the rest as its comment', () => {
  const b = parseBody('look https://www.example.com/the-best_page.html now');
  assert.equal(b.kind, 'link');
  assert.equal(b.text, 'look now');
  assert.deepEqual(b.link, { url: 'https://www.example.com/the-best_page.html', domain: 'example.com', title: 'The best page' });
  assert.equal(parseBody('https://example.com').link.title, 'example.com');
});

test('1-3 emoji make an emoji body; more is text', () => {
  assert.deepEqual(parseBody('🎉 🎉'), { kind: 'emoji', text: '🎉🎉', link: null, poll: null });
  assert.equal(parseBody('👍🏽').kind, 'emoji');
  assert.equal(parseBody('🎉🎉🎉🎉').kind, 'text');
});
