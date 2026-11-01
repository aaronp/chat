import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../chat.mjs';
import * as polls from '../polls.mjs';
import * as reactions from '../reactions.mjs';
import * as ratings from '../ratings.mjs';
import * as pins from '../pins.mjs';
import * as outcomes from '../outcomes.mjs';

let n = 0;
const ev = (kind, data, author = 'p1') => ({ v: 1, id: 'e' + ++n, chat: 'c', room: null, author, at: 0, kind, data });
const text = { kind: 'text', text: 'hi', link: null, poll: null };
const poll = { kind: 'poll', text: '', link: null, poll: { question: 'Q?', options: ['a', 'b', 'c'] } };
const say = (id, body = text) => ev('message.sent', { id, body, target: null, meta: null });
const vote = (message, option, by) => ev('poll.voted', { message, option }, by);
const run = (...events) => replay([
  ev('participant.joined', { id: 'p1', name: 'Ada' }, 'p1'),
  ev('participant.joined', { id: 'p2', name: 'Bo' }, 'p2'),
  say('m1'), say('pl', poll), ...events,
]);
const lastReason = (s) => s.log.rejected.at(-1).reason;

test('each piece rejects an unknown message ID', () => {
  for (const [kind, data] of [
    ['poll.voted', { option: 0 }], ['poll.closed', {}], ['reaction.added', { emoji: '👍' }],
    ['rating.set', { dir: 1 }], ['pin.added', {}], ['outcome.added', { id: 'o1', topic: 't1' }],
  ]) {
    const s = run(ev('topic.added', { id: 't1', title: 'T' }), ev(kind, { message: 'nope', ...data }));
    assert.equal(s.log.rejected.length, 1, kind);
    assert.match(lastReason(s), /no message nope/, kind);
    assert.equal(run(ev(kind, { message: 'constructor', ...data })).log.rejected.length, 1, kind);
  }
});

test('only polls can be voted on or closed', () => {
  assert.match(lastReason(run(vote('m1', 0, 'p1'))), /only polls can be voted on/);
  assert.match(lastReason(run(ev('poll.closed', { message: 'm1' }))), /only polls can be closed/);
  assert.equal(polls.counts(run(), 'm1'), null);
  assert.equal(polls.counts(run(), 'nope'), null);
});

test('voting again moves your vote', () => {
  let s = run(vote('pl', 0, 'p1'), vote('pl', 2, 'p2'));
  assert.deepEqual(polls.counts(s, 'pl'), { counts: [1, 0, 1], total: 2 });
  s = run(vote('pl', 0, 'p1'), vote('pl', 1, 'p1'));
  assert.deepEqual(polls.counts(s, 'pl'), { counts: [0, 1, 0], total: 1 });
  assert.deepEqual(polls.counts(run(), 'pl'), { counts: [0, 0, 0], total: 0 });
});

test('voting in a closed poll is rejected', () => {
  const s = run(vote('pl', 0, 'p1'), ev('poll.closed', { message: 'pl' }), vote('pl', 1, 'p2'));
  assert.match(lastReason(s), /that poll is closed/);
  assert.equal(polls.isClosed(s, 'pl'), true);
  assert.equal(polls.isClosed(run(), 'pl'), false);
  assert.deepEqual(polls.counts(s, 'pl'), { counts: [1, 0, 0], total: 1 });
});

test('an out-of-range option is rejected', () => {
  const s = run(vote('pl', 3, 'p1'));
  assert.match(lastReason(s), /this poll has 3 options; got option 3/);
  assert.equal(polls.counts(s, 'pl').total, 0);
});

test('closing twice is rejected', () => {
  assert.match(lastReason(run(ev('poll.closed', { message: 'pl' }), ev('poll.closed', { message: 'pl' }))), /already closed/);
});

test('a participant who has not joined cannot vote, react, rate or pin', () => {
  const s = run(ev('poll.voted', { message: 'pl', option: 0 }, 'ghost'), ev('reaction.added', { message: 'm1', emoji: '👍' }, 'ghost'));
  assert.equal(s.log.rejected.length, 2);
  assert.match(lastReason(s), /ghost is not in the chat/);
});

