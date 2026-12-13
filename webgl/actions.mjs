// Today's actions, with today's refusals, become engine events. `translate` checks in the order the old reducer did,
// reading the stage for anything that depends on what is on screen, then builds events with the engine's commands.
// Stage times are seconds; event times are whole milliseconds from epochMs (see roundMs in stage-model.mjs).
import { commands, metadata, pins, EFFECTS, rooms, topics } from '../engine/index.mjs';
import { Type, check, partial } from '../engine/schema.mjs';
import { ThemeFx, ThemeDesign, themeDesign } from './themes.mjs';
import {
  FADE, MAX_SEATS, SETTING_KEYS, roundMs, openRooms, levelKey, levelOfSeat, levelOfRoom, levelState,
  seatOf, msgOf, roomOf, themeOf, livesOf,
} from './stage-model.mjs';

export const Schemas = { ThemeFx, ThemeDesign };
Schemas.At = Type.Number({ min: 0, description: 'Stage-clock time in seconds at which the action happened. Must never go backwards between actions; because every animation is a pure function of (model, t), replaying the same actions with the same `at` values reproduces the same frames.', examples: [0, 12.75] });
Schemas.Level = Type.Nullable(Type.String({ minLength: 1, description: 'Which table: null = the main table, or the id of a maximised room. Levels nest — a room maximised inside a maximised room is a deeper level.', examples: [null, 'r1'] }));
Schemas.SeatId = Type.String({ minLength: 1, description: 'Seat id: the id of a participant at the table.', examples: ['s0', 's3'] });
Schemas.MsgId = Type.String({ minLength: 1, description: 'Message id: the id of a message on the stage.', examples: ['m1', 'm14'] });
Schemas.Effect = Type.Enum(['auto', ...EFFECTS], {
  description: 'Delivery style. "auto" infers from the text: ALL CAPS → shout; ALL CAPS ending "!!" or "." → slam; (in parentheses) or lower-case ending "..."/"…" → whisper; contains 👻 🎃 💀 🦇 🕸 → spooky; contains 💨 or starts with "~" → smoke. Explicit values win. Links, polls and emoji-only messages only accept "auto" or "plain".',
  examples: ['auto', 'slam'],
});
Schemas.Target = Type.Nullable(Type.Object({
  kind: Type.Enum(['seat', 'msg'], { description: 'Focus on a person ("seat") or on an earlier bubble ("msg").', examples: ['seat'] }),
  id: Type.String({ minLength: 1, description: 'The seat id or message id being focused on.', examples: ['s2', 'm7'] }),
}, { description: 'Who/what a message is directed at. null = to the room: the bubble faces the centre. Directed bubbles face their target and draw a flowing thread to it; the target pulses.' }));
Schemas.Look = Type.Nullable(Type.Object({
  font: Type.Enum(['default', 'terminal', 'typewriter', 'script', 'calligraphy', 'serif'], { description: 'Typeface. "default" keeps the delivery style\'s own face (e.g. Anton for shout).', examples: ['script'] }),
  color: Type.Enum(['default', 'ember', 'gold', 'mint', 'sky', 'violet', 'rose'], { description: 'Text colour. Each has a light-bubble and dark-bubble shade so it stays readable on any style.', examples: ['sky'] }),
  bold: Type.Boolean({ description: 'Heavier weight (synthesised where the face has no bold).', examples: [false] }),
  italic: Type.Boolean({ description: 'Slanted text. Styles that are already italic stay italic.', examples: [false] }),
  strike: Type.Boolean({ description: 'Strikethrough — for "I take that back" messages.', examples: [true] }),
}, { description: 'How the words look, layered on top of the delivery effect. null = the effect\'s default look. Applies to text messages and a link\'s comment; polls and emoji-only messages must use null.' }));
Schemas.Settings = Type.Object({
  stacking: Type.Enum(['push', 'orbit', 'replace'], { description: "What a speaker's still-visible bubbles do when they speak again. push: older bubbles slide sideways and back, shrinking and dimming. orbit: older bubbles rotate around the speaker. replace: the older bubble dissolves as the new one lands.", examples: ['push'] }),
  expiry: Type.Enum(['timer', 'next-speaker', 'both'], { description: 'When a bubble starts to fade. timer: after a reading time based on its length × ttlScale. next-speaker: as soon as someone else speaks (minimum 1.5 s on screen). both: whichever comes first.', examples: ['timer'] }),
  ttlScale: Type.Number({ min: 0.25, max: 4, description: 'Multiplier on reading time for timer expiry. At 1: text 4.5–12 s, emoji 4.5 s, links 18 s, polls 24 s.', examples: [1, 0.5] }),
  replyKeepsAlive: Type.Boolean({ description: 'If true, a bubble stays until at least 2.5 s after the latest reply directed at it, so reply threads never point at an empty spot.', examples: [true] }),
}, { description: 'Room-wide behaviour. Expiry settings are snapshotted onto each message when it is sent; stacking applies live.' });
export const ActionSchemas = {
  addSeat: Type.Object({
    type: Type.Literal('addSeat'), at: Schemas.At,
    name: Type.String({ minLength: 1, maxLength: 16, description: 'Display name; must be unique in the room (case-insensitive).', examples: ['Iris'] }),
  }, { description: 'A new participant joins; everyone slides round the ring to make space. Up to 12 seats.' }),
  addTopic: Type.Object({
    type: Type.Literal('addTopic'), at: Schemas.At,
    title: Type.String({ minLength: 1, maxLength: 80, description: 'What the conversation is about; shown at the centre of the table and heading the chat history. Hosts may create one straight from a message, so it can be a sentence.', examples: ['Friday lunch'] }),
    id: Type.Optional(Type.String({ minLength: 1, description: 'The new topic\'s id, so a caller can set it in the same dispatch (a transport may fold the event in only once it comes back).' })),
  }, { description: 'Add a topic to the room\'s list (ids "t1", "t2"… in creation order). It does not become current until setTopic. A topic is only a name — the look is a separate theme.' }),
  addTheme: Type.Object({ type: Type.Literal('addTheme'), at: Schemas.At, theme: Schemas.ThemeDesign }, { description: 'Add a named theme to the room\'s list (ids "th1", "th2"…). It does not show until setTheme.' }),
  updateTheme: Type.Object({
    type: Type.Literal('updateTheme'), at: Schemas.At,
    theme: Type.String({ minLength: 1, description: 'The theme to change.', examples: ['th2'] }),
    design: Schemas.ThemeDesign,
  }, { description: 'Replace a theme\'s name, colours and effects. If it is showing, the room changes with it straight away (a reshaped ball pool starts afresh).' }),
  setTheme: Type.Object({
    type: Type.Literal('setTheme'), at: Schemas.At,
    theme: Type.Nullable(Type.String({ minLength: 1, description: 'Theme id, or null for the plain default room.', examples: ['th2'] })),
  }, { description: 'Dress the room in a theme: it crossfades to the theme\'s mood and table. Independent of the topic. Setting the current theme again is a no-op.' }),
  addOutcome: Type.Object({
    type: Type.Literal('addOutcome'), at: Schemas.At,
    topic: Type.Nullable(Type.String({ minLength: 1, description: 'The topic it is an outcome of (usually the current one), or null for no topic.', examples: ['t1'] })),
    msg: Schemas.MsgId,
  }, { description: 'Save a message as an outcome of a topic — a decision, a poll result, a conclusion — in that topic\'s outcomes, separate from the chat history and kept whether or not the chat is on the record. A poll is saved with its result at that moment. A message can be an outcome of a topic once.' }),
  closePoll: Type.Object({
    type: Type.Literal('closePoll'), at: Schemas.At, msg: Schemas.MsgId,
  }, { description: 'Close a poll: voting ends and the bubble fades away (even if pinned or held). Save it as an outcome first to keep its result.' }),
  recordMsg: Type.Object({
    type: Type.Literal('recordMsg'), at: Schemas.At, msg: Schemas.MsgId,
    // why: lets a host put one message "on the record" after the fact (e.g. dragged into the chat), even while off the record
  }, { description: 'Add a message still on stage to the chat history, filed at the time it was said with the topic and theme of that moment. Refused for a message already in the history or said in a private room.' }),
  setTopic: Type.Object({
    type: Type.Literal('setTopic'), at: Schemas.At,
    topic: Type.Nullable(Type.String({ minLength: 1, description: 'Topic id, or null for no topic.', examples: ['t2'] })),
  }, { description: 'Make a topic current: its name shows at the centre of the table and heads the history. The look is unaffected (see setTheme). Setting the current topic again is a no-op.' }),
  record: Type.Object({
    type: Type.Literal('record'), at: Schemas.At,
    on: Type.Boolean({ description: 'true = on the record: messages from now on are kept in the history (with the topic at the time). false = off the record.', examples: [true] }),
  }, { description: 'Go on or off the record. Setting the current state again is a no-op.' }),
  say: Type.Object({
    type: Type.Literal('say'), at: Schemas.At, seat: Schemas.SeatId,
    text: Type.String({ minLength: 1, maxLength: 1000, description: 'What was said, up to 280 characters; a poll can run to 1000, as it has up to 12 options. A URL turns the bubble into a link card; "/poll Question | A | B" makes a poll; 1–3 emoji alone render as a bare bouncing emoji with a burst.', examples: ['did you hear that? 👻', '/poll Lunch? | Ramen | Tacos'] }),
    effect: Schemas.Effect, target: Schemas.Target, look: Schemas.Look,
    volume: Type.Number({ min: 0, max: 1, description: 'How loudly it was said. Scales the bubble (0 → 70%, 0.5 → 100%, 1 → 130%) and, above 0.5, pushes it further from the speaker into the circle — up to about a third of the way to the far side at 1. Below 0.5 the bubble stays tucked by the speaker.', examples: [0.5, 0.9] }),
  }, { description: 'A participant speaks.' }),
  vote: Type.Object({
    type: Type.Literal('vote'), at: Schemas.At, seat: Schemas.SeatId, msg: Schemas.MsgId,
    option: Type.Integer({ min: 0, max: 11, description: 'Zero-based option index. A seat voting again moves its vote.', examples: [0] }),
  }, { description: 'A participant votes in a poll bubble.' }),
  react: Type.Object({
    type: Type.Literal('react'), at: Schemas.At, seat: Schemas.SeatId, msg: Schemas.MsgId,
    emoji: Type.String({ minLength: 1, maxLength: 16, description: 'A single emoji grapheme. It flies from the reacting seat to the bubble and is tallied on it.', examples: ['🔥', '👍'] }),
  }, { description: 'A participant reacts to a bubble with an emoji.' }),
  pin: Type.Object({ type: Type.Literal('pin'), at: Schemas.At, msg: Schemas.MsgId }, { description: 'Pin a bubble: bookmark it in the pinned list, filed under the topic it was said in. The bubble itself carries on as normal in the chat — it still moves, fades and gets replaced (to keep one in place, hold it). The pinned list keeps it after it has gone.' }),
  unpin: Type.Object({ type: Type.Literal('unpin'), at: Schemas.At, msg: Schemas.MsgId }, { description: 'Take a bubble off the pinned list.' }),
  settings: Type.Object({ type: Type.Literal('settings'), at: Schemas.At, settings: partial(Schemas.Settings) }, { description: 'Change room settings from now on.' }),
  clear: Type.Object({ type: Type.Literal('clear'), at: Schemas.At }, { description: 'Fade out everything said so far, held bubbles included. The pinned list is untouched.' }),
  moveSeat: Type.Object({ // the move applies at the level the seat is currently at (each level remembers its own seat moves)
    type: Type.Literal('moveSeat'), at: Schemas.At, seat: Schemas.SeatId,
    to: Type.Nullable(Type.Object({
      x: Type.Number({ min: -1.4, max: 1.4, description: 'Horizontal position in units of the ring radius, from the table centre (+ is right). The ring itself is at distance 1.', examples: [0.35] }),
      y: Type.Number({ min: -1.4, max: 1.4, description: 'Vertical position in ring-radius units from the centre (+ is down).', examples: [-0.2] }),
    }, { description: 'Where the seat now sits. null = recenter: glide back to its spot on the ring.' })),
    instant: Type.Boolean({ description: 'true while a drag is in progress (the seat tracks the pointer exactly); false to glide there over 0.4 s.', examples: [true] }),
  }, { description: 'Move a participant off (or back onto) the ring — e.g. to sit closer to the people you are talking to. Positions are in ring-radius units so they survive resizing.' }),
  breakout: Type.Object({
    type: Type.Literal('breakout'), at: Schemas.At,
    level: Schemas.Level,
    members: Type.Nullable(Type.Array(Schemas.SeatId, { minItems: 1, maxItems: 12, description: 'Seats in the ad-hoc breakout. Their bubbles face the group\'s own centre; everyone else (seats, bubbles, effects) drops to 20% opacity.', examples: [['s0', 's2']] })),
    room: Type.Nullable(Type.Object({
      name: Type.String({ minLength: 1, maxLength: 40, description: 'Room name. Hosts default it to the start time and the members\' initials.', examples: ['17:38 · A·B·D'] }),
      private: Type.Boolean({ description: 'Private rooms keep their chat out of the recorded history entirely (not merely hidden). Public rooms appear as their own thread lane in the chat history.', examples: [false] }),
    }, { description: 'Required (non-null) when a breakout starts; must be null when changing members or ending.' })),
  }, { description: 'Start, change or end (members: null) an ad-hoc breakout room at one level (the main table or a maximised room). Starting one creates a room whose messages are tagged with it. Every member must currently be at that level.' }),
  maximise: Type.Object({
    type: Type.Literal('maximise'), at: Schemas.At,
    room: Type.String({ minLength: 1, description: 'The breakout room to open up. It must be the running breakout at a level that is open (the main table or another maximised room) and have at least two members.', examples: ['r1'] }),
  }, { description: 'Open a breakout into its own full table: its members leave the outer chat and sit round a fresh circle with only each other; what they already said in the breakout comes with them. Everyone outside stays where they were. Rooms nest: a maximised room can hold its own breakouts, which can be maximised in turn.' }),
  leave: Type.Object({
    type: Type.Literal('leave'), at: Schemas.At,
    room: Type.String({ minLength: 1, description: 'A maximised room. It closes along with any rooms maximised inside it.', examples: ['r1'] }),
  }, { description: 'Close a maximised room: its members return to the level it was opened from, where it carries on as an ordinary breakout (end that separately). Rooms opened inside it close too.' }),
  hold: Type.Object({
    type: Type.Literal('hold'), at: Schemas.At, msg: Schemas.MsgId,
    on: Type.Boolean({ description: 'true = keep this bubble exactly where it is and stop it fading; false = let go (it lingers ~1.5 s, then fades).', examples: [true] }),
  }, { description: 'Hold a bubble in place: it is not pushed, orbited or replaced by the speaker\'s later messages and never expires until released.' }),
  rate: Type.Object({
    type: Type.Literal('rate'), at: Schemas.At, seat: Schemas.SeatId, msg: Schemas.MsgId,
    dir: Type.Integer({ min: -1, max: 1, description: 'Up (1), down (-1) or withdraw (0) this seat\'s vote. Each seat has one vote per bubble; the score is the sum. Every point grows (or shrinks) the bubble by 14%, from 55% up to 190%.', examples: [1] }),
  }, { description: 'Reddit-style up/down vote on a bubble, with an arrow animation.' }),
  launch: Type.Object({
    type: Type.Literal('launch'), at: Schemas.At, seat: Schemas.SeatId,
    kind: Type.Enum(['upvote', 'downvote', 'snowball', 'fire', 'bomb'], { description: 'What is slung. On a message: upvote/downvote count as the launcher\'s vote; snowball freezes it for a few seconds (and keeps it from fading); fire burns it up; bomb blows it apart. On a person: upvote → bounce, downvote → shrink, snowball → freeze, fire → on fire, bomb → blow up. A bomb always sets off a chain of fireworks where it lands.', examples: ['snowball'] }),
    target: Type.Nullable(Type.Object({
      kind: Type.Enum(['seat', 'msg'], { description: 'Hit a person or a bubble.', examples: ['msg'] }),
      id: Type.String({ minLength: 1, description: 'Seat or message id.', examples: ['m4'] }),
    }, { description: 'What the shot will hit, decided when it is released (the host ray-casts the aim). null = a miss that lands at `to`.' })),
    from: Type.Object({
      x: Type.Number({ min: -2, max: 2, description: 'Release point, ring-radius units from the table centre.', examples: [0.05] }),
      y: Type.Number({ min: -2, max: 2, description: 'Release point (y, + is down).', examples: [1.3] }),
    }, { description: 'Where the slinger let go — the pulled-back token, just behind their seat. The shot flies in a straight line from here, so it matches the aim line the slinger saw. Ignored for anonymous slingers, whose shots start from a seeded point on the ring instead.' }),
    to: Type.Object({
      x: Type.Number({ min: -2, max: 2, description: 'Impact point, ring-radius units from the table centre.', examples: [0.2] }),
      y: Type.Number({ min: -2, max: 2, description: 'Impact point (y, + is down).', examples: [-0.4] }),
    }, { description: 'Where it lands. For a hit the projectile homes onto the target\'s live position; misses and fireworks use this point.' }),
    flight: Type.Number({ min: 0.05, max: 4, description: 'Seconds in the air. Its effect lands at at + flight (harder pulls fly faster).', examples: [0.6] }),
  }, { description: 'Sling something from your seat at a bubble, a person or a spot on the table.' }),
  emote: Type.Object({
    type: Type.Literal('emote'), at: Schemas.At, seat: Schemas.SeatId,
    kind: Type.Enum(['fire', 'shudder', 'bounce', 'blowup', 'inflate', 'shrink', 'blush', 'freeze'], { description: 'A short-lived personal effect played on the seat itself (1.6–3.5 s): fire = flames rise off the avatar; shudder = rapid shiver; bounce = a happy side-to-side hop; freeze = iced over, then cracks free; blowup = swells, pops into shards with a shockwave, then re-forms; inflate = balloons up and deflates; shrink = shrinks away and pops back; blush = rosy cheeks.', examples: ['blush'] }),
  }, { description: 'Play a temporary effect on a participant\'s avatar. Triggering again restarts it.' }),
  roomSettings: Type.Object({
    type: Type.Literal('roomSettings'), at: Schemas.At,
    room: Type.String({ minLength: 1, description: 'Room id.', examples: ['r1'] }),
    name: Type.Nullable(Type.String({ minLength: 1, maxLength: 40, description: 'New name, or null to keep it.', examples: ['Lunch plotting'] })),
    private: Type.Nullable(Type.Boolean({ description: 'New privacy, or null to keep it. Applies to messages sent from now on.', examples: [true] })),
  }, { description: 'Rename a room or change its privacy.' }),
  anon: Type.Object({
    type: Type.Literal('anon'), at: Schemas.At,
    seat: Type.Nullable(Type.String({ minLength: 1, description: 'The seat hiding its name, or null for the room-wide "everyone is anonymous" switch.', examples: ['s0', null] })),
    on: Type.Boolean({ description: 'true = messages sent from now on show no sender; false = names return for future messages. Already-sent anonymous messages stay anonymous forever.', examples: [true] }),
  }, { description: 'Toggle anonymity for one seat or for the whole room. A message is anonymous if, when sent, its seat or the room had it on. Anonymous bubbles float near the centre in neutral grey, with no tail, seat glow, facing or stacking that could identify the sender.' }),
  caption: Type.Object({ type: Type.Literal('caption'), at: Schemas.At, text: Type.Nullable(Type.String({ maxLength: 60, description: 'Small on-stage label used by demos to name what is being shown. null removes it.', examples: ['stacking · orbit'] })) }, { description: 'Set or clear the stage caption.' }),
};
Schemas.Actions = ActionSchemas;
function checkAction(a) {
  if (!a || typeof a !== 'object') throw new Error('invalid action: must be an object');
  const s = Object.hasOwn(ActionSchemas, a.type) ? ActionSchemas[a.type] : null;
  if (!s) throw new Error(`invalid action: unknown type ${JSON.stringify(a.type)} (expected ${Object.keys(ActionSchemas).join(', ')})`);
  check(s, a, `action(${a.type})`);
}

