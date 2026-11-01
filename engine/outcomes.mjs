import { Reject } from './events.mjs';
import * as idmap from './idmap.mjs';
import * as messages from './messages.mjs';
import * as participants from './participants.mjs';
import * as polls from './polls.mjs';
import * as topics from './topics.mjs';

// `byId`: outcome ID -> record. `byTopic`: topic ID -> outcome IDs in order. `noTopic`: the same for outcomes with no topic.
export const initial = { byId: idmap.empty(), byTopic: idmap.empty(), noTopic: [] };

export const get = (state, id) => idmap.get(state.outcomes.byId, id) ?? null;
const idsOf = (slice, topicId) => (topicId === null ? slice.noTopic : idmap.get(slice.byTopic, topicId) ?? []);
export const ofTopic = (state, topicId) => idsOf(state.outcomes, topicId).map((id) => get(state, id));

export const handlers = {
  'outcome.added': (slice, { data, author, at }, state) => {
    if (!participants.get(state, author)) throw new Reject(`${author} is not in the chat`);
    const topic = data.topic === null ? { title: 'No topic' } : topics.get(state, data.topic);
    if (!topic) throw new Reject(`no topic "${data.topic}"`);
    messages.need(state, data.message);
    if (idmap.get(slice.byId, data.id)) throw new Reject(`outcome ${data.id} already exists`);
    if (ofTopic(state, data.topic).some((o) => o.message === data.message)) throw new Reject(`that's already an outcome of “${topic.title}”`);
    const record = { id: data.id, topic: data.topic, message: data.message, pollResult: polls.counts(state, data.message), seq: state.log.seq + 1, at };
    const ids = [...idsOf(slice, data.topic), data.id];
    return {
      byId: idmap.put(slice.byId, data.id, record),
      byTopic: data.topic === null ? slice.byTopic : idmap.put(slice.byTopic, data.topic, ids),
      noTopic: data.topic === null ? ids : slice.noTopic,
    };
  },
};