test('a reaction must be a single emoji', () => {
  for (const emoji of ['a', '👍👍', '', ' ']) assert.match(lastReason(run(ev('reaction.added', { message: 'm1', emoji }))), /single emoji/, emoji);
  assert.deepEqual(reactions.of(run(ev('reaction.added', { message: 'm1', emoji: ' 👍 ' }, 'p1')), 'm1').map((r) => r.emoji), ['👍']);
});

test('reactions from the same person both count', () => {
  const s = run(ev('reaction.added', { message: 'm1', emoji: '👍' }), ev('reaction.added', { message: 'm1', emoji: '👍' }), ev('reaction.added', { message: 'm1', emoji: '🎉' }, 'p2'));
  assert.deepEqual(reactions.of(s, 'm1'), [
    { emoji: '👍', by: 'p1', seq: 5 }, { emoji: '👍', by: 'p1', seq: 6 }, { emoji: '🎉', by: 'p2', seq: 7 },
  ]);
  assert.deepEqual(reactions.of(s, 'pl'), []);
  assert.deepEqual(reactions.of(s, 'constructor'), []);
});

test('each person has one rating per message; the score is the sum', () => {
  const rate = (dir, by) => ev('rating.set', { message: 'm1', dir }, by);
  let s = run(rate(1, 'p1'), rate(1, 'p2'), rate(-1, 'p1'));
  assert.deepEqual(ratings.of(s, 'm1'), { p1: -1, p2: 1 });
  assert.equal(ratings.score(s, 'm1'), 0);
  s = run(rate(1, 'p1'), rate(1, 'p2'));
  assert.equal(ratings.score(s, 'm1'), 2);
  assert.equal(ratings.score(run(), 'm1'), 0);
  assert.deepEqual(ratings.of(run(), 'constructor'), {});
  assert.equal(run(ev('rating.set', { message: 'm1', dir: 2 })).log.rejected.length, 1);
});

test('0 withdraws it', () => {
  const s = run(ev('rating.set', { message: 'm1', dir: 1 }), ev('rating.set', { message: 'm1', dir: 0 }));
  assert.deepEqual(ratings.of(s, 'm1'), {});
  assert.equal(ratings.score(s, 'm1'), 0);
  assert.equal(s.log.rejected.length, 0);
});

test('pins list in pin order, and a re-pin goes to the end', () => {
  const pin = (message) => ev('pin.added', { message });
  const unpin = (message) => ev('pin.removed', { message });
  let s = run(pin('pl'), pin('m1'));
  assert.deepEqual(pins.list(s), ['pl', 'm1']);
  assert.equal(pins.isPinned(s, 'm1'), true);
  s = run(pin('pl'), pin('m1'), unpin('pl'), pin('pl'));
  assert.deepEqual(pins.list(s), ['m1', 'pl']);
  s = run(pin('pl'), unpin('pl'));
  assert.equal(pins.isPinned(s, 'pl'), false);
  assert.equal(pins.isPinned(s, 'constructor'), false);
});

test('pinning twice is rejected', () => {
  const s = run(ev('pin.added', { message: 'm1' }), ev('pin.added', { message: 'm1' }));
  assert.match(lastReason(s), /already pinned/);
  assert.deepEqual(pins.list(s), ['m1']);
});

test('unpinning something not pinned is rejected', () => {
  assert.match(lastReason(run(ev('pin.removed', { message: 'm1' }))), /not pinned/);
});

test('a pin works however old the message is', () => {
  const filler = Array.from({ length: 50 }, (_, i) => say('x' + i));
  const s = replay([
    ev('participant.joined', { id: 'p1', name: 'Ada' }), say('old'), ...filler,
    { ...ev('pin.added', { message: 'old' }), at: 1e12 },
  ]);
  assert.deepEqual(pins.list(s), ['old']);
});

