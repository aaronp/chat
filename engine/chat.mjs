import { check } from './schema.mjs';
import * as idmap from './idmap.mjs';
import { Reject, MAX_EVENT_BYTES, checkEnvelope, dataSchemas } from './events.mjs';
import * as chatInfo from './chatinfo.mjs';
import * as participants from './participants.mjs';
import * as rooms from './rooms.mjs';
import * as topics from './topics.mjs';
import * as settings from './settings.mjs';
import * as messages from './messages.mjs';
import * as metadata from './metadata.mjs';
import * as polls from './polls.mjs';
import * as reactions from './reactions.mjs';
import * as ratings from './ratings.mjs';
import * as pins from './pins.mjs';
import * as outcomes from './outcomes.mjs';

// The one list of pieces. Each task adds its piece here.
const pieces = { chat: chatInfo, participants, rooms, topics, settings, messages, metadata, polls, reactions, ratings, pins, outcomes };

export function initialState() {
  const state = { log: { seq: 0, seen: idmap.empty(), rejected: [], unknown: [] } };
  for (const [name, piece] of Object.entries(pieces)) state[name] = piece.initial;
  return state;
}

export const isRejected = (state, eventId) => state.log.rejected.some((r) => r.id === eventId);

const field = (e, k) => (e !== null && typeof e === 'object' && typeof e[k] === 'string' ? e[k] : null);

// Applies one event, returning the new state. A bad event is recorded as rejected; other exceptions are bugs and propagate.
export function applyWith(pieces, state, event) {
  const seq = state.log.seq + 1;
  const log = { ...state.log, seq };
  const rejectWith = (reason) => ({ ...state, log: { ...log, rejected: [...log.rejected, { id: field(event, 'id'), kind: field(event, 'kind'), seq, reason }] } });
  try {
    checkEnvelope(event);
  } catch (err) {
    if (err instanceof Reject) return rejectWith(err.message);
    throw err;
  }
  if (idmap.get(state.log.seen, event.id)) return state;
  log.seen = idmap.put(log.seen, event.id, true);
  try {
    if (new TextEncoder().encode(JSON.stringify(event)).length > MAX_EVENT_BYTES) throw new Reject(`event is over ${MAX_EVENT_BYTES} bytes`);
    const schema = Object.hasOwn(dataSchemas, event.kind) ? dataSchemas[event.kind] : null;
    if (!schema) return { ...state, log: { ...log, unknown: [...log.unknown, event] } };
    try { check(schema, event.data, 'event.data'); } catch (err) { throw new Reject(err.message); }
    const next = { ...state, log };
    for (const [name, piece] of Object.entries(pieces)) {
      const h = Object.hasOwn(piece.handlers, event.kind) ? piece.handlers[event.kind] : null;
      if (h) next[name] = h(state[name], event, state);
    }
    return next;
  } catch (err) {
    if (err instanceof Reject) return rejectWith(err.message); // `log` already holds the updated `seen`
    throw err;
  }
}

export const apply = (state, event) => applyWith(pieces, state, event);

export const replay = (events) => events.reduce(apply, initialState());
