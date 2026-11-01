import { Reject } from './events.mjs';
import { Type, check } from './schema.mjs';
import * as participants from './participants.mjs';
import * as rooms from './rooms.mjs';

// Known settings. `scopes` says where a value may be set: 'room' for the room tree, 'participant' for a personal value.
// A key with 'participant' scope is overridable. Unlisted keys (a view's own, such as webgl.*) take both scopes, accept
// any value and default to undefined, because they can't change what other people's chat contains.
const known = {
  'anonymous.room': { default: false, scopes: ['room'], type: Type.Boolean({}) },
  'anonymous.self': { default: false, scopes: ['participant'], type: Type.Boolean({}) },
  'messages.duration': { default: 1, scopes: ['room', 'participant'], type: Type.Number({ min: 0.25, max: 4 }) },
  'messages.expiry': { default: 'timer', scopes: ['room', 'participant'], type: Type.Enum(['timer', 'next-speaker', 'both']) },
  'messages.stacking': { default: 'push', scopes: ['room', 'participant'], type: Type.Enum(['push', 'orbit', 'replace']) },
  'messages.replyKeepsAlive': { default: true, scopes: ['room', 'participant'], type: Type.Boolean({}) },
};
const unlisted = { default: undefined, scopes: ['room', 'participant'], type: null };
const definition = (key) => (Object.hasOwn(known, key) ? known[key] : unlisted);

// Values live under (scope, key) -> [{ seq, value }]. The composite key is a JSON array, so no peer-supplied ID can clash with a built-in property name.
export const initial = { values: {} };
const slot = (kind, id, key) => JSON.stringify([kind, id, key]);
const history = (state, kind, id, key) => state.settings.values[slot(kind, id, key)] ?? [];
const valueAt = (state, kind, id, key, seq) => history(state, kind, id, key).findLast((e) => e.seq <= seq);

export const handlers = {
  'setting.set': (slice, { data, author }, state) => {
    const { key, scope, value } = data;
    const def = definition(key);
    const hasRoom = scope.room !== undefined;
    if (hasRoom === (scope.participant !== undefined)) throw new Reject('a setting\'s scope is either a room or a participant');
    const kind = hasRoom ? 'room' : 'participant';
    const id = hasRoom ? scope.room : scope.participant;
    if (!def.scopes.includes(kind)) throw new Reject(`${key} can't be set for a ${kind}; it ${kind === 'participant' ? 'affects everyone in the chat' : 'belongs to a participant'}`);
    if (kind === 'room' && id !== null && !rooms.get(state, id)) throw new Reject(`there is no room ${id}`);
    if (kind === 'participant') {
      if (!participants.get(state, id)) throw new Reject(`${id} is not in the chat`);
      if (id !== author) throw new Reject('a participant can only change their own override');
    }
    if (def.type) try { check(def.type, value, key); } catch (err) { throw new Reject(err.message); }
    const s = slot(kind, id, key);
    return { values: { ...slice.values, [s]: [...history(state, kind, id, key), { seq: state.log.seq + 1, value }] } };
  },
};

// The value that applies: the viewer's own override, then the room, its parents up to the main table, then the default.
// `asOf` (a seq) fixes the room's value as it stood then; a personal override is always as it is now. A room that
// doesn't exist gets the default.
export function effective(state, { key, room = null, viewer, asOf = state.log.seq }) {
  const def = definition(key);
  if (viewer !== undefined && def.scopes.includes('participant')) {
    const own = valueAt(state, 'participant', viewer, key, state.log.seq);
    if (own) return own.value;
  }
  if (def.scopes.includes('room')) {
    const chain = room === null ? [null] : rooms.get(state, room) ? [...rooms.pathTo(state, room).reverse(), null] : [];
    for (const id of chain) {
      const v = valueAt(state, 'room', id, key, asOf);
      if (v) return v.value;
    }
  }
  return def.default;
}
