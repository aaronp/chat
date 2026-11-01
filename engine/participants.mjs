import { Reject } from './events.mjs';

export const initial = { byId: {}, order: [] };

export const handlers = {
  'participant.joined': (slice, { data }) => {
    const name = data.name.trim();
    if (!name) throw new Reject('a name cannot be blank');
    if (name.length > 16) throw new Reject('a name can be at most 16 characters');
    if (Object.hasOwn(slice.byId, data.id)) throw new Reject(`${data.id} has already joined`);
    const lower = name.toLowerCase();
    if (Object.values(slice.byId).some((p) => p.name.toLowerCase() === lower)) throw new Reject(`there is already someone called ${name}`);
    return { byId: { ...slice.byId, [data.id]: { id: data.id, name } }, order: [...slice.order, data.id] };
  },
};

export const get = (state, id) => (Object.hasOwn(state.participants.byId, id) ? state.participants.byId[id] : null);
export const list = (state) => state.participants.order.map((id) => get(state, id));
