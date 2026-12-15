// One chat for the page: actions go in, events go over the transport, and events fold into the stage model.
import { apply, commands, createChat, initialState, isRejected, newId as randomId, participants } from '../engine/index.mjs';
import { createMemoryHub } from '../transport/memory.mjs';
import { translate } from './actions.mjs';
import { createStageModel, moveSeatOn, roundMs, stageReduce } from './stage-model.mjs';

export function createSession({ seed, epochMs: rawEpochMs, seats = [], newId = randomId, transport = createMemoryHub().connect(), chatId = 'table' }) {
  const epochMs = Math.round(rawEpochMs); // event times are whole milliseconds, so the epoch must be too
  const chat = createChat({ chat: chatId, transport, newId, now: Date.now });
  let stage = createStageModel({ seed, epochMs });
  let clock = 0; // stage time of the last action, which new actions may not precede
  // A transport replays its history inside createChat, before anyone can subscribe, so fold what is already there.
  let before = initialState();
  for (const event of chat.events()) { const after = apply(before, event); stage = stageReduce(stage, event, before, after); before = after; }
  let self = null; // this session's own participant, once it has joined
  const listeners = new Set();
  const pendingJoins = new Map(); // event ID -> resolve, for joins waiting to fold
  // A throwing listener must not reach the transport, which would report it as connection loss.
  const tell = (name, ...args) => {
    for (const l of [...listeners]) {
      try { l[name]?.(...args); } catch (err) {
        if (name === 'error') console.error(err);
        else tell('error', err.message);
      }
    }
  };
  chat.subscribe((event, before, after) => {
    stage = stageReduce(stage, event, before, after);
    const refused = isRejected(after, event.id) ? after.log.rejected.at(-1).reason : null;
    const join = pendingJoins.get(event.id);
    if (join) { pendingJoins.delete(event.id); join(refused === null ? event : { error: refused }); }
    else if (refused !== null && self !== null && event.author === self) tell('error', refused);
    tell('changed');
  });
  chat.lost.then((reason) => tell('lost', reason));
  const send = (event) => Promise.resolve(chat.send(event));

  // Works the batch out on copies, so later actions see earlier ones and a refusal anywhere leaves nothing behind.
  // Nothing is sent until all of it has succeeded.
  function dispatch(action, atSeconds) {
    const list = Array.isArray(action) ? action : [action];
    let spec = { state: chat.state(), stage, ctx: chat.ctx, clock, self };
    const steps = [];
    // Someone who left (Exit chat, perhaps on another device) and acts again is back: their rejoin goes first.
    const me = self === null ? null : participants.get(spec.state, self);
    if (me && me.left) {
      const r = commands.join(spec.state, { author: self, name: me.name }, chat.ctx);
      if (r.error !== undefined) return { error: r.error };
      const after = apply(spec.state, r.event);
      spec = { ...spec, state: after, stage: stageReduce(spec.stage, r.event, spec.state, after) };
      steps.push(() => { send(r.event).catch((err) => tell('error', err.message)); });
    }
    for (const a of list) {
      const r = translate({ ...a, at: atSeconds }, spec);
      if (r.error !== undefined) return { error: r.error };
      for (const event of r.events) {
        const after = apply(spec.state, event);
        if (isRejected(after, event.id)) return { error: after.log.rejected.at(-1).reason };
        spec = { ...spec, state: after, stage: stageReduce(spec.stage, event, spec.state, after) };
        steps.push(() => { send(event).catch((err) => tell('error', err.message)); });
      }
      if (r.drag) {
        const { seat, value, at } = r.drag;
        spec = { ...spec, stage: moveSeatOn(spec.stage, seat, value, at) };
        steps.push(() => { stage = moveSeatOn(stage, seat, value, at); });
      }
      spec = { ...spec, clock: roundMs(atSeconds) };
    }
    for (const step of steps) step();
    clock = spec.clock;
    return {};
  }

  for (const name of seats) {
    const r = dispatch({ type: 'addSeat', name }, 0);
    if (r.error !== undefined) throw new Error(r.error);
  }

  function setSelf(id) { self = id; }

  // Sends an event and resolves once it has folded in (the event) or been refused or failed ({ error }).
  function sentAndFolded(event) {
    return new Promise((resolve) => {
      pendingJoins.set(event.id, resolve);
      send(event).catch((err) => { pendingJoins.delete(event.id); resolve({ error: err.message }); });
    });
  }

  // Resolves once the join has folded in, which on a slow transport is long after the send. The id is the key address.
  async function join(name, id) {
    id = id.toLowerCase();
    const r = commands.join(chat.state(), { author: id, name }, chat.ctx);
    if (r.error !== undefined) return { error: r.error };
    const outcome = await sentAndFolded(r.event);
    if (outcome.error !== undefined) return outcome;
    setSelf(id);
    return { id };
  }

  // chat.created, then (once it has folded, so a refusal stops us) the starter's own join; both authored by id.
  async function startChat(title, id, name) {
    id = id.toLowerCase();
    const r = commands.createdChat(chat.state(), { author: id, title }, chat.ctx);
    if (r.error !== undefined) return { error: r.error };
    const created = await sentAndFolded(r.event);
    if (created.error !== undefined) return created;
    return join(name, id);
  }

  // Exit chat: says this person left (their seat stays; joining again brings them back). Resolves once it has folded.
  async function leaveChat() {
    if (self === null) return { error: 'not in the chat' };
    const r = commands.leaveChat(chat.state(), { author: self }, chat.ctx);
    if (r.error !== undefined) return { error: r.error };
    return sentAndFolded(r.event);
  }

  function listen(fns) { listeners.add(fns); return () => listeners.delete(fns); }

  return { self: () => self, setSelf, join, startChat, leaveChat, listen, ready: chat.ready, dispatch, model: () => stage, chat, participantIds: () => participants.list(chat.state()).map((p) => p.id) };
}
