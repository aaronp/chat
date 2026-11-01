import { Reject } from './events.mjs';
import * as participants from './participants.mjs';

// Rooms nest: a room is "open" (maximised) when its members sit at a table of their own, and a running room with no
// open sibling is the breakout at its parent's table. A room's `log` records every change with the seq it happened at.
export const initial = { byId: {}, order: [] };

export const get = (state, id) => (Object.hasOwn(state.rooms.byId, id) ? state.rooms.byId[id] : null);
const all = (state) => state.rooms.order.map((id) => state.rooms.byId[id]);
const running = (r) => r.endedSeq === null;

// `table` is null (main) or a maximised room's ID.
export function tableOf(state, participantId) {
  let table = null;
  for (;;) {
    const inner = all(state).find((r) => r.open && r.parent === table && r.members.includes(participantId));
    if (!inner) return table;
    table = inner.id;
  }
}

export const activeBreakout = (state, table) => all(state).find((r) => running(r) && r.parent === table)?.id ?? null;

export function roomFor(state, participantId) {
  const table = tableOf(state, participantId);
  const active = get(state, activeBreakout(state, table));
  return active && active.members.includes(participantId) ? active.id : table;
}

export function pathTo(state, id) {
  const out = [];
  for (let r = get(state, id); r; r = get(state, r.parent)) out.unshift(r.id);
  return out;
}

export function tree(state) {
  const below = (parent) => all(state).filter((r) => r.parent === parent).map((room) => ({ room, children: below(room.id) }));
  return below(null);
}

const lastLogAt = (state, id, seq, kinds) => get(state, id)?.log.findLast((e) => e.seq <= seq && (!kinds || kinds.includes(e.kind))) ?? null;
export const membersAt = (state, id, seq) => lastLogAt(state, id, seq)?.members ?? [];
export const isMaximisedAt = (state, id, seq) => lastLogAt(state, id, seq, ['open', 'close'])?.kind === 'open';

// ---- handlers ----

// IDs of `id` and every room inside it.
function within(state, id) {
  const ids = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of all(state)) if (r.parent !== null && ids.has(r.parent) && !ids.has(r.id)) { ids.add(r.id); grew = true; }
  }
  return ids;
}

function checkTable(state, table) {
  if (table === null) return;
  const parent = get(state, table);
  if (!parent) throw new Reject(`there is no room ${table}`);
  if (!parent.open) throw new Reject(`room "${table}" is not open, so it cannot hold a breakout`);
}

function checkNotMaximised(state, table) {
  const open = all(state).find((r) => r.open && r.parent === table);
  if (open) throw new Reject(`${open.name} is maximised from this table — leave it before starting, changing or ending a breakout here`);
}

function checkMembers(state, table, ids) {
  for (const id of ids) {
    const p = participants.get(state, id);
    if (!p) throw new Reject(`${id} is not in the chat`);
    if (tableOf(state, id) !== table) throw new Reject(`${p.name} is at another table, so cannot join this breakout`);
  }
  if (new Set(ids).size !== ids.length) throw new Reject('a breakout lists a participant twice');
}

function runningRoom(state, id) {
  const r = get(state, id);
  if (!r) throw new Reject(`there is no room ${id}`);
  if (!running(r)) throw new Reject(`${r.name} has ended`);
  return r;
}

const entry = (kind, event, state, members) => ({ kind, seq: state.log.seq + 1, at: event.at, members: [...members] });
const withLog = (r, kind, event, state, changes) => {
  const next = { ...r, ...changes };
  return { ...next, log: [...r.log, entry(kind, event, state, next.members)] };
};
const put = (slice, changed) => ({
  byId: Object.fromEntries([...Object.entries(slice.byId), ...changed.map((r) => [r.id, r])]),
  order: slice.order,
});

export const handlers = {
  'room.started': (slice, event, state) => {
    const { id, parent, name, private: priv, members } = event.data;
    if (get(state, id)) throw new Reject(`room ${id} already exists`);
    checkTable(state, parent);
    checkNotMaximised(state, parent);
    if (activeBreakout(state, parent) !== null) throw new Reject('there is already a breakout at this table');
    checkMembers(state, parent, members);
    const trimmed = name.trim();
    if (!trimmed) throw new Reject('a room needs a name');
    const seq = state.log.seq + 1;
    const room = { id, parent, name: trimmed, private: priv, members: [...members], open: false, startedSeq: seq, endedSeq: null, startedAt: event.at, endedAt: null, log: [] };
    return { ...put(slice, [withLog(room, 'start', event, state, {})]), order: [...slice.order, id] };
  },
  'room.membersChanged': (slice, event, state) => {
    const r = runningRoom(state, event.data.room);
    checkTable(state, r.parent);
    checkNotMaximised(state, r.parent);
    checkMembers(state, r.parent, event.data.members);
    return put(slice, [withLog(r, 'members', event, state, { members: [...event.data.members] })]);
  },
  // Ending a room ends every running room inside it.
  'room.ended': (slice, event, state) => {
    const r = runningRoom(state, event.data.room);
    checkTable(state, r.parent);
    checkNotMaximised(state, r.parent);
    const doomed = [...within(state, r.id)].map((id) => get(state, id)).filter(running);
    return put(slice, doomed.map((x) => withLog(x, 'end', event, state, { endedSeq: state.log.seq + 1, endedAt: event.at })));
  },
  'room.maximised': (slice, event, state) => {
    const r = get(state, event.data.room);
    if (!r) throw new Reject(`there is no room ${event.data.room}`);
    if (r.open) throw new Reject(`${r.name} is already maximised`);
    if (r.parent !== null && !get(state, r.parent)?.open) throw new Reject(`${r.name} sits inside a room that is not open`);
    if (activeBreakout(state, r.parent) !== r.id) throw new Reject(`${r.name} is not the running breakout at its table`);
    if (r.members.length < 2) throw new Reject('a room needs at least two people to maximise');
    return put(slice, [withLog(r, 'open', event, state, { open: true })]);
  },
  // Closing a room closes the rooms maximised inside it; they carry on as breakouts at the table they opened from.
  'room.closed': (slice, event, state) => {
    const r = get(state, event.data.room);
    if (!r) throw new Reject(`there is no room ${event.data.room}`);
    if (!r.open) throw new Reject(`${r.name} is not maximised`);
    const closing = [...within(state, r.id)].map((id) => get(state, id)).filter((x) => x.open);
    return put(slice, closing.map((x) => withLog(x, 'close', event, state, { open: false })));
  },
  'room.updated': (slice, event, state) => {
    const r = get(state, event.data.room);
    if (!r) throw new Reject(`there is no room ${event.data.room}`);
    const { name, private: priv } = event.data;
    const next = name === null ? r.name : name.trim();
    if (!next) throw new Reject('a room needs a name');
    return put(slice, [{ ...r, name: next, private: priv === null ? r.private : priv }]);
  },
};
