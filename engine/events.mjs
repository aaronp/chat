import { Type, check } from './schema.mjs';

export class Reject extends Error {}

export const MAX_EVENT_BYTES = 65536;

// Event kinds this engine understands, with the schema of each one's `data`. Anything else is retained and ignored.
export const dataSchemas = {
  'participant.joined': Type.Object({
    id: Type.String({ minLength: 1, description: 'The new participant\'s ID, chosen by the author.', examples: ['p1'] }),
    name: Type.String({ description: 'Display name; trimmed, 1-16 characters, unique in the chat (case-insensitive).', examples: ['Iris'] }),
  }, { description: 'Someone joins the chat.' }),
  'room.started': Type.Object({
    id: Type.String({ minLength: 1, description: 'The new room\'s ID, chosen by the author.', examples: ['r1'] }),
    parent: Type.Nullable(Type.String({ minLength: 1, description: 'The maximised room this breakout starts inside, or null for the main table.', examples: [null] })),
    name: Type.String({ minLength: 1, maxLength: 40, description: 'Room name; trimmed, not blank.', examples: ['Lunch plotting'] }),
    private: Type.Boolean({ description: 'Whether messages in the room are private to its members.', examples: [false] }),
    members: Type.Array(Type.String({ minLength: 1 }), { description: 'Participant IDs, all at the parent table.', examples: [['p1', 'p2']] }),
  }, { description: 'A breakout room starts at a table.' }),
  'room.membersChanged': Type.Object({
    room: Type.String({ minLength: 1, description: 'Room ID.', examples: ['r1'] }),
    members: Type.Array(Type.String({ minLength: 1 }), { description: 'The room\'s new members, all at its parent table.', examples: [['p1', 'p3']] }),
  }, { description: 'Change who is in a running room.' }),
  'room.ended': Type.Object({ room: Type.String({ minLength: 1, description: 'Room ID.', examples: ['r1'] }) }, { description: 'End a room, and every running room inside it.' }),
  'room.maximised': Type.Object({ room: Type.String({ minLength: 1, description: 'Room ID.', examples: ['r1'] }) }, { description: 'Move a running breakout\'s members to a table of its own.' }),
  'room.closed': Type.Object({ room: Type.String({ minLength: 1, description: 'Room ID.', examples: ['r1'] }) }, { description: 'Close a maximised room (and any maximised inside it); members return to the table it opened from.' }),
  'room.updated': Type.Object({
    room: Type.String({ minLength: 1, description: 'Room ID.', examples: ['r1'] }),
    name: Type.Nullable(Type.String({ minLength: 1, maxLength: 40, description: 'New name, or null to keep it.', examples: ['Lunch plotting'] })),
    private: Type.Nullable(Type.Boolean({ description: 'New privacy, or null to keep it. Applies to messages sent from now on.', examples: [true] })),
  }, { description: 'Rename a room or change its privacy.' }),
  'topic.added': Type.Object({
    id: Type.String({ minLength: 1, description: 'The new topic\'s ID, chosen by the author.', examples: ['t1'] }),
    title: Type.String({ description: 'Topic title; whitespace collapses, not blank.', examples: ['Next quarter'] }),
  }, { description: 'Add a topic to the chat\'s list. It does not become current until topic.set.' }),
  'topic.set': Type.Object({
    topic: Type.Nullable(Type.String({ minLength: 1, description: 'Topic ID, or null for none.', examples: ['t1'] })),
  }, { description: 'Make a topic the current one for the whole chat, or clear it.' }),
  'setting.set': Type.Object({
    key: Type.String({ minLength: 1, description: 'Setting key, such as messages.duration; a view\'s own start with its prefix (webgl.*).', examples: ['messages.duration'] }),
    scope: Type.Object({
      room: Type.Optional(Type.Nullable(Type.String({ minLength: 1, description: 'Room ID, or null for the main table.' }))),
      participant: Type.Optional(Type.String({ minLength: 1, description: 'Participant ID; only the author may set their own.' })),
    }, { description: 'Exactly one of room and participant.', examples: [{ room: 'r1' }] }),
    value: Type.Nullable(Type.Any({ description: 'Any JSON value; known settings check theirs.', examples: [2] })),
  }, { description: 'Set a setting for a room, or a participant\'s personal override.' }),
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
