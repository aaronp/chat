import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';

// Pinned message IDs in pin order; `byId` answers isPinned without a scan. A message can be pinned however old it is.
export const initial = { byId: idmap.empty(), order: [] };

export const list = (state) => state.pins.order;
export const isPinned = (state, msgId) => idmap.get(state.pins.byId, msgId) === true;

export const handlers = {
  'pin.added': (slice, { data, author }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    messages.need(state, data.message);
    if (isPinned(state, data.message)) throw new Reject('that bubble is already pinned');
    return { byId: idmap.put(slice.byId, data.message, true), order: [...slice.order, data.message] };
  },
  'pin.removed': (slice, { data, author }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    messages.need(state, data.message);
    if (!isPinned(state, data.message)) throw new Reject('that bubble is not pinned');
    return { byId: idmap.remove(slice.byId, data.message), order: slice.order.filter((id) => id !== data.message) };
  },
};
