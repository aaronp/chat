import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, commands, initialState } from '../../engine/index.mjs';
import { renderEvent, header, oneLine } from '../render.mjs';

// A tiny world: run a command, fold its event in, and hand back (event, before, after).
function world() {
  let state = initialState(); let n = 0;
  const ctx = { chat: 'c1', newId: () => `i${++n}`, now: () => 1000 + n };
  const run = (cmd, input) => {
    const r = commands[cmd](state, input, ctx);
    assert.ok(r.event, r.error);
    const before = state; state = apply(state, r.event);
    return [r.event, before, state];
  };
  return { run, state: () => state };
}
const w = world();
w.run('createdChat', { author: 'a', title: 'Lunch' });
const join = (id, name) => w.run('join', { author: id, name });
const [jAna, bAna, aAna] = join('a', 'Ana');
join('b', 'Ben');
const [jCy, bCy, aCy] = join('c', 'Cy');
const [mHi, bHi, aHi] = w.run('say', { author: 'a', text: 'hi' });
const [mYo, bYo, aYo] = w.run('say', { author: 'b', text: 'yo', target: { kind: 'participant', id: 'a' } });
const [mRe, bRe, aRe] = w.run('say', { author: 'c', text: 'sure', target: { kind: 'message', id: mHi.data.id } });
const [tAdd] = w.run('addTopic', { author: 'a', id: 't1', title: 'Lunch' });
const [tSet, bSet, aSet] = w.run('setTopic', { author: 'a', topic: 't1' });
const [tClr, bClr, aClr] = w.run('setTopic', { author: 'a', topic: null });
const [pin, bPin, aPin] = w.run('pin', { author: 'b', message: mHi.data.id });

test('messages, replies and joins', () => {
  assert.equal(renderEvent(mHi, bHi, aHi, { self: 'b' }), 'Ana: hi');
  assert.equal(renderEvent(mYo, bYo, aYo, { self: 'c' }), 'Ben → Ana: yo');
  assert.equal(renderEvent(mRe, bRe, aRe, { self: 'a' }), 'Cy → Ana (you): sure');
  assert.equal(renderEvent(jCy, bCy, aCy, { self: 'a' }), '* Cy joined');
});

test('a leave, then a rejoin; the header counts only those here', () => {
  const [lCy, bL, aL] = w.run('leaveChat', { author: 'c' });
  assert.equal(renderEvent(lCy, bL, aL, {}), '* Cy left');
  assert.equal(header(aL, {}).includes('Cy'), false);
  const [rCy, bR, aR] = w.run('join', { author: 'c', name: 'Cy' });
  assert.equal(renderEvent(rCy, bR, aR, {}), '* Cy rejoined');
});

test('own messages carry (you)', () => {
  assert.equal(renderEvent(mHi, bHi, aHi, { self: 'a' }), 'Ana (you): hi');
});

test('topics', () => {
  assert.equal(renderEvent(tSet, bSet, aSet, {}), '* topic: Lunch');
  assert.equal(renderEvent(tClr, bClr, aClr, {}), '* topic cleared');
  assert.equal(renderEvent(tAdd, bSet, bSet, {}), null);
});

test('other table events are short notices; unknown kinds print nothing', () => {
  assert.equal(renderEvent(pin, bPin, aPin, {}), '* Ben pinned a message');
  assert.equal(renderEvent({ ...pin, kind: 'something.new' }, bPin, aPin, {}), null);
});

test('text from others is one line and control-free', () => {
  const ev = { ...mHi, data: { ...mHi.data, body: { ...mHi.data.body, text: 'a\nb\u001b[2J' } } };
  assert.equal(renderEvent(ev, bHi, aHi, {}), 'Ana: a ⏎ b\\x1b[2J');
  assert.equal(oneLine('a\nb\u001b[2J'), 'a ⏎ b\\x1b[2J');
  assert.equal(oneLine('a\r\nb\tc\u0085d\u007f'), 'a ⏎ b\\x09c\\x85d\\x7f');
});