test('an outcome stores the message ID, plus a poll\'s result at that moment', () => {
  const t = ev('topic.added', { id: 't1', title: 'T' });
  const s = run(t, vote('pl', 1, 'p1'), ev('outcome.added', { id: 'o1', topic: 't1', message: 'pl' }), vote('pl', 2, 'p2'), ev('outcome.added', { id: 'o2', topic: 't1', message: 'm1' }));
  assert.deepEqual(outcomes.get(s, 'o1'), { id: 'o1', topic: 't1', message: 'pl', pollResult: { counts: [0, 1, 0], total: 1 }, seq: 7, at: 0 });
  assert.equal(outcomes.get(s, 'o2').pollResult, null);
  assert.deepEqual(outcomes.ofTopic(s, 't1').map((o) => o.id), ['o1', 'o2']);
  assert.deepEqual(polls.counts(s, 'pl'), { counts: [0, 1, 1], total: 2 });
  assert.equal(outcomes.get(s, 'constructor'), null);
  assert.deepEqual(outcomes.ofTopic(s, 'constructor'), []);
});

test('a message can be an outcome of a topic once', () => {
  const s = run(ev('topic.added', { id: 't1', title: 'Budget' }), ev('outcome.added', { id: 'o1', topic: 't1', message: 'm1' }), ev('outcome.added', { id: 'o2', topic: 't1', message: 'm1' }));
  assert.match(lastReason(s), /already an outcome of “Budget”/);
  assert.equal(outcomes.get(s, 'o2'), null);
});

test('it can be an outcome of two topics', () => {
  const s = run(ev('topic.added', { id: 't1', title: 'A' }), ev('topic.added', { id: 't2', title: 'B' }),
    ev('outcome.added', { id: 'o1', topic: 't1', message: 'm1' }), ev('outcome.added', { id: 'o2', topic: 't2', message: 'm1' }));
  assert.equal(s.log.rejected.length, 0);
  assert.equal(outcomes.ofTopic(s, 't2').length, 1);
});

test('an outcome can be saved with no topic', () => {
  const s = run(vote('pl', 1, 'p1'), ev('outcome.added', { id: 'o1', topic: null, message: 'pl' }), vote('pl', 2, 'p2'), ev('outcome.added', { id: 'o2', topic: null, message: 'm1' }));
  assert.deepEqual(s.log.rejected, []);
  assert.deepEqual(outcomes.ofTopic(s, null).map((o) => o.id), ['o1', 'o2']);
  assert.equal(outcomes.get(s, 'o1').topic, null);
  assert.deepEqual(outcomes.get(s, 'o1').pollResult, { counts: [0, 1, 0], total: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
});

test('a message can be saved with no topic once, and that is separate from any topic, even one called "null"', () => {
  const s = run(ev('topic.added', { id: 'null', title: 'Odd' }), ev('outcome.added', { id: 'o1', topic: null, message: 'm1' }), ev('outcome.added', { id: 'o2', topic: null, message: 'm1' }));
  assert.match(lastReason(s), /already an outcome of “No topic”/);
  assert.equal(outcomes.get(s, 'o2'), null);
  const t = run(ev('topic.added', { id: 'null', title: 'Odd' }), ev('outcome.added', { id: 'o1', topic: null, message: 'm1' }), ev('outcome.added', { id: 'o2', topic: 'null', message: 'm1' }));
  assert.deepEqual(t.log.rejected, []);
  assert.deepEqual(outcomes.ofTopic(t, null).map((o) => o.id), ['o1']);
  assert.deepEqual(outcomes.ofTopic(t, 'null').map((o) => o.id), ['o2']);
});

test('a poll can have 12 options and takes a vote on the last, but not 13', () => {
  const options = (n) => ({ kind: 'poll', text: '', link: null, poll: { question: 'Q?', options: Array.from({ length: n }, (_, i) => 'o' + i) } });
  const s = run(say('big', options(12)), vote('big', 11, 'p1'), say('huge', options(13)));
  assert.equal(polls.counts(s, 'big').counts[11], 1);
  assert.equal(s.log.rejected.length, 1);
  assert.match(lastReason(s), /options/);
});

test('an unknown topic is rejected, and so is a duplicate outcome ID', () => {
  assert.match(lastReason(run(ev('outcome.added', { id: 'o1', topic: 'tx', message: 'm1' }))), /no topic "tx"/);
  const s = run(ev('topic.added', { id: 't1', title: 'A' }), ev('outcome.added', { id: 'o1', topic: 't1', message: 'm1' }), ev('outcome.added', { id: 'o1', topic: 't1', message: 'pl' }));
  assert.match(lastReason(s), /outcome o1 already exists/);
});
