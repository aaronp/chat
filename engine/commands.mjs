// Named commands: each builds a valid event from the current state, or says why it can't. The reason always comes from
// a dry run of `apply`, so a command and a rejected event can never disagree.
import { apply, isRejected } from './chat.mjs';
import { parseBody } from './body.mjs';
import { inferEffect } from './delivery.mjs';
import * as rooms from './rooms.mjs';
import * as messages from './messages.mjs';

// Unique across devices; randomUUID needs a secure context, getRandomValues doesn't.
export function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function build(state, kind, author, room, data, ctx) {
  const event = { v: 1, id: ctx.newId(), chat: ctx.chat, room, author, at: ctx.now(), kind, data };
  const next = apply(state, event);
  if (isRejected(next, event.id)) return { error: next.log.rejected.at(-1).reason };
  return { event };
}

const roomOfMessage = (state, id) => messages.get(state, id)?.room ?? null;
const idOf = (input, ctx) => input.id ?? ctx.newId();

// Lifecycle, chat creation, participants, topics and settings use room null; a command about a message uses that message's room.
const mainTable = (kind, data) => (state, input, ctx) => build(state, kind, input.author, null, data(input, ctx), ctx);
const aboutMessage = (kind, data) => (state, input, ctx) => build(state, kind, input.author, roomOfMessage(state, input.message), data(input, ctx), ctx);

export const createdChat = mainTable('chat.created', (i) => ({ title: i.title }));
export const join = mainTable('participant.joined', (i) => ({ id: i.author, name: i.name }));
export const leaveChat = mainTable('participant.left', (i) => ({ id: i.author }));
export const startBreakout = mainTable('room.started', (i, ctx) => ({ id: idOf(i, ctx), parent: i.parent ?? null, name: i.name, private: i.private ?? false, members: i.members }));
export const changeMembers = mainTable('room.membersChanged', (i) => ({ room: i.room, members: i.members }));
export const endRoom = mainTable('room.ended', (i) => ({ room: i.room }));
export const maximise = mainTable('room.maximised', (i) => ({ room: i.room }));
export const closeRoom = mainTable('room.closed', (i) => ({ room: i.room }));
export const updateRoom = mainTable('room.updated', (i) => ({ room: i.room, name: i.name ?? null, private: i.private ?? null }));
export const addTopic = mainTable('topic.added', (i, ctx) => ({ id: idOf(i, ctx), title: i.title }));
export const setTopic = mainTable('topic.set', (i) => ({ topic: i.topic ?? null }));
export const setSetting = mainTable('setting.set', (i) => ({ key: i.key, scope: i.scope, value: i.value }));

export const vote = aboutMessage('poll.voted', (i) => ({ message: i.message, option: i.option }));
export const closePoll = aboutMessage('poll.closed', (i) => ({ message: i.message }));
export const react = aboutMessage('reaction.added', (i) => ({ message: i.message, emoji: i.emoji }));
export const rate = aboutMessage('rating.set', (i) => ({ message: i.message, dir: i.dir }));
export const pin = aboutMessage('pin.added', (i) => ({ message: i.message }));
export const unpin = aboutMessage('pin.removed', (i) => ({ message: i.message }));
export const addOutcome = aboutMessage('outcome.added', (i, ctx) => ({ id: idOf(i, ctx), topic: i.topic, message: i.message }));

export function setMetadata(state, input, ctx) {
  const m = /^message:(.*)$/s.exec(input.target);
  const room = m ? roomOfMessage(state, m[1]) : null;
  return build(state, 'metadata.set', input.author, room, { target: input.target, key: input.key, value: input.value ?? null }, ctx);
}

export function say(state, input, ctx) {
  const { author, text, effect, volume, look } = input;
  let body;
  try { body = parseBody(text); } catch (err) { return { error: err.message }; }
  if (body.kind !== 'text' && effect !== undefined && effect !== 'auto' && effect !== 'plain') {
    return { error: `the ${effect} effect works on text messages; this one is a ${body.kind} — switch the effect to Auto` };
  }
  if (look != null && (body.kind === 'poll' || body.kind === 'emoji')) {
    return { error: `fonts, colours and bold/italic/strike apply to written messages; this one is ${body.kind === 'poll' ? 'a poll' : 'emoji only'} — reset the text look first` };
  }
  const meta = { ...input.meta };
  if (effect !== undefined || volume !== undefined || look !== undefined) {
    meta.delivery = { effect: effect === undefined || effect === 'auto' ? inferEffect(body) : effect, volume: volume ?? 0.5, look: look ?? null };
  }
  const data = { id: idOf(input, ctx), body, target: input.target ?? null, meta: Object.keys(meta).length ? meta : null };
  return build(state, 'message.sent', author, rooms.roomFor(state, author), data, ctx);
}
