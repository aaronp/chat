import { Reject } from './events.mjs';

// One current topic across the whole chat. `log` records each change of current topic with the seq it happened at.
export const initial = { byId: {}, order: [], log: [] };

export const get = (state, id) => (Object.hasOwn(state.topics.byId, id) ? state.topics.byId[id] : null);
export const list = (state) => state.topics.order.map((id) => state.topics.byId[id]);
export const current = (state) => at(state, state.log.seq);
export const at = (state, seq) => {
  const id = state.topics.log.findLast((e) => e.seq <= seq)?.topic ?? null;
  return id === null ? null : get(state, id); // not get(null): an own key called "null" would match
};

export const handlers = {
  'topic.added': (slice, { data, at }) => {
    const title = data.title.trim().replace(/\s+/g, ' ');
    if (!title) throw new Reject('a topic needs a title');
    if (Object.hasOwn(slice.byId, data.id)) throw new Reject(`topic ${data.id} already exists`);
    return { ...slice, byId: { ...slice.byId, [data.id]: { id: data.id, title, createdAt: at } }, order: [...slice.order, data.id] };
  },
  'topic.set': (slice, { data }, state) => {
    if (data.topic !== null && !Object.hasOwn(slice.byId, data.topic)) throw new Reject(`no topic "${data.topic}"`);
    if ((slice.log.at(-1)?.topic ?? null) === data.topic) return slice;
    return { ...slice, log: [...slice.log, { seq: state.log.seq + 1, topic: data.topic }] };
  },
};
