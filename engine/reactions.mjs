import { Reject } from './events.mjs';
import { singleEmoji } from './body.mjs';
import * as idmap from './idmap.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';

// Message ID -> [{ emoji, by, seq }] in order. The same person reacting twice counts twice.
export const initial = idmap.empty();

export const of = (state, msgId) => idmap.get(state.reactions, msgId) ?? [];

export const handlers = {
  'reaction.added': (slice, { data, author }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    messages.need(state, data.message);
    const emoji = singleEmoji(data.emoji);
    if (emoji === null) throw new Reject('a reaction must be a single emoji');
    return idmap.put(slice, data.message, [...of(state, data.message), { emoji, by: author, seq: state.log.seq + 1 }]);
  },
};
