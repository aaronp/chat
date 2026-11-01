import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';

// (target, key) -> JSON value, where a target is a string such as `message:<id>`. The engine stores values untouched
// and never checks that a target exists, so display data can't get a chat stuck. Last write wins; null removes.
export const initial = idmap.empty();

export const target = {
  message: (id) => `message:${id}`,
  participant: (id) => `participant:${id}`,
  room: (id) => `room:${id}`,
  chat: 'chat',
};

export const all = (state, tgt) => idmap.get(state.metadata, tgt) ?? {};
export const get = (state, tgt, key) => {
  const entries = all(state, tgt);
  return Object.hasOwn(entries, key) ? entries[key] : undefined;
};

function write(slice, tgt, key, value) {
  const { [key]: _old, ...rest } = idmap.get(slice, tgt) ?? {};
  return idmap.put(slice, tgt, value === null ? rest : { ...rest, [key]: value });
}

export const handlers = {
  'metadata.set': (slice, { data }) => write(slice, data.target, data.key, data.value),
  'message.sent': (slice, { data }) => {
    if (data.meta === null) return slice;
    if (typeof data.meta !== 'object' || Array.isArray(data.meta)) throw new Reject('meta must be an object of keys to values');
    return Object.entries(data.meta).reduce((s, [key, value]) => write(s, target.message(data.id), key, value), slice);
  },
};
