import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';
import * as participants from './participants.mjs';
import * as rooms from './rooms.mjs';
import * as settings from './settings.mjs';

// Messages persist: nothing here ever prunes them. `byId` is an idmap so lookups and inserts stay cheap.
export const initial = { byId: idmap.empty(), order: [] };

export const get = (state, id) => idmap.get(state.messages.byId, id) ?? null;
// The message, or a rejection naming the missing ID. For pieces whose events point at a message.
export function need(state, id) {
  const m = get(state, id);
  if (!m) throw new Reject(`there is no message ${id}`);
  return m;
}
export const list = (state) => state.messages.order.map((id) => get(state, id));
export const inRoom = (state, roomId) => list(state).filter((m) => m.room === roomId);

// The table a room's talk happens at: a maximised room is its own table, a breakout shows wherever its parent does.
function tableOfRoom(state, roomId) {
  const r = rooms.get(state, roomId);
  return r === null ? null : r.open ? r.id : tableOfRoom(state, r.parent);
}

export const handlers = {
  'message.sent': (slice, { data, author, room, at }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    if (room !== null && !rooms.get(state, room)) throw new Reject(`there is no room ${room}`);
    if (idmap.get(slice.byId, data.id)) throw new Reject(`message ${data.id} already exists`);
    const { target, body } = data;
    if ((body.kind === 'poll') !== (body.poll !== null)) throw new Reject('a poll message needs a poll, and only a poll message has one');
    if ((body.kind === 'link') !== (body.link !== null)) throw new Reject('a link message needs a link, and only a link message has one');
    if (target !== null && target.kind === 'participant') {
      const them = participants.get(state, target.id);
      if (!them) throw new Reject(`${target.id} is not in the chat`);
      if (target.id === author) throw new Reject('a participant cannot direct a message at itself');
      if (rooms.tableOf(state, target.id) !== rooms.tableOf(state, author)) throw new Reject(`${them.name} is at another table right now`);
    } else if (target !== null) {
      const replied = get(state, target.id);
      if (!replied) throw new Reject(`there is no message ${target.id}`);
      if (tableOfRoom(state, replied.room) !== rooms.tableOf(state, author)) throw new Reject('that bubble is at another table');
    }
    const anon = settings.effective(state, { key: 'anonymous.room', room }) === true || settings.effective(state, { key: 'anonymous.self', viewer: author }) === true;
    const message = { id: data.id, seq: state.log.seq + 1, at, author, room, body: data.body, target, anon };
    return { byId: idmap.put(slice.byId, data.id, message), order: [...slice.order, data.id] };
  },
};
