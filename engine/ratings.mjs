import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';

// Message ID -> { [participantId]: 1 | -1 }. A withdrawn rating (0) leaves no entry.
export const initial = idmap.empty();

export const of = (state, msgId) => idmap.get(state.ratings, msgId) ?? {};
export const score = (state, msgId) => Object.values(of(state, msgId)).reduce((a, b) => a + b, 0);

export const handlers = {
  'rating.set': (slice, { data, author }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    messages.need(state, data.message);
    const { [author]: _old, ...rest } = of(state, data.message);
    return idmap.put(slice, data.message, data.dir === 0 ? rest : { ...rest, [author]: data.dir });
  },
};
