import { Reject } from './events.mjs';

export const initial = { byId: {}, order: [] };

export const handlers = {
  'participant.joined': (slice, { data, author }) => {
    // Someone who left comes back as they were (same name, same place in the order), and only they can bring themselves back.
    if (Object.hasOwn(slice.byId, data.id) && slice.byId[data.id].left) {
      if (author !== data.id) throw new Reject('only a participant can bring themselves back');
      const { left, ...back } = slice.byId[data.id];
      return { ...slice, byId: { ...slice.byId, [data.id]: back } };
    }
    const name = data.name.trim();
    if (!name) throw new Reject('a name cannot be blank');
    if (name.length > 16) throw new Reject('a name can be at most 16 characters');
    if (Object.hasOwn(slice.byId, data.id)) throw new Reject(`${data.id} has already joined`);
    const lower = name.toLowerCase();
    if (Object.values(slice.byId).some((p) => p.name.toLowerCase() === lower)) throw new Reject(`there is already someone called ${name}`);
    return { byId: { ...slice.byId, [data.id]: { id: data.id, name } }, order: [...slice.order, data.id] };
  },
  'participant.left': (slice, { data, author }) => {
    const p = Object.hasOwn(slice.byId, data.id) ? slice.byId[data.id] : null;
    if (author !== data.id) throw new Reject('only a participant can say they left');
    if (!p) throw new Reject(`${data.id} has not joined`);
    if (p.left) throw new Reject(`${data.id} has already left`);
    return { ...slice, byId: { ...slice.byId, [data.id]: { ...p, left: true } } };
  },
};

export const get = (state, id) => (Object.hasOwn(state.participants.byId, id) ? state.participants.byId[id] : null);
export const list = (state) => state.participants.order.map((id) => get(state, id));
