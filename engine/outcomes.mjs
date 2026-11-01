import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';
import * as polls from './polls.mjs';
import * as topics from './topics.mjs';

// `byId`: outcome ID -> record. `byTopic`: topic ID -> outcome IDs in order.
export const initial = { byId: idmap.empty(), byTopic: idmap.empty() };

export const get = (state, id) => idmap.get(state.outcomes.byId, id) ?? null;
export const ofTopic = (state, topicId) => (idmap.get(state.outcomes.byTopic, topicId) ?? []).map((id) => get(state, id));

export const handlers = {
  'outcome.added': (slice, { data, author, at }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    const topic = topics.get(state, data.topic);
    if (!topic) throw new Reject(`no topic "${data.topic}"`);
    messages.need(state, data.message);
    if (idmap.get(slice.byId, data.id)) throw new Reject(`outcome ${data.id} already exists`);
    if (ofTopic(state, data.topic).some((o) => o.message === data.message)) throw new Reject(`that's already an outcome of “${topic.title}”`);
    const record = { id: data.id, topic: data.topic, message: data.message, pollResult: polls.counts(state, data.message), seq: state.log.seq + 1, at };
    return {
      byId: idmap.put(slice.byId, data.id, record),
      byTopic: idmap.put(slice.byTopic, data.topic, [...(idmap.get(slice.byTopic, data.topic) ?? []), data.id]),
    };
  },
};
