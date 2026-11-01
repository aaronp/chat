import { Type, check } from './schema.mjs';

export class Reject extends Error {}

export const MAX_EVENT_BYTES = 65536;

// Event kinds this engine understands, with the schema of each one's `data`. Anything else is retained and ignored.
export const dataSchemas = {
  'participant.joined': Type.Object({
    id: Type.String({ minLength: 1, description: 'The new participant\'s ID, chosen by the author.', examples: ['p1'] }),
    name: Type.String({ description: 'Display name; trimmed, 1-16 characters, unique in the chat (case-insensitive).', examples: ['Iris'] }),
  }, { description: 'Someone joins the chat.' }),
};

const envelope = Type.Object({
  v: Type.Literal(1, { description: 'Envelope version.' }),
  id: Type.String({ minLength: 1, description: 'Event ID, unique across devices.' }),
  chat: Type.String({ minLength: 1, description: 'Which chat.' }),
  room: Type.Nullable(Type.String({ minLength: 1, description: 'Room ID, or null for the main table.' })),
  author: Type.String({ minLength: 1, description: 'Participant ID.' }),
  at: Type.Number({ min: 0, description: 'Author\'s wall-clock milliseconds; information, not ordering.' }),
  kind: Type.String({ minLength: 1, description: 'What happened.' }),
}, { description: 'An event, besides its `data`.' });

// Throws Reject if `e` is not a well-formed event envelope (the shape of `data` is checked per kind).
export function checkEnvelope(e) {
  if (typeof e !== 'object' || e === null || Array.isArray(e)) throw new Reject('event must be an object');
  if (typeof e.data !== 'object' || e.data === null || Array.isArray(e.data)) throw new Reject('invalid event.data: must be an object');
  const { data, ...rest } = e;
  try { check(envelope, rest, 'event'); } catch (err) { throw new Reject(err.message); }
}
