// Pins what the chat does today, through a driver `{ model(), state(), do(action, atSeconds) }`. Tests read people and messages
// back by name and text from model() (ids are random) and assert what a person could see or the renderer draws.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { commands, messages, outcomes, pins, polls, topics } from '../../engine/index.mjs';
import * as idmap from '../../engine/idmap.mjs';
import { FADE } from '../stage-model.mjs';
import { createDriver as session } from './driver-session.mjs';

const DRIVERS = [['session', session]];

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const names = (xs) => xs.map((x) => x.name);
const design = (o = {}) => ({
  name: 'Sunset', mood: 'colour', moodColor: '#2B3A55', table: 'felt', tableColor: '#2F6B4F', image: null,
  accents: ['#F07167', '#5BC0EB', '#F7D94C'],
  fx: { rain: { amount: 0.4, speed: 0.5 }, sky: { cover: 0.5, speed: 0.3 }, sunset: { glow: 0.6 }, balls: { count: 24, size: 0.5, bounce: 0.5, colors: 'accents' }, ocean: { waves: 0.5, speed: 0.5 }, smoke: { density: 0.5, speed: 0.4 } },
  ...o,
});

for (const [driverName, createDriver] of DRIVERS) describe(`behaviour (${driverName})`, () => {
  // One fresh table per test: Ada, Bo, Cam, Dee unless told otherwise.
  const world = (seats) => {
    const d = createDriver({ seed: 7, epochMs: 0, seats });
    const w = {
      d, q: d.q, m: () => d.model(),
      seat: (n) => { const s = d.model().seats.find((x) => x.name === n); assert.ok(s, 'no seat ' + n); return s.id; },
      id: (text) => { const m = d.model().messages.find((x) => x.text === text || (x.poll && x.poll.question === text)); assert.ok(m, 'no message ' + text); return m.id; },
      msg: (text) => d.model().messages.find((x) => x.text === text || (x.poll && x.poll.question === text)),
      room: (n) => { const r = d.model().rooms.find((x) => x.name === n); assert.ok(r, 'no room ' + n); return r.id; },
      topic: (title) => topics.list(d.state()).find((x) => x.title === title).id,
      theme: (name) => d.model().themes.find((x) => x.name === name).id,
      toSeat: (n) => ({ kind: 'seat', id: w.seat(n) }),
      toMsg: (t) => ({ kind: 'msg', id: w.id(t) }),
      ok: (a, at) => { const r = d.do(a, at); assert.equal(r.error, undefined, 'unexpected error: ' + r.error); },
      fail: (a, at) => { const r = d.do(a, at); assert.equal(typeof r.error, 'string', 'expected an error'); return r.error; },
      say: (who, text, at, o = {}) => w.ok({ type: 'say', seat: w.seat(who), text, effect: 'auto', target: null, look: null, volume: 0.5, ...o }, at),
      sayFail: (who, text, at, o = {}) => w.fail({ type: 'say', seat: w.seat(who), text, effect: 'auto', target: null, look: null, volume: 0.5, ...o }, at),
      act: (type, at, o = {}) => w.ok({ type, ...o }, at),
      actFail: (type, at, o = {}) => w.fail({ type, ...o }, at),
      lives: (text) => w.q.livesOf(d.model()).get(w.id(text)),
      settings: (s, at) => w.ok({ type: 'settings', settings: s }, at),
      launch: (who, kind, target, at, flight = 0.5) => ({ type: 'launch', seat: w.seat(who), kind, target, from: { x: 0, y: 1.3 }, to: { x: 0, y: 0 }, flight }),
      // level: null (main table) or a room id; members: names or null
      breakout: (level, members, room, at) => w.ok({ type: 'breakout', level, members: members && members.map(w.seat), room }, at),
      breakoutFail: (level, members, room, at) => w.fail({ type: 'breakout', level, members: members && members.map(w.seat), room }, at),
    };
    return w;
  };
  const ROOM = (name = 'Room', priv = false) => ({ name, private: priv });

  describe('messages', () => {
    test('a text message keeps its text and is sent by the speaker', () => {
      const w = world(); w.say('Ada', 'hello there', 0);
      const m = w.msg('hello there');
      assert.equal(m.kind, 'text'); assert.equal(m.seat, w.seat('Ada')); assert.equal(m.target, null); assert.equal(m.effect, 'plain');
    });
    test('auto effect is inferred from the text', () => {
      const w = world(); let t = 0;
      const cases = [['HELLO', 'shout'], ['HELLO!!', 'slam'], ['(psst)', 'whisper'], ['quiet now...', 'whisper'], ['boo 👻', 'spooky'], ['puff 💨', 'smoke'], ['~drifting', 'smoke'], ['hello', 'plain']];
      for (const [text, effect] of cases) { w.say('Ada', text, t += 20); assert.equal(w.msg(text).effect, effect, text); }
    });
    test('an explicit effect wins over inference', () => {
      const w = world(); w.say('Ada', 'hello', 0, { effect: 'shout' });
      assert.equal(w.msg('hello').effect, 'shout');
    });
    test('a link becomes a link card with the rest of the text as comment', () => {
      const w = world(); w.say('Ada', 'look https://www.example.com/a-nice-page', 0);
      const m = w.m().messages[0];
      assert.equal(m.kind, 'link'); assert.equal(m.text, 'look'); assert.equal(m.link.domain, 'example.com'); assert.equal(m.link.title, 'A nice page'); assert.equal(m.effect, 'plain');
    });
    test('a poll command becomes a poll', () => {
      const w = world(); w.say('Ada', '/poll Lunch? | Ramen | Tacos', 0);
      const m = w.m().messages[0];
      assert.equal(m.kind, 'poll'); assert.equal(m.poll.question, 'Lunch?'); assert.deepEqual([...m.poll.options], ['Ramen', 'Tacos']);
    });
    test('emoji alone is an emoji message', () => {
      const w = world(); w.say('Ada', '🔥', 0);
      assert.equal(w.m().messages[0].kind, 'emoji');
    });
    test('bad poll, bad command and empty text are refused with a reason', () => {
      const w = world();
      assert.equal(w.sayFail('Ada', '/poll Lunch? | Ramen', 0), 'a poll needs a question and at least two options, e.g. "/poll Lunch? | Ramen | Tacos"');
      assert.equal(w.sayFail('Ada', '/nope', 0), 'unknown command /nope — the only command is /poll');
      assert.equal(w.sayFail('Ada', '   ', 0), 'message is empty');
      assert.equal(w.m().messages.length, 0);
    });
    test('a delivery effect on a link is refused', () => {
      const w = world();
      assert.equal(w.sayFail('Ada', 'https://example.com', 0, { effect: 'shout' }), 'the shout effect works on text messages; this one is a link — switch the effect to Auto');
    });
    test('a text look is kept on text and refused on a poll', () => {
      const w = world(); const look = { font: 'script', color: 'sky', bold: true, italic: false, strike: false };
      w.say('Ada', 'styled', 0, { look });
      assert.deepEqual({ ...w.msg('styled').look }, look);
      assert.equal(w.sayFail('Ada', '/poll Q | A | B', 1, { look }), 'fonts, colours and bold/italic/strike apply to written messages; this one is a poll — reset the text look first');
    });
    test('a message can be directed at a person', () => {
      const w = world(); w.say('Ada', 'psst', 0, { target: w.toSeat('Bo') });
      assert.deepEqual({ ...w.msg('psst').target }, { kind: 'seat', id: w.seat('Bo') });
    });
    test('a message cannot be directed at oneself', () => {
      const w = world();
      assert.match(w.sayFail('Ada', 'me', 0, { target: w.toSeat('Ada') }), /cannot direct a message at itself/);
      assert.match(w.sayFail('Ada', 'me', 0, { target: w.toSeat('Ada') }), /^a (seat|participant) /);
    });
    test('a reply points at the bubble it answers', () => {
      const w = world(); w.say('Ada', 'question', 0); w.say('Bo', 'answer', 1, { target: w.toMsg('question') });
      assert.deepEqual({ ...w.msg('answer').target }, { kind: 'msg', id: w.id('question') });
    });
    test('a reply to a bubble that has faded is refused', () => {
      const w = world(); w.settings({ replyKeepsAlive: false }, 0); w.say('Ada', 'question', 0);
      const gone = w.lives('question').dieAt;
      w.say('Bo', 'just in time', gone - 1, { target: w.toMsg('question') }); // fading but still there
      assert.equal(w.sayFail('Bo', 'too late', gone + 0.1, { target: w.toMsg('question') }), 'that bubble has already faded — pick something still on stage');
    });
    test('a failed action leaves the stage as it was, and a failed batch leaves nothing behind', () => {
      const w = world(); w.say('Ada', 'one', 0);
      const before = w.m().messages.length;
      w.sayFail('Ada', '   ', 1);
      assert.equal(w.m().messages.length, before);
      const r = w.d.do([{ type: 'say', seat: w.seat('Bo'), text: 'two', effect: 'auto', target: null, look: null, volume: 0.5 }, { type: 'say', seat: w.seat('Bo'), text: '   ', effect: 'auto', target: null, look: null, volume: 0.5 }], 2);
      assert.equal(r.error, 'message is empty');
      assert.equal(w.m().messages.length, before);
    });
    test('a batch of actions all happen at the same time', () => {
      const w = world();
      const say = (who, text) => ({ type: 'say', seat: w.seat(who), text, effect: 'auto', target: null, look: null, volume: 0.5 });
      w.ok([say('Ada', 'x'), say('Bo', 'y')], 3);
      assert.deepEqual(w.m().messages.map((m) => [m.text, m.at]), [['x', 3], ['y', 3]]);
    });
  });

  describe('how long a bubble lives (livesOf)', () => {
    test('timer: a short message lives its minimum reading time, then the timer is the cause', () => {
      const w = world(); w.say('Ada', 'hi', 10);
      const l = w.lives('hi'); close(l.dieAt, 14.5); assert.equal(l.cause, 'timer');
    });
    test('timer: longer text and links and polls read for longer', () => {
      const w = world(); w.say('Ada', 'x'.repeat(200), 0); w.say('Ada', 'https://example.com/a', 0); w.say('Ada', '/poll Q | A | B', 0);
      close(w.lives('x'.repeat(200)).dieAt, 12); close(w.q.livesOf(w.m()).get(w.m().messages[1].id).dieAt, 18); close(w.lives('Q').dieAt, 24);
    });
    test('timer: ttlScale multiplies the reading time', () => {
      const w = world(); w.settings({ ttlScale: 2 }, 0); w.say('Ada', 'hi', 0);
      close(w.lives('hi').dieAt, 9);
    });
    test('next-speaker: a bubble starts fading when someone else speaks, after at least 1.5 s', () => {
      const w = world(); w.settings({ expiry: 'next-speaker' }, 0);
      w.say('Ada', 'first', 0);
      assert.equal(w.lives('first').dieAt, Infinity); assert.equal(w.lives('first').cause, 'none');
      w.say('Bo', 'second', 0.5);
      close(w.lives('first').dieAt, 1.5 + FADE); assert.equal(w.lives('first').cause, 'next');
      assert.equal(w.lives('second').dieAt, Infinity);
    });
    test('next-speaker: speaking again yourself does not fade your own bubble', () => {
      const w = world(); w.settings({ expiry: 'next-speaker' }, 0);
      w.say('Ada', 'first', 0); w.say('Ada', 'again', 5);
      assert.equal(w.lives('first').dieAt, Infinity);
    });
    test('next-speaker: a later speaker at the same moment fades it at their time', () => {
      const w = world(); w.settings({ expiry: 'next-speaker' }, 0);
      w.say('Ada', 'first', 0); w.say('Bo', 'second', 7);
      close(w.lives('first').dieAt, 7 + FADE);
    });
    test('legacy both still replays: whichever comes first wins', () => {
      const w = world();
      const e = commands.setSetting(w.d.state(), { author: w.seat('Ada'), key: 'messages.expiry', scope: { room: null }, value: 'both' }, { ...w.d.chat.ctx, now: () => 0 });
      assert.equal(e.error, undefined); w.d.chat.send(e.event);
      w.say('Ada', 'quick', 0); w.say('Bo', 'soon', 2);
      close(w.lives('quick').dieAt, 2 + FADE); assert.equal(w.lives('quick').cause, 'next');
      w.say('Ada', 'slow', 10); w.say('Bo', 'later', 14);
      close(w.lives('slow').dieAt, 14.5); assert.equal(w.lives('slow').cause, 'timer');
    });
    test('replace stacking: the speaker\'s next message dissolves the older one', () => {
      const w = world(); w.settings({ stacking: 'replace' }, 0);
      w.say('Ada', 'old', 0); w.say('Ada', 'new', 2);
      close(w.lives('old').dieAt, 2 + FADE); assert.equal(w.lives('old').cause, 'replace');
      close(w.lives('new').dieAt, 6.5); assert.equal(w.lives('new').cause, 'timer');
    });
    test('reply keeps alive: a reply extends the bubble to 2.5 s past the reply', () => {
      const w = world(); w.say('Ada', 'question', 0); w.say('Bo', 'answer', 4, { target: w.toMsg('question') });
      close(w.lives('question').dieAt, 4 + 2.5 + FADE); assert.equal(w.lives('question').cause, 'timer');
    });
    test('reply keeps alive off: a reply changes nothing', () => {
      const w = world(); w.settings({ replyKeepsAlive: false }, 0);
      w.say('Ada', 'question', 0); w.say('Bo', 'answer', 4, { target: w.toMsg('question') });
      close(w.lives('question').dieAt, 4.5);
    });
  });

  describe('fading and clearing', () => {
    test('a message leaves the stage 8 s after it has faded, the next time anyone speaks', () => {
      const w = world(); w.say('Ada', 'gone soon', 0);
      const end = w.lives('gone soon').dieAt;
      w.say('Bo', 'still here check', end + 8 - 0.01);
      assert.ok(w.msg('gone soon'), 'present just before 8 s');
      w.say('Bo', 'now gone check', end + 8 + 0.01);
      assert.equal(w.msg('gone soon'), undefined);
      assert.ok(w.msg('now gone check'));
    });
    test('clear fades everything said so far, held bubbles included, and spares what comes after', () => {
      const w = world(); w.say('Ada', 'one', 0); w.say('Bo', 'two', 0.5);
      w.act('hold', 1, { msg: w.id('one'), on: true });
      w.act('clear', 2);
      for (const t of ['one', 'two']) { close(w.lives(t).dieAt, 2 + FADE); assert.equal(w.lives(t).cause, 'clear'); }
      w.say('Cam', 'after', 3);
      close(w.lives('after').dieAt, 7.5); assert.equal(w.lives('after').cause, 'timer');
    });
    test('clear releases holds: a held bubble no longer lives forever', () => {
      const w = world(); w.say('Ada', 'held', 0); w.act('hold', 1, { msg: w.id('held'), on: true });
      assert.equal(w.lives('held').dieAt, Infinity);
      w.act('clear', 2);
      assert.notEqual(w.lives('held').dieAt, Infinity);
      assert.equal(w.actFail('hold', 2.1, { msg: w.id('held'), on: false }), 'that bubble is not held');
    });
    test('clear leaves the pinned list alone', () => {
      const w = world(); w.say('Ada', 'keep', 0); w.act('pin', 1, { msg: w.id('keep') }); w.act('clear', 2);
      assert.equal(pins.list(w.d.state()).length, 1);
    });
  });

  describe('minuted chat history', () => {
    const topicAndTheme = (w) => {
      w.act('addTopic', 0, { title: 'Lunch' }); w.act('setTopic', 0, { topic: w.topic('Lunch') });
      w.act('addTheme', 0, { theme: design() }); w.act('setTheme', 0, { theme: w.theme('Sunset') });
    };
    test('off the record: nothing goes into the history', () => {
      const w = world(); w.say('Ada', 'secret', 0);
      assert.equal(w.m().history.length, 0);
    });
    test('on the record: a message goes in with its topic, theme and room', () => {
      const w = world(); topicAndTheme(w); w.act('record', 1, { on: true }); w.say('Ada', 'noted', 2);
      const h = w.m().history;
      assert.equal(h.length, 1); assert.equal(h[0].text, 'noted'); assert.equal(h[0].topic, w.topic('Lunch')); assert.equal(h[0].theme, w.theme('Sunset')); assert.equal(h[0].room, null);
    });
    test('a public breakout\'s messages are filed with their room', () => {
      const w = world(); w.act('record', 0, { on: true });
      w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.say('Ada', 'aside', 2);
      assert.equal(w.m().history[0].room, w.room('Side'));
    });
    test('going off the record stops filing; setting the same state again does nothing', () => {
      const w = world(); w.act('record', 0, { on: true }); w.act('record', 0.5, { on: true });
      assert.equal(w.m().record.on, true); assert.deepEqual(w.m().recordLog.map((r) => [r.on, r.at]), [[true, 0]]);
      w.say('Ada', 'kept', 1); w.act('record', 2, { on: false });
      assert.equal(w.m().record.on, false); assert.deepEqual(w.m().recordLog.map((r) => [r.on, r.at]), [[true, 0], [false, 2]]); w.say('Ada', 'dropped', 3);
      assert.deepEqual(w.m().history.map((h) => h.text), ['kept']);
    });
    test('recordMsg files a message at the time it was said, with the topic and theme of that moment', () => {
      const w = world(); topicAndTheme(w);
      w.act('record', 0, { on: true }); w.say('Ada', 'A', 1); w.act('record', 1.5, { on: false });
      w.say('Bo', 'B', 2); w.act('record', 2.5, { on: true }); w.say('Cam', 'C', 3);
      w.act('addTopic', 3.2, { title: 'Dinner' }); w.act('setTopic', 3.3, { topic: w.topic('Dinner') });
      w.act('recordMsg', 3.5, { msg: w.id('B') });
      assert.deepEqual(w.m().history.map((h) => h.text), ['A', 'B', 'C']);
      const b = w.m().history[1];
      assert.equal(b.topic, w.topic('Lunch')); assert.equal(b.theme, w.theme('Sunset'));
    });
    test('recordMsg is refused for a message already in the history', () => {
      const w = world(); w.act('record', 0, { on: true }); w.say('Ada', 'A', 1);
      assert.equal(w.actFail('recordMsg', 2, { msg: w.id('A') }), 'that message is already in the chat history');
      assert.equal(w.m().history.length, 1);
    });
    test('a private room\'s messages are not filed automatically, and making the room public does not file them', () => {
      const w = world(); w.act('record', 0, { on: true });
      w.breakout(null, ['Ada', 'Bo'], ROOM('Hush', true), 1); w.say('Ada', 'quiet words', 2);
      assert.equal(w.m().history.length, 0);
      w.act('roomSettings', 3, { room: w.room('Hush'), name: null, private: false });
      assert.equal(w.m().history.length, 0);
      w.say('Bo', 'open words', 4);
      assert.deepEqual(w.m().history.map((h) => h.text), ['open words']);
    });
    test('recordMsg on a private room\'s message is refused with its reason', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Hush', true), 1); w.say('Ada', 'quiet words', 2);
      assert.equal(w.actFail('recordMsg', 3, { msg: w.id('quiet words') }), 'that was said in a private room, so it can\'t go on the record');
    });
    test('recordMsg of a private-era message is allowed once the room has gone public (today\'s behaviour)', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Hush', true), 1); w.say('Ada', 'quiet words', 2);
      w.act('roomSettings', 3, { room: w.room('Hush'), name: null, private: false });
      w.act('recordMsg', 4, { msg: w.id('quiet words') });
      assert.deepEqual(w.m().history.map((h) => h.text), ['quiet words']);
    });
  });

  describe('pins', () => {
    test('a pin outlives its bubble', () => {
      const w = world(); w.act('addTopic', 0, { title: 'Lunch' }); w.act('setTopic', 0, { topic: w.topic('Lunch') });
      w.say('Ada', 'keep me', 1); w.act('pin', 2, { msg: w.id('keep me') });
      const id = w.id('keep me');
      w.say('Bo', 'much later', 100);
      assert.equal(w.msg('keep me'), undefined);
      assert.equal(pins.isPinned(w.d.state(), id), true);
      assert.equal(pins.list(w.d.state()).length, 1);
      const m = messages.get(w.d.state(), id);
      assert.equal(m.body.text, 'keep me'); assert.equal(topics.at(w.d.state(), m.seq).id, w.topic('Lunch'));
    });
    test('a pin does not keep the bubble alive', () => {
      const w = world(); w.say('Ada', 'pinned', 0); w.act('pin', 1, { msg: w.id('pinned') });
      close(w.lives('pinned').dieAt, 4.5);
    });
    test('pinning a fading bubble is refused', () => {
      const w = world(); w.say('Ada', 'fading', 0);
      assert.equal(w.actFail('pin', 4.5 - FADE + 0.1, { msg: w.id('fading') }), 'that bubble is already fading and cannot be pinned');
      assert.equal(pins.list(w.d.state()).length, 0);
    });
    test('pinning twice is refused', () => {
      const w = world(); w.say('Ada', 'once', 0); w.act('pin', 1, { msg: w.id('once') });
      assert.equal(w.actFail('pin', 1.5, { msg: w.id('once') }), 'that bubble is already pinned');
    });
    test('unpin works, also after the bubble has gone, and an unpinned bubble cannot be unpinned', () => {
      const w = world(); w.say('Ada', 'x', 0); const id = w.id('x'); w.act('pin', 1, { msg: id });
      w.say('Bo', 'later', 100);
      assert.equal(w.msg('x'), undefined);
      w.act('unpin', 101, { msg: id });
      assert.equal(pins.list(w.d.state()).length, 0);
      assert.equal(w.actFail('unpin', 102, { msg: id }), 'that bubble is not pinned');
    });
  });

  describe('holds', () => {
    test('a held bubble never fades', () => {
      const w = world(); w.say('Ada', 'stay', 0); w.act('hold', 1, { msg: w.id('stay'), on: true });
      assert.equal(w.lives('stay').dieAt, Infinity); assert.equal(w.lives('stay').cause, 'none');
      w.say('Bo', 'much later', 500);
      assert.ok(w.msg('stay'));
    });
    test('releasing lingers 1.5 s, then fades', () => {
      const w = world(); w.say('Ada', 'stay', 0); w.act('hold', 1, { msg: w.id('stay'), on: true }); w.act('hold', 10, { msg: w.id('stay'), on: false });
      close(w.lives('stay').dieAt, 10 + 1.5 + FADE); assert.equal(w.lives('stay').cause, 'release');
    });
    test('holding a fading bubble is refused', () => {
      const w = world(); w.say('Ada', 'fading', 0);
      assert.equal(w.actFail('hold', 4.5 - FADE + 0.1, { msg: w.id('fading'), on: true }), 'that bubble is already fading and cannot be held');
    });
    test('holding twice or releasing what is not held is refused', () => {
      const w = world(); w.say('Ada', 'x', 0);
      assert.equal(w.actFail('hold', 1, { msg: w.id('x'), on: false }), 'that bubble is not held');
      w.act('hold', 1, { msg: w.id('x'), on: true });
      assert.equal(w.actFail('hold', 2, { msg: w.id('x'), on: true }), 'that bubble is already held');
    });
  });

  describe('polls', () => {
    const poll = (w) => { w.say('Ada', '/poll Lunch? | Ramen | Tacos', 0); return w.id('Lunch?'); };
    test('voting moves your vote', () => {
      const w = world(); const id = poll(w);
      w.act('vote', 1, { seat: w.seat('Bo'), msg: id, option: 0 }); w.act('vote', 2, { seat: w.seat('Cam'), msg: id, option: 0 });
      w.act('vote', 3, { seat: w.seat('Bo'), msg: id, option: 1 });
      const by = idmap.get(w.d.state().polls.votes, id); // no query says who voted for what
      assert.deepEqual(by, { [w.seat('Bo')]: 1, [w.seat('Cam')]: 0 });
      assert.equal(polls.counts(w.d.state(), id).total, 2);
    });
    test('only polls can be voted on, and only for options that exist', () => {
      const w = world(); const id = poll(w); w.say('Ada', 'plain', 1);
      assert.equal(w.actFail('vote', 2, { seat: w.seat('Bo'), msg: w.id('plain'), option: 0 }), 'only polls can be voted on');
      assert.equal(w.actFail('vote', 2, { seat: w.seat('Bo'), msg: id, option: 2 }), 'this poll has 2 options; got option 2');
    });
    test('closing fades the poll', () => {
      const w = world(); const id = poll(w); w.act('closePoll', 5, { msg: id });
      close(w.lives('Lunch?').dieAt, 5 + FADE); assert.equal(w.lives('Lunch?').cause, 'closed');
    });
    test('closing fades it even if pinned or held', () => {
      const w = world(); const id = poll(w);
      w.act('pin', 1, { msg: id }); w.act('hold', 2, { msg: id, on: true });
      assert.equal(w.lives('Lunch?').dieAt, Infinity);
      w.act('closePoll', 5, { msg: id });
      close(w.lives('Lunch?').dieAt, 5 + FADE); assert.equal(w.lives('Lunch?').cause, 'closed');
    });
    test('voting after closing is refused, and so is closing twice or closing a non-poll', () => {
      const w = world(); const id = poll(w); w.say('Ada', 'plain', 1);
      assert.equal(w.actFail('closePoll', 2, { msg: w.id('plain') }), 'only polls can be closed');
      w.act('closePoll', 5, { msg: id });
      assert.equal(w.actFail('vote', 6, { seat: w.seat('Bo'), msg: id, option: 0 }), 'that poll is closed');
      assert.equal(w.actFail('closePoll', 6, { msg: id }), 'that poll is already closed');
    });
  });

  describe('ratings and shots', () => {
    const base = () => { const w = world(); w.say('Ada', 'target', 0); return w; };
    test('rate scales scoreAt: one vote per seat, latest counts, 0 withdraws', () => {
      const w = base(); const id = w.id('target');
      assert.equal(w.q.scoreAt(w.m(), id, 10), 0);
      w.act('rate', 1, { seat: w.seat('Bo'), msg: id, dir: 1 }); w.act('rate', 2, { seat: w.seat('Cam'), msg: id, dir: 1 });
      assert.equal(w.q.scoreAt(w.m(), id, 0.5), 0); assert.equal(w.q.scoreAt(w.m(), id, 1), 1); assert.equal(w.q.scoreAt(w.m(), id, 2), 2);
      w.act('rate', 3, { seat: w.seat('Bo'), msg: id, dir: -1 });
      assert.equal(w.q.scoreAt(w.m(), id, 3), 0);
      w.act('rate', 3.5, { seat: w.seat('Bo'), msg: id, dir: 0 });
      assert.equal(w.q.scoreAt(w.m(), id, 4), 1);
    });
    test('an upvote shot at a bubble rates it when it lands, a downvote lowers it', () => {
      const w = base(); const id = w.id('target');
      w.ok(w.launch('Bo', 'upvote', w.toMsg('target')), 1);
      assert.equal(w.q.scoreAt(w.m(), id, 1.4), 0); assert.equal(w.q.scoreAt(w.m(), id, 1.5), 1);
      w.ok(w.launch('Cam', 'downvote', w.toMsg('target')), 2);
      assert.equal(w.q.scoreAt(w.m(), id, 2.5), 0);
    });
    test('fire and bomb shorten the bubble\'s life to just after impact', () => {
      for (const [kind, cause] of [['fire', 'burn'], ['bomb', 'bomb']]) {
        const w = base(); w.ok(w.launch('Bo', kind, w.toMsg('target')), 1);
        const l = w.lives('target'); close(l.dieAt, 1.5 + 1.1); assert.equal(l.cause, cause);
        assert.ok(l.dieAt < 4.5);
      }
    });
    test('a snowball extends the bubble\'s life while it is iced', () => {
      const w = base(); w.ok(w.launch('Bo', 'snowball', w.toMsg('target')), 1);
      const l = w.lives('target'); close(l.dieAt, 1.5 + 4 + FADE); assert.equal(l.cause, 'thaw');
    });
    test('a shot at a bubble that will be gone before it lands is refused', () => {
      const w = base();
      assert.equal(w.fail(w.launch('Bo', 'fire', w.toMsg('target'), 0, 1), 4), 'that bubble will have gone before the shot lands');
    });
    test('a shot at a person queues the matching emote for the moment of impact', () => {
      const kinds = { upvote: 'bounce', downvote: 'shrink', snowball: 'freeze', fire: 'fire', bomb: 'blowup' };
      let t = 0;
      for (const [shot, emote] of Object.entries(kinds)) {
        const w = world(); w.ok(w.launch('Ada', shot, w.toSeat('Bo')), t += 1);
        const es = w.m().emotes;
        assert.equal(es.length, 1); assert.equal(es[0].seat, w.seat('Bo')); assert.equal(es[0].kind, emote); close(es[0].at, t + 0.5);
      }
    });
    test('a shot is recorded for the renderer, and a miss is fine', () => {
      const w = world(); w.ok(w.launch('Ada', 'snowball', null), 1);
      assert.equal(w.m().shots.length, 1); assert.equal(w.m().shots[0].seat, w.seat('Ada')); assert.equal(w.m().emotes.length, 0);
    });
    test('an emote plays on the seat', () => {
      const w = world(); w.act('emote', 1, { seat: w.seat('Bo'), kind: 'blush' });
      assert.equal(w.m().emotes[0].seat, w.seat('Bo')); assert.equal(w.m().emotes[0].kind, 'blush');
    });
    test('hitting yourself is refused', () => {
      const w = world();
      assert.equal(w.fail(w.launch('Ada', 'fire', w.toSeat('Ada')), 1), 'you cannot hit yourself');
      assert.equal(w.m().shots.length, 0);
    });
    test('a shot at someone at another table is refused', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.act('maximise', 2, { room: w.room('Side') });
      assert.equal(w.fail(w.launch('Ada', 'fire', w.toSeat('Dee')), 3), 'Dee is at another table');
      assert.equal(w.fail(w.launch('Dee', 'fire', w.toSeat('Ada')), 3), 'Ada is at another table');
    });
  });

  describe('rooms', () => {
    test('starting a breakout creates a room with its members, shown dimmed around them', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 5);
      const r = w.m().rooms[0];
      assert.equal(r.name, 'Side'); assert.equal(r.private, false); assert.deepEqual([...r.members], [w.seat('Ada'), w.seat('Bo')]);
      const v = w.q.levelView(w.m(), null);
      assert.deepEqual([...v.breakout.members], [w.seat('Ada'), w.seat('Bo')]); assert.equal(v.breakout.prev, null); assert.equal(v.breakout.at, 5);
      assert.deepEqual(names(v.seats), ['Ada', 'Bo', 'Cam', 'Dee']);
    });
    test('changing members logs joins and leaves', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 5); w.breakout(null, ['Bo', 'Cam'], null, 6);
      const v = w.q.levelView(w.m(), null);
      assert.deepEqual([...v.breakout.members], [w.seat('Bo'), w.seat('Cam')]); assert.deepEqual([...v.breakout.prev], [w.seat('Ada'), w.seat('Bo')]);
      const ev = w.q.roomTimeline(w.m())[0].events;
      assert.deepEqual(ev.map((e) => [e.at, e.kind, [...e.seats]]), [[5, 'start', [w.seat('Ada'), w.seat('Bo')]], [6, 'join', [w.seat('Cam')]], [6, 'leave', [w.seat('Ada')]]]);
    });
    test('ending a breakout clears the group and closes the room\'s timeline', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 5); w.breakout(null, null, null, 9);
      const v = w.q.levelView(w.m(), null);
      assert.equal(v.breakout.members, null); assert.deepEqual([...v.breakout.prev], [w.seat('Ada'), w.seat('Bo')]);
      const t = w.q.roomTimeline(w.m())[0];
      assert.equal(t.start, 5); assert.equal(t.end, 9); assert.equal(t.events.at(-1).kind, 'end');
    });
    test('room details are only given when a breakout starts', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 5);
      assert.equal(w.breakoutFail(null, ['Cam', 'Dee'], ROOM('Other'), 6), 'room details are only given when a breakout starts — use roomSettings to change them');
    });
    test('a breakout cannot list a person twice', () => {
      const w = world();
      assert.match(w.breakoutFail(null, ['Ada', 'Ada'], ROOM(), 1), /lists a (seat|participant) twice/);
      assert.equal(w.m().rooms.length, 0);
    });
    test('roomSettings renames a room and changes its privacy', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1);
      w.act('roomSettings', 2, { room: w.room('Side'), name: '  Plans ', private: true });
      assert.equal(w.m().rooms[0].name, 'Plans'); assert.equal(w.m().rooms[0].private, true);
      w.act('roomSettings', 3, { room: w.room('Plans'), name: null, private: null });
      assert.equal(w.m().rooms[0].name, 'Plans'); assert.equal(w.m().rooms[0].private, true);
    });
    test('maximising gives the members their own table and takes them from the outer one', () => {
      const w = world(); w.say('Ada', 'before', 0.5); w.breakout(null, ['Ada', 'Bo', 'Cam'], ROOM('Side'), 1);
      w.say('Ada', 'inside', 2); w.act('maximise', 3, { room: w.room('Side') }); w.say('Dee', 'outside', 4);
      const r = w.room('Side');
      assert.equal(w.q.seatLevel(w.m(), w.seat('Ada')), r); assert.equal(w.q.seatLevel(w.m(), w.seat('Dee')), null);
      const main = w.q.levelView(w.m(), null), inner = w.q.levelView(w.m(), r);
      assert.deepEqual(names(main.seats), ['Dee']); assert.deepEqual(main.messages.map((m) => m.text), ['outside']);
      assert.deepEqual(names(inner.seats), ['Ada', 'Bo', 'Cam']); assert.deepEqual(inner.messages.map((m) => m.text), ['inside']);
      // said at the main table by someone now maximised away: shown at neither table
      assert.ok(w.msg('before')); assert.ok(!main.messages.some((m) => m.text === 'before')); assert.ok(!inner.messages.some((m) => m.text === 'before'));
      assert.equal(main.breakout.members, null); assert.equal(inner.breakout.members, null);
      assert.deepEqual(w.q.levelPath(w.m(), null), []); assert.deepEqual(w.q.levelPath(w.m(), r), [r]);
    });
    test('a breakout\'s chat is part of the main table until it is maximised', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.say('Ada', 'aside', 2);
      assert.deepEqual(w.q.levelView(w.m(), null).messages.map((m) => m.text), ['aside']);
      assert.equal(w.msg('aside').room, w.room('Side'));
    });
    test('people at different tables cannot address each other', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.act('maximise', 2, { room: w.room('Side') });
      assert.equal(w.sayFail('Dee', 'hi', 3, { target: w.toSeat('Ada') }), 'Ada is at another table right now');
      assert.equal(w.breakoutFail(w.room('Side'), ['Ada', 'Dee'], ROOM('X'), 3), 'Dee is at another table, so cannot join this breakout');
    });
    test('maximise needs two people and a running, not-yet-maximised room', () => {
      const w = world(); w.breakout(null, ['Ada'], ROOM('Solo'), 1);
      assert.equal(w.actFail('maximise', 2, { room: w.room('Solo') }), 'a room needs at least two people to maximise');
      w.breakout(null, ['Ada', 'Bo'], null, 3); w.act('maximise', 4, { room: w.room('Solo') });
      assert.equal(w.actFail('maximise', 5, { room: w.room('Solo') }), 'Solo is already maximised');
      assert.equal(w.breakoutFail(null, null, null, 6), 'Solo is maximised from this table — leave it before starting, changing or ending a breakout here');
    });
    test('leaving returns the members to the outer table', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.act('maximise', 2, { room: w.room('Side') });
      w.say('Ada', 'in room', 2.5);
      assert.deepEqual(w.q.levelView(w.m(), null).messages.map((m) => m.text), []);
      assert.deepEqual(w.q.levelView(w.m(), w.room('Side')).messages.map((m) => m.text), ['in room']);
      w.act('leave', 3, { room: w.room('Side') });
      assert.deepEqual(w.q.levelView(w.m(), null).messages.map((m) => m.text), ['in room']); // the room's chat returns to the outer table
      assert.equal(w.q.seatLevel(w.m(), w.seat('Ada')), null);
      assert.deepEqual(names(w.q.levelView(w.m(), null).seats), ['Ada', 'Bo', 'Cam', 'Dee']);
      assert.deepEqual([...w.q.levelView(w.m(), null).breakout.members], [w.seat('Ada'), w.seat('Bo')]); // carries on as an ordinary breakout
      assert.equal(w.actFail('leave', 4, { room: w.room('Side') }), 'Side is not maximised');
    });
    test('nested rooms: a room inside a maximised room can be maximised in turn', () => {
      const w = world(['Ada', 'Bo', 'Cam', 'Dee', 'Eli']);
      w.say('Ada', 'ada-main', 0.5); w.say('Eli', 'main-early', 0.7);
      w.breakout(null, ['Ada', 'Bo', 'Cam', 'Dee'], ROOM('Outer'), 1); w.act('maximise', 2, { room: w.room('Outer') });
      const outer = w.room('Outer');
      w.say('Cam', 'outer-chat', 2.5);
      w.breakout(outer, ['Ada', 'Bo'], ROOM('Inner'), 3);
      const lv = w.q.levelView(w.m(), outer); // a running breakout at the room's own table
      assert.deepEqual([...lv.breakout.members], [w.seat('Ada'), w.seat('Bo')]); assert.equal(lv.breakout.prev, null); assert.equal(lv.breakout.at, 3);
      w.say('Ada', 'inner-chat', 3.5); w.say('Dee', 'outer-two', 3.6);
      assert.deepEqual(w.q.levelView(w.m(), outer).messages.map((m) => m.text), ['outer-chat', 'inner-chat', 'outer-two']); // breakout chat shows at its parent table until maximised
      w.act('maximise', 4, { room: w.room('Inner') });
      const inner = w.room('Inner');
      w.say('Eli', 'main-chat', 4.5);
      assert.deepEqual(w.q.levelView(w.m(), null).messages.map((m) => m.text), ['main-early', 'main-chat']);
      assert.deepEqual(w.q.levelView(w.m(), outer).messages.map((m) => m.text), ['outer-chat', 'outer-two']);
      assert.deepEqual(w.q.levelView(w.m(), inner).messages.map((m) => m.text), ['inner-chat']);
      assert.equal(w.q.levelView(w.m(), outer).breakout.members, null); // maximised away, so no breakout shows at the outer table
      assert.equal(w.q.seatLevel(w.m(), w.seat('Ada')), inner); assert.equal(w.q.seatLevel(w.m(), w.seat('Cam')), outer); assert.equal(w.q.seatLevel(w.m(), w.seat('Eli')), null);
      assert.deepEqual(w.q.levelPath(w.m(), inner), [outer, inner]);
      assert.deepEqual(names(w.q.levelView(w.m(), outer).seats), ['Cam', 'Dee']); assert.deepEqual(names(w.q.levelView(w.m(), inner).seats), ['Ada', 'Bo']);
      assert.deepEqual(w.q.roomTimeline(w.m()).map((r) => [r.name, r.depth, r.parent]), [['Outer', 0, null], ['Inner', 1, outer]]);
    });
    test('leaving a room closes the rooms maximised inside it', () => {
      const w = world(['Ada', 'Bo', 'Cam', 'Dee', 'Eli']);
      w.breakout(null, ['Ada', 'Bo', 'Cam', 'Dee'], ROOM('Outer'), 1); w.act('maximise', 2, { room: w.room('Outer') });
      w.breakout(w.room('Outer'), ['Ada', 'Bo'], ROOM('Inner'), 3); w.act('maximise', 4, { room: w.room('Inner') });
      w.act('leave', 5, { room: w.room('Outer') });
      assert.equal(w.q.seatLevel(w.m(), w.seat('Ada')), null);
      const tl = w.q.roomTimeline(w.m());
      assert.deepEqual(tl[1].events.map((e) => e.kind), ['start', 'open', 'close']); assert.equal(tl[1].events[2].at, 5);
      assert.deepEqual(tl[0].events.map((e) => e.kind), ['start', 'open', 'close']);
      assert.deepEqual(tl[1].opened.map((o) => [o.from, o.to]), [[4, 5]]);
      const out = w.m().zoomLog.at(-1);
      assert.equal(out.dir, 'out'); assert.equal(out.at, 5); assert.equal(out.room, w.room('Outer'));
      assert.deepEqual([...out.closed].sort(), [w.room('Outer'), w.room('Inner')].sort());
    });
    test('ending a room ends the rooms inside it', () => {
      const w = world(['Ada', 'Bo', 'Cam', 'Dee', 'Eli']);
      w.breakout(null, ['Ada', 'Bo', 'Cam', 'Dee'], ROOM('Outer'), 1); w.act('maximise', 2, { room: w.room('Outer') });
      w.breakout(w.room('Outer'), ['Ada', 'Bo'], ROOM('Inner'), 3);
      w.act('leave', 4, { room: w.room('Outer') });
      w.breakout(null, null, null, 6);
      const tl = w.q.roomTimeline(w.m());
      assert.equal(tl[0].end, 6); assert.equal(tl[1].end, 6);
      assert.equal(tl[1].events.at(-1).kind, 'end');
    });
    test('maximise and leave show up in the room\'s timeline with who was in it', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.act('maximise', 2, { room: w.room('Side') }); w.act('leave', 3, { room: w.room('Side') });
      const t = w.q.roomTimeline(w.m())[0];
      assert.deepEqual(t.events.map((e) => [e.at, e.kind]), [[1, 'start'], [2, 'open'], [3, 'close']]);
      assert.deepEqual(w.m().zoomLog.map((z) => [z.dir, z.room, z.at, [...z.closed]]), [['in', w.room('Side'), 2, []], ['out', w.room('Side'), 3, [w.room('Side')]]]);
      assert.deepEqual([...t.everyone], [w.seat('Ada'), w.seat('Bo')]); assert.equal(t.depth, 0); assert.equal(t.end, null);
    });
    test('private rooms are in the timeline even though their chat is hidden', () => {
      const w = world(); w.breakout(null, ['Ada', 'Bo'], ROOM('Hush', true), 1);
      const t = w.q.roomTimeline(w.m())[0]; assert.equal(t.private, true); assert.equal(t.name, 'Hush');
    });
  });

  describe('anonymity', () => {
    test('room-wide: messages sent while it is on are anonymous, and stay so when it is switched off', () => {
      const w = world(); assert.equal(w.q.isAnon(w.d.state(), w.seat('Ada')), false);
      w.act('anon', 0, { seat: null, on: true }); assert.equal(w.q.isAnon(w.d.state(), w.seat('Bo')), true);
      w.say('Ada', 'masked', 1);
      w.act('anon', 2, { seat: null, on: false }); w.say('Ada', 'named', 3);
      assert.equal(w.q.isAnon(w.d.state(), w.seat('Ada')), false);
      assert.equal(w.msg('masked').anon, true); assert.equal(w.msg('named').anon, false);
    });
    test('per seat: only that person is hidden, and others are not', () => {
      const w = world(); w.act('anon', 0, { seat: w.seat('Ada'), on: true });
      assert.equal(w.q.isAnon(w.d.state(), w.seat('Ada')), true); assert.equal(w.q.isAnon(w.d.state(), w.seat('Bo')), false);
      w.say('Ada', 'hidden', 1); w.say('Bo', 'seen', 2);
      w.act('anon', 3, { seat: w.seat('Ada'), on: false });
      assert.equal(w.msg('hidden').anon, true); assert.equal(w.msg('seen').anon, false); assert.equal(w.q.isAnon(w.d.state(), w.seat('Ada')), false);
    });
    test('anonymous messages count as someone else for next-speaker fading', () => {
      const w = world(); w.settings({ expiry: 'next-speaker' }, 0); w.act('anon', 0, { seat: w.seat('Ada'), on: true });
      w.say('Ada', 'one', 1); w.say('Ada', 'two', 5);
      close(w.lives('one').dieAt, 5 + FADE); assert.equal(w.lives('one').cause, 'next');
    });
  });

  describe('settings', () => {
    test('stacking applies live: the setting at the time of the later message decides', () => {
      const w = world();
      w.say('Ada', 'a1', 0);
      w.settings({ stacking: 'replace' }, 1); w.say('Ada', 'a2', 2);
      assert.equal(w.lives('a1').cause, 'replace');
      w.settings({ stacking: 'push' }, 3); w.say('Ada', 'a3', 4);
      assert.equal(w.lives('a2').cause, 'timer');
    });
    test('expiry is snapshotted on each message when it is sent', () => {
      const w = world(); w.say('Ada', 'old', 0);
      w.settings({ expiry: 'next-speaker' }, 1); w.say('Bo', 'new', 2);
      assert.equal(w.lives('old').cause, 'timer'); close(w.lives('old').dieAt, 4.5);
      assert.equal(w.lives('new').dieAt, Infinity);
      w.say('Cam', 'newer', 6);
      close(w.lives('new').dieAt, 6 + FADE); assert.equal(w.lives('new').cause, 'next');
    });
    test('a change to ttlScale only affects later messages', () => {
      const w = world(); w.say('Ada', 'before', 0); w.settings({ ttlScale: 4 }, 1); w.say('Ada', 'after', 1);
      close(w.lives('before').dieAt, 4.5); close(w.lives('after').dieAt, 19);
    });
  });

  describe('topics, outcomes and themes', () => {
    test('adding a topic does not make it current; setting it does; setting it again is a no-op', () => {
      const w = world(); w.act('addTopic', 0, { title: '  Friday   lunch ' });
      assert.equal(topics.list(w.d.state())[0].title, 'Friday lunch'); assert.equal(w.q.currentTopic(w.d.state()), null);
      const id = w.topic('Friday lunch');
      w.act('setTopic', 1, { topic: id }); assert.equal(w.q.currentTopic(w.d.state()), id);
      const n = w.d.state().topics.log.length;
      w.act('setTopic', 2, { topic: id }); assert.equal(w.d.state().topics.log.length, n);
      w.act('setTopic', 3, { topic: null }); assert.equal(w.q.currentTopic(w.d.state()), null);
    });
    test('an unknown topic is refused', () => {
      const w = world(); assert.equal(w.actFail('setTopic', 0, { topic: 'nope' }), 'no topic "nope"');
    });
    test('an outcome keeps a message, and a poll with its result at that moment', () => {
      const w = world(); w.act('addTopic', 0, { title: 'Lunch' });
      w.say('Ada', '/poll Lunch? | Ramen | Tacos', 0); const id = w.id('Lunch?');
      w.act('vote', 1, { seat: w.seat('Bo'), msg: id, option: 0 }); w.act('vote', 1, { seat: w.seat('Cam'), msg: id, option: 0 });
      w.act('addOutcome', 2, { topic: w.topic('Lunch'), msg: id });
      w.act('vote', 3, { seat: w.seat('Dee'), msg: id, option: 1 });
      const o = outcomes.ofTopic(w.d.state(), w.topic('Lunch'))[0];
      assert.equal(o.topic, w.topic('Lunch')); assert.equal(messages.get(w.d.state(), o.message).body.poll.question, 'Lunch?');
      assert.deepEqual([...o.pollResult.counts], [2, 0]); assert.equal(o.pollResult.total, 2);
    });
    test('a poll is saved with no topic when none is set, and can be closed in the same step', () => {
      const w = world();
      w.say('Ada', '/poll Lunch? | A | B', 0);
      const id = w.id('Lunch?');
      w.act('vote', 1, { seat: w.seat('Bo'), msg: id, option: 1 });
      w.ok([{ type: 'addOutcome', topic: null, msg: id }, { type: 'closePoll', msg: id }], 2);
      const [o] = outcomes.ofTopic(w.d.state(), null);
      assert.equal(o.message, id);
      assert.deepEqual(o.pollResult, { counts: [0, 1], total: 1 });
      assert.equal(w.actFail('addOutcome', 2.5, { topic: null, msg: id }), 'that\'s already an outcome of “No topic”');
    });
    test('a poll takes 12 options, and a vote on the twelfth; 13 are refused', () => {
      const w = world();
      const opts = (n) => Array.from({ length: n }, (_, i) => 'o' + i).join(' | ');
      w.say('Ada', '/poll Big? | ' + opts(12), 0);
      w.act('vote', 1, { seat: w.seat('Bo'), msg: w.id('Big?'), option: 11 });
      assert.equal(polls.counts(w.d.state(), w.id('Big?')).counts[11], 1);
      assert.equal(w.sayFail('Ada', '/poll Huge? | ' + opts(13), 2), 'polls take at most 12 options');
    });
    test('an outcome of an ordinary message has no poll result, survives the bubble, and can be added once', () => {
      const w = world(); w.act('addTopic', 0, { title: 'Lunch' });
      w.say('Ada', 'we decided', 0); const id = w.id('we decided');
      w.act('addOutcome', 1, { topic: w.topic('Lunch'), msg: id });
      assert.equal(w.actFail('addOutcome', 2, { topic: w.topic('Lunch'), msg: id }), 'that\'s already an outcome of “Lunch”');
      w.say('Bo', 'much later', 100);
      assert.equal(w.msg('we decided'), undefined);
      const os = outcomes.ofTopic(w.d.state(), w.topic('Lunch'));
      assert.equal(os.length, 1); assert.equal(messages.get(w.d.state(), os[0].message).body.text, 'we decided'); assert.equal(os[0].pollResult, null);
    });
    test('setTheme logs a crossfade entry; the same theme again is a no-op; null returns to the plain room', () => {
      const w = world(); w.act('addTheme', 0, { theme: design() });
      assert.equal(w.q.currentTheme(w.m()), null);
      w.act('setTheme', 3, { theme: w.theme('Sunset') });
      assert.equal(w.q.currentTheme(w.m()), w.theme('Sunset'));
      assert.deepEqual({ ...w.m().themeLog.at(-1) }, { theme: w.theme('Sunset'), at: 3 });
      const n = w.m().themeLog.length;
      w.act('setTheme', 4, { theme: w.theme('Sunset') }); assert.equal(w.m().themeLog.length, n);
      w.act('setTheme', 5, { theme: null }); assert.equal(w.q.currentTheme(w.m()), null);
      assert.equal(w.m().themeLog.at(-1).at, 5);
    });
    test('updateTheme replaces the design, and a showing theme stays current', () => {
      const w = world(); w.act('addTheme', 0, { theme: design() }); const id = w.theme('Sunset');
      w.act('setTheme', 1, { theme: id });
      w.act('updateTheme', 2, { theme: id, design: design({ name: 'Dusk', table: 'wood', tableColor: '#112233' }) });
      const th = w.m().themes[0];
      assert.equal(th.name, 'Dusk'); assert.equal(th.table, 'wood'); assert.equal(th.tableColor, '#112233'); assert.equal(w.m().themes.length, 1);
      assert.equal(w.q.currentTheme(w.m()), id);
    });
    test('a photo table needs an image, and only a photo table takes one', () => {
      const w = world();
      assert.equal(w.actFail('addTheme', 0, { theme: design({ table: 'photo', image: null }) }), 'a photo table needs an image');
      assert.equal(w.actFail('addTheme', 0, { theme: design({ table: 'felt', image: 'img1' }) }), 'only a photo table takes an image');
      w.act('addTheme', 0, { theme: design({ table: 'photo', image: 'img1' }) });
      assert.equal(w.m().themes.length, 1);
    });
    test('an unknown theme is refused', () => {
      const w = world(); assert.equal(w.actFail('setTheme', 0, { theme: 'nope' }), 'no theme "nope"');
    });
  });

  describe('seats', () => {
    test('addSeat adds a person and slides the ring', () => {
      const w = world(); w.act('addSeat', 5, { name: ' Eli ' });
      assert.deepEqual(names(w.m().seats), ['Ada', 'Bo', 'Cam', 'Dee', 'Eli']);
      assert.deepEqual({ ...w.m().seatsChange }, { at: 5, prevCount: 4 });
      assert.deepEqual(names(w.q.levelView(w.m(), null).seats), ['Ada', 'Bo', 'Cam', 'Dee', 'Eli']);
    });
    test('a new person can speak', () => {
      const w = world(); w.act('addSeat', 1, { name: 'Eli' }); w.say('Eli', 'hi all', 2);
      assert.equal(w.msg('hi all').seat, w.seat('Eli'));
    });
    test('duplicate names are refused, whatever the case', () => {
      const w = world();
      assert.equal(w.actFail('addSeat', 1, { name: 'ada' }), 'there is already someone called ada');
      assert.equal(w.m().seats.length, 4);
    });
    test('12 is the maximum', () => {
      const w = world();
      for (let i = 5; i <= 12; i++) w.act('addSeat', i, { name: 'P' + i });
      assert.equal(w.m().seats.length, 12);
      assert.equal(w.actFail('addSeat', 20, { name: 'P13' }), 'the table seats at most 12 people');
      assert.equal(w.m().seats.length, 12);
    });
    test('moveSeat is remembered per table, and null recentres', () => {
      const w = world(); const ada = w.seat('Ada');
      w.act('moveSeat', 1, { seat: ada, to: { x: 0.5, y: 0.25 }, instant: true });
      let mv = w.q.levelView(w.m(), null).seatMoves[ada];
      assert.deepEqual({ ...mv.to }, { x: 0.5, y: 0.25 }); assert.equal(mv.instant, true); assert.equal(mv.at, 1);
      w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 2); w.act('maximise', 3, { room: w.room('Side') });
      w.act('moveSeat', 4, { seat: ada, to: { x: -0.5, y: 0 }, instant: false });
      mv = w.q.levelView(w.m(), w.room('Side')).seatMoves[ada];
      assert.deepEqual({ ...mv.to }, { x: -0.5, y: 0 }); assert.equal(mv.from, null);
      assert.deepEqual({ ...w.q.levelView(w.m(), null).seatMoves[ada].to }, { x: 0.5, y: 0.25 });
      w.act('moveSeat', 5, { seat: ada, to: null, instant: false });
      assert.equal(w.q.levelView(w.m(), w.room('Side')).seatMoves[ada].to, null);
      assert.deepEqual({ ...w.q.levelView(w.m(), w.room('Side')).seatMoves[ada].from }, { x: -0.5, y: 0 });
      assert.deepEqual({ ...w.q.levelView(w.m(), null).seatMoves[ada].to }, { x: 0.5, y: 0.25 });
    });
    test('reacting to a bubble is tallied on it', () => {
      const w = world(); w.say('Ada', 'nice', 0); w.act('react', 1, { seat: w.seat('Bo'), msg: w.id('nice'), emoji: '🔥' });
      const rs = w.m().reactions[w.id('nice')];
      assert.equal(rs.length, 1); assert.equal(rs[0].emoji, '🔥'); assert.equal(rs[0].seat, w.seat('Bo'));
      assert.equal(w.actFail('react', 2, { seat: w.seat('Bo'), msg: w.id('nice'), emoji: 'ab' }), 'a reaction must be a single emoji');
    });
  });

  describe('bubbles that have been pruned', () => {
    const pruned = () => { const w = world(); w.act('addTopic', 0, { title: 'T' }); w.say('Ada', 'gone', 1); const id = w.id('gone'); w.say('Bo', 'later', 100); assert.equal(w.msg('gone'), undefined); return [w, id, `message "${id}" is no longer on stage`]; };
    const bo = (w) => w.seat('Bo');
    const cases = {
      vote: (w, id) => ({ seat: bo(w), msg: id, option: 0 }), react: (w, id) => ({ seat: bo(w), msg: id, emoji: '🔥' }),
      rate: (w, id) => ({ seat: bo(w), msg: id, dir: 1 }), hold: (w, id) => ({ msg: id, on: true }), pin: (w, id) => ({ msg: id }),
      closePoll: (w, id) => ({ msg: id }), addOutcome: (w, id) => ({ topic: w.topic('T'), msg: id }), recordMsg: (w, id) => ({ msg: id }),
    };
    for (const [type, args] of Object.entries(cases)) {
      test(`${type} on a bubble that has gone says it is no longer on stage`, () => {
        const [w, id, text] = pruned();
        assert.equal(w.actFail(type, 101, args(w, id)), text);
      });
    }
    test('unpin is the exception: it still works after the bubble has gone', () => {
      const w = world(); w.say('Ada', 'gone', 1); const id = w.id('gone'); w.act('pin', 2, { msg: id }); w.say('Bo', 'later', 100);
      w.act('unpin', 101, { msg: id });
    });
    test('a bubble\'s votes, reactions and ratings go with it', () => {
      const w = world(); w.say('Ada', '/poll Q | A | B', 0); const id = w.id('Q');
      w.act('vote', 1, { seat: w.seat('Bo'), msg: id, option: 0 }); w.act('react', 1, { seat: w.seat('Bo'), msg: id, emoji: '🔥' }); w.act('rate', 1, { seat: w.seat('Bo'), msg: id, dir: 1 });
      assert.equal(w.m().pollCounts[id].total, 1); assert.equal(w.m().reactions[id].length, 1); assert.equal(w.q.scoreAt(w.m(), id, 2), 1);
      w.say('Cam', 'later', 200);
      assert.equal(w.msg('Q'), undefined);
      assert.equal(w.m().pollCounts[id], undefined); assert.equal(w.m().reactions[id], undefined); assert.equal(w.m().ratings[id], undefined);
      assert.equal(w.q.scoreAt(w.m(), id, 300), 0);
    });
  });

  describe('table scoping with a maximised room', () => {
    // Ada and Bo sit in the maximised room Side; Cam and Dee stay at the main table.
    const split = (before = () => {}) => { const w = world(); before(w); w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 2); w.act('maximise', 3, { room: w.room('Side') }); return w; };
    test('next-speaker fading only counts speakers at the same table', () => {
      const w = split((x) => x.settings({ expiry: 'next-speaker' }, 0));
      w.say('Cam', 'main one', 4); w.say('Ada', 'room one', 5);
      assert.equal(w.lives('main one').dieAt, Infinity);
      w.say('Dee', 'main two', 6);
      close(w.lives('main one').dieAt, 6 + FADE); assert.equal(w.lives('main one').cause, 'next');
      assert.equal(w.lives('room one').dieAt, Infinity);
      w.say('Bo', 'room two', 7);
      close(w.lives('room one').dieAt, 7 + FADE);
    });
    test('replace stacking only counts the same speaker at the same table', () => {
      const w = split((x) => { x.settings({ stacking: 'replace' }, 0); x.say('Ada', 'before', 1); });
      w.say('Ada', 'after', 4);
      assert.equal(w.lives('before').cause, 'timer'); close(w.lives('before').dieAt, 5.5);
    });
    test('a reply to a bubble at another table is refused, either way round', () => {
      const w = split(); w.say('Cam', 'main bubble', 4); w.say('Ada', 'room bubble', 4.5);
      assert.equal(w.sayFail('Ada', 'hi', 5, { target: w.toMsg('main bubble') }), 'that bubble is at another table');
      assert.equal(w.sayFail('Dee', 'hi', 5, { target: w.toMsg('room bubble') }), 'that bubble is at another table');
    });
    test('a shot at a bubble at another table is refused', () => {
      const w = split(); w.say('Cam', 'main bubble', 4);
      assert.equal(w.fail(w.launch('Ada', 'fire', w.toMsg('main bubble')), 5), 'that bubble is at another table');
    });
  });

  describe('anonymous messages and replace stacking', () => {
    test('an anonymous older message is never replaced', () => {
      const w = world(); w.settings({ stacking: 'replace' }, 0); w.act('anon', 0, { seat: w.seat('Ada'), on: true });
      w.say('Ada', 'a1', 1); w.say('Ada', 'a2', 2);
      assert.equal(w.lives('a1').cause, 'timer'); close(w.lives('a1').dieAt, 5.5);
    });
    test('a message is not replaced by a later anonymous one from the same person', () => {
      const w = world(); w.settings({ stacking: 'replace' }, 0);
      w.say('Ada', 'b1', 1); w.act('anon', 1.5, { seat: w.seat('Ada'), on: true }); w.say('Ada', 'b2', 2);
      assert.equal(w.lives('b1').cause, 'timer'); close(w.lives('b1').dieAt, 5.5);
    });
    test('without anonymity the same sequence is replaced', () => {
      const w = world(); w.settings({ stacking: 'replace' }, 0); w.say('Ada', 'c1', 1); w.say('Ada', 'c2', 2);
      assert.equal(w.lives('c1').cause, 'replace');
    });
  });

  describe('state the renderer reads', () => {
    test('caption sets with its time and clears with null', () => {
      const w = world(); w.act('caption', 2, { text: 'stacking · orbit' });
      assert.deepEqual({ ...w.m().caption }, { text: 'stacking · orbit', at: 2 });
      w.act('caption', 3, { text: null }); assert.equal(w.m().caption, null);
    });
    test('history entries remember whether they were anonymous', () => {
      const w = world(); w.act('record', 0, { on: true }); w.say('Ada', 'named', 1); w.act('anon', 1.5, { seat: null, on: true }); w.say('Ada', 'masked', 2);
      assert.deepEqual(w.m().history.map((h) => [h.text, h.anon]), [['named', false], ['masked', true]]);
    });
    test('a shot remembers if the slinger was anonymous', () => {
      const w = world(); w.ok(w.launch('Ada', 'fire', null), 1); w.act('anon', 1.5, { seat: w.seat('Ada'), on: true }); w.ok(w.launch('Ada', 'fire', null), 2);
      assert.deepEqual(w.m().shots.map((x) => x.anon), [false, true]);
    });
    test('each table shows only its own shots, emotes and reactions', () => {
      const w = world();
      w.breakout(null, ['Ada', 'Bo'], ROOM('Side'), 1); w.act('maximise', 2, { room: w.room('Side') }); w.say('Ada', 'x', 2.5);
      const id = w.id('x');
      w.ok(w.launch('Ada', 'fire', w.toSeat('Bo')), 3); w.ok(w.launch('Cam', 'fire', w.toSeat('Dee')), 3.1);
      w.act('emote', 3.2, { seat: w.seat('Bo'), kind: 'blush' }); w.act('emote', 3.3, { seat: w.seat('Dee'), kind: 'blush' });
      w.act('react', 3.4, { seat: w.seat('Bo'), msg: id, emoji: '🔥' }); w.act('react', 3.5, { seat: w.seat('Dee'), msg: id, emoji: '👍' });
      const side = w.q.levelView(w.m(), w.room('Side')), main = w.q.levelView(w.m(), null);
      assert.deepEqual(side.shots.map((x) => x.seat), [w.seat('Ada')]); assert.deepEqual(main.shots.map((x) => x.seat), [w.seat('Cam')]);
      assert.deepEqual(side.emotes.map((e) => [e.seat, e.kind]), [[w.seat('Bo'), 'fire'], [w.seat('Bo'), 'blush']]);
      assert.deepEqual(main.emotes.map((e) => [e.seat, e.kind]), [[w.seat('Dee'), 'fire'], [w.seat('Dee'), 'blush']]);
      assert.deepEqual(side.reactions[id].map((r) => r.emoji), ['🔥']); // Dee's reaction comes from another table
      assert.equal(main.reactions[id], undefined); // the bubble itself is at the Side table
    });
    test('an emote stays queued until about a second after it is over, then drops at the next one', () => {
      const keep = world(); keep.act('emote', 1, { seat: keep.seat('Ada'), kind: 'fire' }); keep.act('emote', 5.49, { seat: keep.seat('Bo'), kind: 'fire' });
      assert.equal(keep.m().emotes.length, 2);
      const drop = world(); drop.act('emote', 1, { seat: drop.seat('Ada'), kind: 'fire' }); drop.act('emote', 5.51, { seat: drop.seat('Bo'), kind: 'fire' });
      assert.deepEqual(drop.m().emotes.map((e) => e.seat), [drop.seat('Bo')]);
    });
    test('a shot stays queued for 8 s after it lands, then drops at the next shot', () => {
      const keep = world(); keep.ok(keep.launch('Ada', 'fire', null), 1); keep.ok(keep.launch('Bo', 'fire', null), 9.4);
      assert.equal(keep.m().shots.length, 2);
      const drop = world(); drop.ok(drop.launch('Ada', 'fire', null), 1); drop.ok(drop.launch('Bo', 'fire', null), 9.6);
      assert.deepEqual(drop.m().shots.map((x) => x.seat), [drop.seat('Bo')]);
    });
  });
});
