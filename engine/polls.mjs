import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';

// `votes`: message ID -> { [participantId]: option index }. `closed`: message ID -> true.
export const initial = { votes: idmap.empty(), closed: idmap.empty() };

const optionsOf = (state, id) => {
  const m = messages.get(state, id);
  return m !== null && m.body.kind === 'poll' ? m.body.poll.options : null;
};
export const isClosed = (state, msgId) => idmap.get(state.polls.closed, msgId) === true;

// `{ counts, total }` as it stands, or null when the message isn't a poll.
export function counts(state, msgId) {
  const options = optionsOf(state, msgId);
  if (options === null) return null;
  const c = options.map(() => 0);
  for (const o of Object.values(idmap.get(state.polls.votes, msgId) ?? {})) c[o]++;
  return { counts: c, total: c.reduce((a, b) => a + b, 0) };
}

function pollFor(state, id, verb) {
  messages.need(state, id);
  const options = optionsOf(state, id);
  if (options === null) throw new Reject(`only polls can be ${verb}`);
  return options;
}

export const handlers = {
  'poll.voted': (slice, { data, author }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    const options = pollFor(state, data.message, 'voted on');
    if (isClosed(state, data.message)) throw new Reject('that poll is closed');
    if (data.option >= options.length) throw new Reject(`this poll has ${options.length} options; got option ${data.option}`);
    const mine = { ...idmap.get(slice.votes, data.message), [author]: data.option };
    return { ...slice, votes: idmap.put(slice.votes, data.message, mine) };
  },
  'poll.closed': (slice, { data }, state) => {
    pollFor(state, data.message, 'closed');
    if (isClosed(state, data.message)) throw new Reject('that poll is already closed');
    return { ...slice, closed: idmap.put(slice.closed, data.message, true) };
  },
};
