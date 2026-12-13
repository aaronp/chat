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