test('colour only when asked', () => {
  assert.doesNotMatch(renderEvent(mHi, bHi, aHi, { self: 'b' }), /\u001b/);
  assert.match(renderEvent(mHi, bHi, aHi, { self: 'b', color: true }), /\u001b\[/);
  assert.match(renderEvent(jCy, bCy, aCy, { self: 'a', color: true }), /\u001b\[/);
});

test('header', () => {
  assert.equal(header(w.state(), { self: 'c' }), '— Lunch · 3 here: Ana, Ben, Cy (you)');
  assert.equal(header(aAna, { self: 'a' }), '— Lunch · 1 here: Ana (you)');
});

test('anonymous authors stay anonymous, to everyone including themselves', () => {
  const x = world();
  x.run('createdChat', { author: 'a', title: 'T' });
  x.run('join', { author: 'a', name: 'Ana' }); x.run('join', { author: 'b', name: 'Ben' });
  x.run('setSetting', { author: 'a', key: 'anonymous.room', scope: { room: null }, value: true });
  const [m, bm, am] = x.run('say', { author: 'a', text: 'psst' });
  assert.equal(renderEvent(m, bm, am, { self: 'b' }), 'Anonymous: psst');
  assert.equal(renderEvent(m, bm, am, { self: 'a' }), 'Anonymous: psst');
  const [r, br, ar] = x.run('say', { author: 'b', text: 'who?', target: { kind: 'message', id: m.data.id } });
  assert.equal(renderEvent(r, br, ar, { self: 'a' }), 'Anonymous → Anonymous: who?');
  assert.doesNotMatch(renderEvent(m, bm, am, { self: 'a' }), /Ana/);
});

test('oneLine escapes line separators and bidi controls', () => {
  assert.equal(oneLine('a b c‮d⁦e⁩'), 'a\\u{2028}b\\u{2029}c\\u{202e}d\\u{2066}e\\u{2069}');
});

test('escape codes in names do not reach the terminal', () => {
  const x = world();
  x.run('createdChat', { author: 'a', title: 'T' });
  const [j, bj, aj] = x.run('join', { author: 'a', name: 'A\u001b[2Jb' });
  assert.equal(renderEvent(j, bj, aj, {}), '* A\\x1b[2Jb joined');
  assert.equal(header(aj, { self: 'a' }), '— T · 1 here: A\\x1b[2Jb (you)');
});

test('events the engine rejected or skipped print nothing', () => {
  // Someone reuses Ana's message ID to put words in her mouth: rejected, so nothing.
  const fake = { ...mYo, id: 'fake1', data: { ...mYo.data, id: mHi.data.id, body: { ...mYo.data.body, text: 'I owe Ben £100' } } };
  const after = apply(w.state(), fake);
  assert.notEqual(after.log.rejected, w.state().log.rejected);
  assert.equal(renderEvent(fake, w.state(), after, { self: 'c' }), null);
  // Malformed data: rejected, nothing, and no throw.
  const bad = { ...mHi, id: 'bad1', data: {} };
  assert.equal(renderEvent(bad, w.state(), apply(w.state(), bad), {}), null);
  // The same event again is skipped by the engine (same state), so it prints once.
  assert.equal(renderEvent(mHi, aHi, apply(aHi, mHi), {}), null);
});

test('a message in a breakout the viewer is not in prints nothing', () => {
  const x = world();
  x.run('createdChat', { author: 'a', title: 'T' });
  x.run('join', { author: 'a', name: 'Ana' }); x.run('join', { author: 'b', name: 'Ben' }); x.run('join', { author: 'c', name: 'Cy' });
  const [started] = x.run('startBreakout', { author: 'a', members: ['a', 'b'], name: 'R' });
  x.run('maximise', { author: 'a', room: started.data.id });
  const [m, bm, am] = x.run('say', { author: 'a', text: 'secret' });
  assert.equal(renderEvent(m, bm, am, { self: 'c' }), null);
  assert.equal(renderEvent(m, bm, am, { self: 'b' }), 'Ana: secret');
});