// `from` travels with the move: a replica never saw the drag it glides on from.
function seatMove(a, stage) {
  const moves = levelState(stage, levelOfSeat(stage, a.seat, openRooms(stage))).seatMoves;
  return { from: Object.hasOwn(moves, a.seat) ? moves[a.seat].to : null, to: a.to, instant: a.instant };
}

// One function per action: (action, tools) => event list. A refusal is a thrown Error, as it was in the old reducer.
const TRANSLATE = {
  addSeat(a, { stage, ctx, run }) {
    const n = stage.seats.length;
    if (n >= MAX_SEATS) throw new Error(`the table seats at most ${MAX_SEATS} people`);
    const name = a.name.trim();
    if (!name) throw new Error('a participant needs a name');
    if (stage.seats.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new Error(`there is already someone called ${name}`);
    return [run('join', { author: ctx.newId(), name })];
  },
  say(a, { stage, state, ctx, at, run }) {
    seatOf(stage, a.seat);
    if (a.text.length > 280 && !/^\/poll\b/i.test(a.text.trim())) throw new Error('invalid action(say).text: must be at most 280 characters');
    const input = { author: a.seat, id: ctx.newId(), text: a.text, effect: a.effect, volume: a.volume, look: a.look };
    run('say', input); // what's wrong with the text itself comes before what's wrong with the target
    const open = openRooms(stage);
    const here = levelOfSeat(stage, a.seat, open);
    if (a.target !== null) {
      if (a.target.kind === 'seat') {
        seatOf(stage, a.target.id); if (a.target.id === a.seat) throw new Error('a seat cannot direct a message at itself');
        if (levelOfSeat(stage, a.target.id, open) !== here) throw new Error(`${seatOf(stage, a.target.id).name} is at another table right now`);
      } else {
        const tm = msgOf(stage, a.target.id);
        if (levelOfRoom(stage, tm.room, open) !== here) throw new Error('that bubble is at another table');
        if (!(livesOf(stage).get(tm.id).dieAt > at)) throw new Error('that bubble has already faded — pick something still on stage');
      }
    }
    const room = rooms.roomFor(state, a.seat);
    const filed = stage.record.on && (room === null || !rooms.get(state, room).private);
    const target = a.target === null ? null : { kind: a.target.kind === 'seat' ? 'participant' : 'message', id: a.target.id };
    return [run('say', { ...input, target, meta: filed ? { 'webgl.minuted': true } : undefined })];
  },
  vote(a, { stage, run }) {
    seatOf(stage, a.seat); msgOf(stage, a.msg);
    return [run('vote', { author: a.seat, message: a.msg, option: a.option })];
  },
  react(a, { stage, run }) {
    seatOf(stage, a.seat); msgOf(stage, a.msg);
    return [run('react', { author: a.seat, message: a.msg, emoji: a.emoji })];
  },
  rate(a, { stage, run }) {
    seatOf(stage, a.seat); msgOf(stage, a.msg);
    return [run('rate', { author: a.seat, message: a.msg, dir: a.dir })];
  },
  pin(a, { stage, state, at, host, run }) {
    const m = msgOf(stage, a.msg);
    if (pins.isPinned(state, m.id)) throw new Error('that bubble is already pinned');
    if (!(livesOf(stage).get(m.id).dieAt - FADE > at)) throw new Error('that bubble is already fading and cannot be pinned');
    return [run('pin', { author: host, message: m.id })];
  },
  unpin(a, { state, host, run }) { // works after the bubble has gone too: the pin outlives it
    if (!pins.isPinned(state, a.msg)) throw new Error('that bubble is not pinned');
    return [run('unpin', { author: host, message: a.msg })];
  },
  settings: (a, { host, run }) => Object.entries(a.settings).map(([name, value]) => run('setSetting', { author: host, key: SETTING_KEYS[name], scope: { room: null }, value })),
  anon(a, { stage, host, run }) {
    if (a.seat === null) return [run('setSetting', { author: host, key: 'anonymous.room', scope: { room: null }, value: a.on })];
    seatOf(stage, a.seat);
    return [run('setSetting', { author: a.seat, key: 'anonymous.self', scope: { participant: a.seat }, value: a.on })];
  },
  record: (a, { host, run }) => [run('setSetting', { author: host, key: 'webgl.minuted', scope: { room: null }, value: a.on })],
  recordMsg(a, { stage, host, run }) {
    const m = msgOf(stage, a.msg);
    if (stage.history.some((h) => h.id === m.id)) throw new Error('that message is already in the chat history');
    if (m.room !== null && roomOf(stage, m.room).private) throw new Error('that was said in a private room, so it can\'t go on the record');
    return [run('setMetadata', { author: host, target: metadata.target.message(m.id), key: 'webgl.minuted', value: true })];
  },
  hold(a, { stage, at, host, run }) {
    const m = msgOf(stage, a.msg);
    const held = stage.holds.some((h) => h.msg === m.id && h.until === null);
    if (a.on) {
      if (held) throw new Error('that bubble is already held');
      if (!(livesOf(stage).get(m.id).dieAt - FADE > at)) throw new Error('that bubble is already fading and cannot be held');
    } else if (!held) throw new Error('that bubble is not held');
    return [run('setMetadata', { author: host, target: metadata.target.message(m.id), key: 'webgl.hold', value: { on: a.on } })];
  },
  clear: (a, { host, run }) => [run('setMetadata', { author: host, target: metadata.target.chat, key: 'webgl.clear', value: true })],
  caption: (a, { host, run }) => [run('setMetadata', { author: host, target: metadata.target.chat, key: 'webgl.caption', value: a.text === null ? null : { text: a.text } })],
  emote(a, { stage, run }) {
    seatOf(stage, a.seat);
    return [run('setMetadata', { author: a.seat, target: metadata.target.participant(a.seat), key: 'webgl.emote', value: { kind: a.kind } })];
  },
  moveSeat: (a, { stage, run }) => [run('setMetadata', { author: a.seat, target: metadata.target.participant(a.seat), key: 'webgl.seatMove', value: seatMove(a, stage) })],
  launch(a, { stage, at, run, ms }) {
    const open = openRooms(stage);
    const here = levelOfSeat(stage, a.seat, open);
    const T = at + a.flight; // when it lands
    const tg = a.target;
    if (tg !== null && tg.kind === 'seat') {
      seatOf(stage, tg.id);
      if (tg.id === a.seat) throw new Error('you cannot hit yourself');
      if (levelOfSeat(stage, tg.id, open) !== here) throw new Error(`${seatOf(stage, tg.id).name} is at another table`);
    } else if (tg !== null) {
      const m = msgOf(stage, tg.id);
      if (levelOfRoom(stage, m.room, open) !== here) throw new Error('that bubble is at another table');
      if (!(livesOf(stage).get(m.id).dieAt > T)) throw new Error('that bubble will have gone before the shot lands');
    }
    const value = { kind: a.kind, target: tg, from: a.from, to: a.to, flight: a.flight };
    const events = [run('setMetadata', { author: a.seat, target: metadata.target.participant(a.seat), key: 'webgl.shot', value })];
    if (tg !== null && tg.kind === 'msg' && (a.kind === 'upvote' || a.kind === 'downvote')) { // the vote is real, and counts from when it lands
      events.push(run('rate', { author: a.seat, message: tg.id, dir: a.kind === 'upvote' ? 1 : -1 }, ms(T)));
    }
    return events;
  },
  breakout(a, { stage, host, run }) {
    const open = openRooms(stage);
    const key = levelKey(a.level);
    if (a.level !== null && !open.has(roomOf(stage, a.level).id)) throw new Error(`room "${a.level}" is not open, so it cannot hold a breakout`);
    const lv = levelState(stage, key);
    if (lv.activeRoom !== null && open.has(lv.activeRoom)) throw new Error(`${roomOf(stage, lv.activeRoom).name} is maximised from this table — leave it before starting, changing or ending a breakout here`);
    if (a.members !== null) {
      a.members.forEach((id) => { if (levelOfSeat(stage, id, open) !== key) throw new Error(`${seatOf(stage, id).name} is at another table, so cannot join this breakout`); });
      if (new Set(a.members).size !== a.members.length) throw new Error('a breakout lists a seat twice');
    }
    const starting = a.members !== null && lv.activeRoom === null;
    if (starting && a.room === null) throw new Error('starting a breakout needs room details (name and privacy)');
    if (!starting && a.room !== null) throw new Error('room details are only given when a breakout starts — use roomSettings to change them');
    if (starting) return [run('startBreakout', { author: host, parent: a.level, name: a.room.name, private: a.room.private, members: a.members })];
    if (lv.activeRoom === null) return []; // ending a breakout that isn't running: nothing happened
    if (a.members !== null) return [run('changeMembers', { author: host, room: lv.activeRoom, members: a.members })];
    return [run('endRoom', { author: host, room: lv.activeRoom })];
  },
  maximise(a, { stage, host, run }) {
    roomOf(stage, a.room);
    return [run('maximise', { author: host, room: a.room })];
  },
  leave(a, { stage, host, run }) {
    roomOf(stage, a.room);
    return [run('closeRoom', { author: host, room: a.room })];
  },
  roomSettings(a, { stage, host, run }) {
    roomOf(stage, a.room);
    return [run('updateRoom', { author: host, room: a.room, name: a.name, private: a.private })];
  },
  addTopic: (a, { host, run }) => [run('addTopic', { author: host, title: a.title, id: a.id })],
  setTopic: (a, { host, run }) => [run('setTopic', { author: host, topic: a.topic })],
  addOutcome(a, { stage, state, host, run }) {
    if (a.topic !== null && topics.get(state, a.topic) === null) throw new Error(`no topic "${a.topic}"`);
    msgOf(stage, a.msg);
    return [run('addOutcome', { author: host, topic: a.topic, message: a.msg })];
  },
  closePoll(a, { stage, at, host, run }) {
    const m = msgOf(stage, a.msg);
    if (m.kind !== 'poll') throw new Error('only polls can be closed');
    if (stage.closed.some((c) => c.msg === m.id)) throw new Error('that poll is already closed');
    if (!(livesOf(stage).get(m.id).dieAt > at)) throw new Error('that poll has already faded');
    return [run('closePoll', { author: host, message: m.id })];
  },
  addTheme: (a, { ctx, host, run }) => [run('setMetadata', { author: host, target: metadata.target.chat, key: `webgl.theme:${ctx.newId()}`, value: themeDesign(a.theme) })],
  updateTheme(a, { stage, host, run }) {
    const old = themeOf(stage, a.theme);
    return [run('setMetadata', { author: host, target: metadata.target.chat, key: `webgl.theme:${old.id}`, value: themeDesign(a.design) })];
  },
  setTheme(a, { stage, host, run }) {
    if (a.theme !== null) themeOf(stage, a.theme);
    return [run('setSetting', { author: host, key: 'webgl.theme', scope: { room: null }, value: a.theme })];
  },
};

/**
 * `session` is { state, stage, ctx: { chat, newId }, clock, self }, where clock is the stage time of the last action
 * and self is the session's own participant ID, or null.
 * Returns { error }, or { events }, plus `drag` for a seat move in progress, which only the local stage sees.
 */
export function translate(action, { state, stage, ctx, clock, self = null }) {
  try {
    checkAction(action);
    const at = roundMs(action.at);
    if (at < clock) throw new Error(`action at ${action.at.toFixed(3)} s is earlier than the previous one (${clock.toFixed(3)} s); stage time must not go backwards`);
    if (action.type === 'moveSeat' && action.instant) return { events: [], drag: { seat: action.seat, value: seatMove(action, stage), at } }; // a drag must not produce an event per frame
    const ms = (seconds) => Math.round(stage.epochMs + seconds * 1000);
    const run = (name, input, when = ms(at)) => {
      const r = commands[name](state, input, { ...ctx, now: () => when });
      if (r.error) throw new Error(r.error);
      return r.event;
    };
    // "host" is the session's own participant when it has one, so nobody speaks as someone else; the demo has none and acts as seat 0.
    const host = self ?? (stage.seats.length > 0 ? stage.seats[0].id : 'stage'); // who an action no seat took is sent as
    return { events: TRANSLATE[action.type](action, { state, stage, ctx, at, ms, host, run }) };
  } catch (err) {
    if (err.constructor !== Error || err.message.startsWith('bug:')) throw err; // refusals are plain Errors, anything else is a bug
    return { error: err.message };
  }
}
