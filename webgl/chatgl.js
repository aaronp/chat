/*
 * chatgl.js — Round-table chat effects engine (WebGL2).
 *
 * Shape of the code (functional core, imperative shell):
 *   PURE   schemas · parseMessage · inferEffect · createModel · reduce · livesOf · layout · hitTest · scriptModelAt
 *          Every animation is a function of (model, t). Same actions + same `at` values => same pixels.
 *   EDGE   createStage(canvas, opts) owns the GL context, the 2D text rasteriser, the clock, rAF and observers.
 *
 * Failure policy: invalid input throws immediately with a readable message; impossible states throw "bug: …".
 */
(function (root) {
  'use strict';

  const VERSION = '0.1.0';
  const TAU = Math.PI * 2;
  const FADE = 0.9; // seconds every bubble spends fading out before its dieAt

  function bug(msg) { throw new Error('bug: this should never happen — ' + msg); }

  // ───────────────────────────── tiny schema kit ─────────────────────────────
  // TypeBox-flavoured, dependency-free. Each schema carries a description (the "why")
  // and examples (the "what") so the data contract is documented where it is enforced.
  const Type = {
    String: (o) => Object.freeze({ kind: 'string', ...o }),
    Number: (o) => Object.freeze({ kind: 'number', ...o }),
    Integer: (o) => Object.freeze({ kind: 'integer', ...o }),
    Boolean: (o) => Object.freeze({ kind: 'boolean', ...o }),
    Enum: (values, o) => Object.freeze({ kind: 'enum', values, ...o }),
    Literal: (value, o) => Object.freeze({ kind: 'literal', value, ...o }),
    Array: (items, o) => Object.freeze({ kind: 'array', items, ...o }),
    Object: (props, o) => Object.freeze({ kind: 'object', props, ...o }),
    Optional: (s) => Object.freeze({ ...s, optional: true }),
    Nullable: (s) => Object.freeze({ ...s, nullable: true }),
  };
  function partial(objSchema) {
    const props = {};
    for (const k of Object.keys(objSchema.props)) props[k] = Type.Optional(objSchema.props[k]);
    return Type.Object(props, { description: 'Any subset of: ' + objSchema.description });
  }
  function check(schema, v, path) {
    const fail = (why) => { throw new Error(`invalid ${path}: ${why}${schema.description ? ' — ' + schema.description : ''}`); };
    if (v === undefined) { if (schema.optional) return; fail('is required'); }
    if (v === null) { if (schema.nullable) return; fail('must not be null'); }
    switch (schema.kind) {
      case 'string':
        if (typeof v !== 'string') fail('must be a string');
        if (schema.minLength !== undefined && v.length < schema.minLength) fail(`must be at least ${schema.minLength} characters`);
        if (schema.maxLength !== undefined && v.length > schema.maxLength) fail(`must be at most ${schema.maxLength} characters`);
        return;
      case 'number':
      case 'integer':
        if (typeof v !== 'number' || !Number.isFinite(v)) fail('must be a finite number');
        if (schema.kind === 'integer' && !Number.isInteger(v)) fail('must be an integer');
        if (schema.min !== undefined && v < schema.min) fail(`must be ≥ ${schema.min}`);
        if (schema.max !== undefined && v > schema.max) fail(`must be ≤ ${schema.max}`);
        return;
      case 'boolean': if (typeof v !== 'boolean') fail('must be a boolean'); return;
      case 'enum': if (!schema.values.includes(v)) fail(`must be one of ${schema.values.join(', ')} (got ${JSON.stringify(v)})`); return;
      case 'literal': if (v !== schema.value) fail(`must be ${JSON.stringify(schema.value)}`); return;
      case 'array':
        if (!Array.isArray(v)) fail('must be an array');
        if (schema.minItems !== undefined && v.length < schema.minItems) fail(`needs at least ${schema.minItems} items`);
        if (schema.maxItems !== undefined && v.length > schema.maxItems) fail(`allows at most ${schema.maxItems} items`);
        v.forEach((x, i) => check(schema.items, x, `${path}[${i}]`));
        return;
      case 'object': {
        if (typeof v !== 'object' || Array.isArray(v)) fail('must be an object');
        for (const k of Object.keys(v)) if (!(k in schema.props)) fail(`has unknown field "${k}"`);
        for (const k of Object.keys(schema.props)) check(schema.props[k], v[k], `${path}.${k}`);
        return;
      }
      default: bug('unknown schema kind ' + schema.kind);
    }
  }

  // ───────────────────────────── schemas ─────────────────────────────
  const EFFECTS = ['plain', 'whisper', 'shout', 'slam', 'smoke', 'spooky'];
  const Schemas = {};
  Schemas.At = Type.Number({ min: 0, description: 'Stage-clock time in seconds at which the action happened. Must never go backwards between actions; because every animation is a pure function of (model, t), replaying the same actions with the same `at` values reproduces the same frames.', examples: [0, 12.75] });
  Schemas.Level = Type.Nullable(Type.String({ minLength: 1, description: 'Which table: null = the main table, or the id of a maximised room ("r1"). Levels nest — a room maximised inside a maximised room is a deeper level.', examples: [null, 'r1'] }));
  Schemas.SeatId = Type.String({ minLength: 1, description: 'Seat id, assigned by createModel as "s0".."s7" clockwise from the bottom of the circle.', examples: ['s0', 's3'] });
  Schemas.MsgId = Type.String({ minLength: 1, description: 'Message id assigned by reduce as "m1", "m2", … in send order (so scripts can refer to earlier messages deterministically).', examples: ['m1', 'm14'] });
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
  Schemas.CreateModelOptions = Type.Object({
    seats: Type.Integer({ min: 2, max: 8, description: 'Number of participants around the circle.', examples: [6] }),
    seed: Type.Integer({ min: 0, description: 'Seed for every "random" visual choice (tilts, noise offsets, particle spread), so frames are reproducible.', examples: [7] }),
    settings: Type.Optional(partial(Schemas.Settings)),
  }, { description: 'Options for createModel.' });

  const Hex = (description, examples) => Type.String({ minLength: 7, maxLength: 7, description: description + ' Format #rrggbb.', examples });
  const Amount = (description, examples) => Type.Number({ min: 0, max: 1, description: description + ' 0 = least, 1 = most.', examples });
  // Every effect's settings are always present (a theme switched from ocean to balls keeps its ocean settings for later),
  // so a theme is complete whichever effect is chosen. Hosts start from a full default set.
  Schemas.ThemeFx = Type.Object({
    rain: Type.Object({ amount: Amount('How many raindrops (busier chat adds more).', [0.4]), speed: Amount('How fast they fall.', [0.5]) }, { description: 'Backdrop: rain.' }),
    sky: Type.Object({ cover: Amount('How cloudy.', [0.5]), speed: Amount('How fast the clouds drift (busier chat speeds them up).', [0.3]) }, { description: 'Backdrop: drifting clouds.' }),
    sunset: Type.Object({ glow: Amount('How bright the low sun is.', [0.6]) }, { description: 'Backdrop: sunset.' }),
    balls: Type.Object({
      count: Type.Integer({ min: 6, max: 36, description: 'How many balls are in the pool.', examples: [24] }),
      size: Amount('Ball size (about 3–11% of the table across).', [0.5]),
      bounce: Amount('How lively they are: 0 = heavy and damped, 1 = bouncy, keeps rolling.', [0.5]),
      colors: Type.Enum(['rainbow', 'accents', 'tones'], { description: 'rainbow = every hue; accents = the theme\'s three accent colours; tones = shades of the table colour.', examples: ['accents'] }),
    }, { description: 'Circle: a ball pool every message kicks.' }),
    ocean: Type.Object({ waves: Amount('Wave height.', [0.5]), speed: Amount('How fast the water moves.', [0.5]) }, { description: 'Circle: water that ripples with each message.' }),
    smoke: Type.Object({ density: Amount('How thick the smoke is.', [0.5]), speed: Amount('How fast it swirls (busier chat churns it more).', [0.4]) }, { description: 'Circle: smoke swirled by messages.' }),
  }, { description: 'Settings for each effect.' });
  Schemas.ThemeDesign = Type.Object({
    name: Type.String({ minLength: 1, maxLength: 40, description: 'What people call this look in the theme list. Themes are independent of topics: any theme can be used with any topic (or none).', examples: ['Sunset ball pool'] }),
    mood: Type.Enum(['colour', 'rain', 'sky', 'sunset'], { description: 'Ambient backdrop around the table. "colour" is a plain wash of moodColor; rain/sky/sunset animate (rain gets heavier, clouds faster, as the chat gets busier).', examples: ['rain'] }),
    moodColor: Hex('Background colour; tints every mood.', ['#2B3A55']),
    table: Type.Enum(['colour', 'felt', 'wood', 'marble', 'photo', 'balls', 'ocean', 'smoke'], { description: 'What fills the chat circle. colour/felt/wood/marble/photo are still surfaces; balls/ocean/smoke react to the conversation — each message kicks the balls, ripples the water or swirls the smoke from the speaker\'s side, harder for slams and softer for whispers.', examples: ['balls'] }),
    tableColor: Hex('Main colour of the table surface (ball pool floor, water, smoke, felt…).', ['#2F6B4F']),
    image: Type.Nullable(Type.String({ minLength: 1, description: 'Id of an image registered with stage.setImage(); required when table is "photo", otherwise null.', examples: ['img1'] })),
    accents: Type.Array(Hex('An accent colour.', ['#F07167']), { minItems: 3, maxItems: 3, description: 'Three accent colours that effects can draw from — the ball pool uses them when its colours are set to "accents". Part of the theme\'s colours, separate from its effects.', examples: [['#F07167', '#5BC0EB', '#F7D94C']] }),
    fx: Schemas.ThemeFx,
  }, { description: 'A named look for the room: its colours (background, table, accents) and its effects (the backdrop around the table and what fills the chat circle), with per-effect settings.' });
  const ActionSchemas = {
    addSeat: Type.Object({
      type: Type.Literal('addSeat'), at: Schemas.At,
      name: Type.String({ minLength: 1, maxLength: 16, description: 'Display name; must be unique in the room (case-insensitive).', examples: ['Iris'] }),
    }, { description: 'A new participant joins; everyone slides round the ring to make space. Up to 12 seats.' }),
    addTopic: Type.Object({
      type: Type.Literal('addTopic'), at: Schemas.At,
      title: Type.String({ minLength: 1, maxLength: 80, description: 'What the conversation is about; shown at the centre of the table and heading the chat history. Hosts may create one straight from a message, so it can be a sentence.', examples: ['Friday lunch'] }),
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
      topic: Type.String({ minLength: 1, description: 'The topic it is an outcome of (usually the current one).', examples: ['t1'] }),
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
      text: Type.String({ minLength: 1, maxLength: 280, description: 'What was said. A URL turns the bubble into a link card; "/poll Question | A | B" makes a poll; 1–3 emoji alone render as a bare bouncing emoji with a burst.', examples: ['did you hear that? 👻', '/poll Lunch? | Ramen | Tacos'] }),
      effect: Schemas.Effect, target: Schemas.Target, look: Schemas.Look,
      volume: Type.Number({ min: 0, max: 1, description: 'How loudly it was said. Scales the bubble (0 → 70%, 0.5 → 100%, 1 → 130%) and, above 0.5, pushes it further from the speaker into the circle — up to about a third of the way to the far side at 1. Below 0.5 the bubble stays tucked by the speaker.', examples: [0.5, 0.9] }),
    }, { description: 'A participant speaks.' }),
    vote: Type.Object({
      type: Type.Literal('vote'), at: Schemas.At, seat: Schemas.SeatId, msg: Schemas.MsgId,
      option: Type.Integer({ min: 0, max: 3, description: 'Zero-based option index. A seat voting again moves its vote.', examples: [0] }),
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
    }, { description: 'Start, change or end (members: null) an ad-hoc breakout room at one level (the main table or a maximised room). Starting one creates a room ("r1", "r2"…) whose messages are tagged with it. Every member must currently be at that level.' }),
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
    const s = ActionSchemas[a.type];
    if (!s) throw new Error(`invalid action: unknown type ${JSON.stringify(a.type)} (expected ${Object.keys(ActionSchemas).join(', ')})`);
    check(s, a, `action(${a.type})`);
  }

  // ───────────────────────────── constants ─────────────────────────────
  const SEAT_NAMES = ['Ada', 'Bo', 'Cam', 'Dee', 'Eli', 'Fen', 'Gus', 'Hal'];
  const SEAT_COLORS = ['#F2A65A', '#5BC0EB', '#9BC53D', '#F07167', '#C79BF2', '#F7D94C', '#4FD1A5', '#F28AB2', '#8FB8FF', '#E8A0FF', '#B5E36B', '#FFB88A'];
  const MAX_SEATS = SEAT_COLORS.length;
  // Topic design vocabularies. Order matters: the index is the shader's id.
  const MOODS = ['colour', 'rain', 'sky', 'sunset'];
  const TABLES = ['colour', 'felt', 'wood', 'marble', 'photo', 'balls', 'ocean', 'smoke'];
  const REACTIVE_TABLES = ['balls', 'ocean', 'smoke'];
  const DEFAULT_SETTINGS = Object.freeze({ stacking: 'push', expiry: 'timer', ttlScale: 1, replyKeepsAlive: true });
  const EFFECT_ID = { plain: 0, whisper: 1, shout: 2, slam: 3, smoke: 4, spooky: 5 };
  const KIND_ID = { text: 0, emoji: 1, link: 2, poll: 2 };
  // Text looks. Fonts are Google Fonts the host page must load; `scale` evens out their visual size.
  const LOOK_FONTS = Object.freeze({
    terminal: { name: 'Terminal', family: '"VT323", ui-monospace, monospace', scale: 1.25 },
    typewriter: { name: 'Typewriter', family: '"Special Elite", "Courier New", monospace', scale: 0.95 },
    script: { name: 'Script', family: '"Caveat", "Comic Sans MS", cursive', scale: 1.2 },
    calligraphy: { name: 'Calligraphy', family: '"Great Vibes", "Apple Chancery", cursive', scale: 1.3 },
    serif: { name: 'Serif', family: '"Playfair Display", Georgia, serif', scale: 1.0 },
  });
  // Each colour has a shade for light bubbles (plain/shout/slam) and one for dark bubbles, so text stays readable.
  const LOOK_COLORS = Object.freeze({
    ember: { name: 'Ember', onLight: '#B23A12', onDark: '#FF9A6B', swatch: '#F0703F' },
    gold: { name: 'Gold', onLight: '#8A5B00', onDark: '#FFD36B', swatch: '#F5B83D' },
    mint: { name: 'Mint', onLight: '#0B7A55', onDark: '#7BE8BE', swatch: '#3CC995' },
    sky: { name: 'Sky', onLight: '#1259A8', onDark: '#8CCBFF', swatch: '#4BA3F2' },
    violet: { name: 'Violet', onLight: '#6532B8', onDark: '#C9A6FF', swatch: '#9C6BF0' },
    rose: { name: 'Rose', onLight: '#AD1F5B', onDark: '#FF9CC4', swatch: '#EE5C96' },
  });

  // ───────────────────────────── small math ─────────────────────────────
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const clamp01 = (x) => clamp(x, 0, 1);
  const lerp = (a, b, k) => a + (b - a) * k;
  const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
  const easeInCubic = (x) => x * x * x;
  const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const easeOutBack = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
  const easeOutElastic = (x) => (x === 0 ? 0 : x === 1 ? 1 : Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * (TAU / 3)) + 1);
  function hash01(a, b) { // deterministic [0,1)
    let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul((b | 0) + 0x165667b1, 0x85ebca6b)) >>> 0;
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0; h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  const norm = (x, y) => { const l = Math.hypot(x, y); return l > 1e-6 ? { x: x / l, y: y / l } : null; };
  const rotate = (x, y, a) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
  function hexRgb(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) bug('colour must be #rrggbb, got ' + hex);
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  function rgba(hex, a) { const [r, g, b] = hexRgb(hex); return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a})`; }

  // ───────────────────────────── text parsing ─────────────────────────────
  function graphemes(s) {
    if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') throw new Error('this browser lacks Intl.Segmenter, which the chat engine needs to split emoji correctly');
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment);
  }
  const URL_RE = /\bhttps?:\/\/[^\s<>"]+/i;
  const EMOJI_ONLY_RE = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|️|‍|\s)+$/u;
  function titleFromUrl(u, domain) {
    const segs = u.pathname.split('/').filter((s) => s.length > 0);
    if (segs.length === 0) return domain;
    const last = decodeURIComponent(segs[segs.length - 1]).replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[-_+]+/g, ' ').trim();
    if (!last) return domain;
    return last.charAt(0).toUpperCase() + last.slice(1);
  }
  /** Pure. Classifies raw text into text | emoji | link | poll. Throws on malformed commands. */
  function parseMessage(raw) {
    const text = raw.trim();
    if (!text) throw new Error('message is empty');
    if (/^\/poll\b/i.test(text)) {
      const parts = text.slice(5).split('|').map((s) => s.trim());
      if (parts.length < 3) throw new Error('a poll needs a question and at least two options, e.g. "/poll Lunch? | Ramen | Tacos"');
      if (parts.length > 5) throw new Error('polls take at most 4 options');
      parts.forEach((p, i) => { if (!p) throw new Error(i === 0 ? 'the poll question is empty' : `poll option ${i} is empty`); });
      return Object.freeze({ kind: 'poll', text: '', link: null, poll: Object.freeze({ question: parts[0], options: Object.freeze(parts.slice(1)) }) });
    }
    if (text.startsWith('/')) throw new Error(`unknown command ${text.split(/\s/)[0]} — the only command is /poll`);
    const m = URL_RE.exec(text);
    if (m) {
      let u;
      try { u = new URL(m[0]); } catch (e) { throw new Error(`"${m[0]}" is not a valid link`); }
      const domain = u.hostname.replace(/^www\./, '');
      return Object.freeze({ kind: 'link', text: text.replace(m[0], '').replace(/\s+/g, ' ').trim(), poll: null, link: Object.freeze({ url: m[0], domain, title: titleFromUrl(u, domain) }) });
    }
    if (EMOJI_ONLY_RE.test(text)) {
      const g = graphemes(text.replace(/\s+/g, ''));
      if (g.length >= 1 && g.length <= 3) return Object.freeze({ kind: 'emoji', text: g.join(''), link: null, poll: null });
    }
    return Object.freeze({ kind: 'text', text, link: null, poll: null });
  }
  /** Pure. Picks a delivery style from what was typed. */
  function inferEffect(parsed) {
    if (parsed.kind !== 'text') return 'plain';
    const t = parsed.text;
    if (/👻|🎃|💀|🦇|🕸/u.test(t)) return 'spooky';
    if (/💨/u.test(t) || t.startsWith('~')) return 'smoke';
    const letters = t.replace(/[^\p{L}]/gu, '');
    const upper = letters.replace(/[^\p{Lu}]/gu, '');
    const caps = letters.length >= 3 && upper.length / letters.length > 0.8;
    if (caps && /(!{2,}|\.)$/.test(t)) return 'slam';
    if (caps) return 'shout';
    if (/^\(.*\)$/s.test(t)) return 'whisper';
    if (/(\.\.\.|…)$/.test(t) && letters === letters.toLowerCase()) return 'whisper';
    return 'plain';
  }

  // ───────────────────────────── model + reduce ─────────────────────────────
  function createModel(opts) {
    check(Schemas.CreateModelOptions, opts, 'createModel options');
    const seats = Object.freeze(Array.from({ length: opts.seats }, (_, i) => Object.freeze({ id: 's' + i, index: i, name: SEAT_NAMES[i], color: SEAT_COLORS[i] })));
    return Object.freeze({
      v: 1, seed: opts.seed, seats,
      settings: Object.freeze({ ...DEFAULT_SETTINGS, ...(opts.settings === undefined ? {} : opts.settings) }),
      seq: 0, lastAt: 0,
      messages: Object.freeze([]), pins: Object.freeze([]),
      votes: Object.freeze({}), reactions: Object.freeze({}),
      clearedAt: null, caption: null,
      // Per-level state, keyed 'main' or a room id: each table has its own breakout and its own seat moves.
      // Read it through levelView(model, level), which projects a level into the flat shape layout draws.
      levels: Object.freeze({ main: emptyLevel(0) }),
      zoomLog: Object.freeze([]), // { dir: in|out, room, closed: [room ids], at } — drives the maximise/leave animation
      anonSeats: Object.freeze([]), anonAll: false,
      // ring changes animate from the previous seat count
      seatsChange: Object.freeze({ at: 0, prevCount: opts.seats }),
      topics: Object.freeze([]), topicLog: Object.freeze([]),
      themes: Object.freeze([]), themeLog: Object.freeze([]),
      // each topic's outcomes (durable, never pruned): { id, topic, at, msg: snapshot, room, poll: { counts, total } | null }
      outcomes: Object.freeze([]),
      closed: Object.freeze([]), // closed polls: { msg, at }
      record: Object.freeze({ on: false, at: 0 }), recordLog: Object.freeze([]),
      // durable (never pruned): what was said on the record, and everything ever pinned
      history: Object.freeze([]), pinArchive: Object.freeze([]),
      // breakout rooms, kept after they end so history can show their threads
      rooms: Object.freeze([]),
      emotes: Object.freeze([]), // recent personal effects; pruned once they are long over
      holds: Object.freeze([]), // { msg, at, until|null }
      ratings: Object.freeze({}), // msgId → [{ seat, dir, at }] (latest per seat counts)
      shots: Object.freeze([]), // slingshot projectiles (recent only)
      msgFx: Object.freeze([]), // what shots did to bubbles: { msg, kind: frozen|burn|bomb, at (impact time) }
    });
  }
  const FREEZE_S = 4; // how long a snowballed bubble stays iced
  const FIREWORK = [[1, 0.42, 0.42], [1, 0.8, 0.3], [0.45, 0.85, 1], [0.7, 1, 0.45], [0.95, 0.55, 1], [1, 0.6, 0.85]];
  const SEAT_HIT = Object.freeze({ upvote: 'bounce', downvote: 'shrink', snowball: 'freeze', fire: 'fire', bomb: 'blowup' });
  const activeHold = (model, id, t) => model.holds.find((h) => h.msg === id && h.at <= t && (h.until === null || h.until > t)) || null;
  /** Pure. A bubble's vote score at time t (each seat's latest vote at or before t). */
  function scoreAt(model, id, t) {
    const rs = model.ratings[id] === undefined ? [] : model.ratings[id];
    const last = new Map();
    for (const r of rs) if (r.at <= t) last.set(r.seat, r.dir);
    let s = 0;
    for (const d of last.values()) s += d;
    return s;
  }
  const scoreScale = (score) => clamp(1 + 0.14 * score, 0.55, 1.9);
  const EMOTE_DUR = Object.freeze({ fire: 3.5, shudder: 1.6, bounce: 2.2, blowup: 2.4, inflate: 3, shrink: 3, blush: 3, freeze: 3.2 });
  function roomOf(model, id) { const r = model.rooms.find((x) => x.id === id); if (!r) throw new Error(`no room "${id}"`); return r; }
  // Room lifecycle log entries: start | members (membership changed) | open (maximised) | close (left) | end.
  function roomEvent(kind, at, members) { return Object.freeze({ kind, at, members: Object.freeze([...members]) }); }
  function withLog(r, ev) { return Object.freeze({ ...r, log: Object.freeze([...r.log, ev]) }); }
  /**
   * Pure. Every room ever started, as a timeline: when it ran, when it was maximised, who was in it, and its
   * lifecycle as readable events (joins and leaves are diffed from membership changes). Rooms are tracked whether or
   * not the chat is on the record, and private rooms included — privacy hides their chat, not that they happened.
   * end: null while still running. depth: 0 for rooms started at the main table, +1 per nesting.
   */
  function roomTimeline(model) {
    const depthOf = (r) => (r.parent === null ? 0 : 1 + depthOf(roomOf(model, r.parent)));
    return model.rooms.map((r) => {
      const events = [];
      const opened = [];
      let prev = [];
      for (const ev of r.log) {
        if (ev.kind === 'start') events.push({ at: ev.at, kind: 'start', seats: ev.members });
        else if (ev.kind === 'members') {
          const joined = ev.members.filter((id) => !prev.includes(id)), left = prev.filter((id) => !ev.members.includes(id));
          if (joined.length) events.push({ at: ev.at, kind: 'join', seats: Object.freeze(joined) });
          if (left.length) events.push({ at: ev.at, kind: 'leave', seats: Object.freeze(left) });
        } else if (ev.kind === 'open') { events.push({ at: ev.at, kind: 'open', seats: ev.members }); opened.push({ from: ev.at, to: null }); }
        else if (ev.kind === 'close') {
          events.push({ at: ev.at, kind: 'close', seats: ev.members });
          const o = opened[opened.length - 1];
          if (o === undefined || o.to !== null) bug('room closed without being opened: ' + r.id);
          o.to = ev.at;
        } else if (ev.kind === 'end') events.push({ at: ev.at, kind: 'end', seats: ev.members });
        else bug('room log kind ' + ev.kind);
        prev = ev.members;
      }
      const everyone = [];
      for (const ev of r.log) for (const id of ev.members) if (!everyone.includes(id)) everyone.push(id);
      return Object.freeze({
        id: r.id, name: r.name, private: r.private, parent: r.parent, depth: depthOf(r),
        start: r.startedAt, end: r.endedAt, members: r.members, everyone: Object.freeze(everyone),
        opened: Object.freeze(opened.map((o) => Object.freeze(o))), events: Object.freeze(events.map((e) => Object.freeze(e))),
      });
    });
  }
  function emptyLevel(at) { return Object.freeze({ breakout: Object.freeze({ members: null, prev: null, at }), activeRoom: null, seatMoves: Object.freeze({}) }); }
  const levelKey = (level) => (level === null ? 'main' : level);
  const openRooms = (model) => new Set(model.rooms.filter((r) => r.open).map((r) => r.id));
  function levelState(model, key) { const l = model.levels[key]; if (l === undefined) bug('no level state for ' + key); return l; }
  /** Pure. Which table `seat` sits at: 'main' or the id of the innermost maximised room it belongs to (given the open set). */
  function levelOfSeat(model, seat, open) {
    seatOf(model, seat);
    let key = 'main';
    for (;;) {
      const parent = key === 'main' ? null : key;
      const inner = model.rooms.find((r) => open.has(r.id) && r.parent === parent && r.members.includes(seat));
      if (inner === undefined) return key;
      key = inner.id;
    }
  }
  /** Pure. The table a room's chat shows at: the room itself if maximised, else wherever its parent shows. */
  function levelOfRoom(model, room, open) {
    if (room === null) return 'main';
    const r = roomOf(model, room);
    return open.has(r.id) ? r.id : levelOfRoom(model, r.parent, open);
  }
  /** Pure. Room ids from the main table down to `key` (excluding 'main'): the breadcrumb trail. */
  function levelPath(model, key) {
    const out = [];
    for (let k = key; k !== 'main'; k = levelKey(roomOf(model, k).parent)) out.unshift(k);
    return out;
  }
  /** Pure. The room a message from `seat` belongs to right now (null = the main table). */
  function roomForSeat(model, seat) {
    const open = openRooms(model);
    const key = levelOfSeat(model, seat, open);
    const lv = levelState(model, key);
    if (lv.activeRoom !== null && !open.has(lv.activeRoom) && roomOf(model, lv.activeRoom).members.includes(seat)) return lv.activeRoom;
    return key === 'main' ? null : key;
  }
  /** Pure. The current topic id (or null) at the end of the model. */
  function currentTopic(model) { const l = model.topicLog; return l.length === 0 ? null : l[l.length - 1].topic; }
  /** Pure. The current theme id (or null) at the end of the model. */
  function currentTheme(model) { const l = model.themeLog; return l.length === 0 ? null : l[l.length - 1].theme; }
  /** Pure. Validates a theme design beyond its schema and returns it frozen (deeply). */
  function themeDesign(d) {
    if (d.table === 'photo' && d.image === null) throw new Error('a photo table needs an image');
    if (d.table !== 'photo' && d.image !== null) throw new Error('only a photo table takes an image');
    for (const c of [d.moodColor, d.tableColor, ...d.accents]) if (!/^#[0-9a-f]{6}$/i.test(c)) throw new Error('theme colours must be #rrggbb (got ' + c + ')');
    const name = d.name.trim();
    if (!name) throw new Error('a theme needs a name');
    const fx = Object.freeze(Object.fromEntries(Object.entries(d.fx).map(([k, v]) => [k, Object.freeze({ ...v })])));
    return Object.freeze({ ...d, name, accents: Object.freeze([...d.accents]), fx });
  }
  function themeOf(model, id) { const th = model.themes.find((x) => x.id === id); if (!th) throw new Error(`no theme "${id}"`); return th; }
  // Pure: what was current at time `at` in a log of { at, [key] } entries (null before the first).
  function logAt(log, key, at) { let v = null; for (const e of log) { if (e.at > at) break; v = e[key]; } return v; }
  function topicOf(model, id) { const tp = model.topics.find((x) => x.id === id); if (!tp) throw new Error(`no topic "${id}"`); return tp; }
  function snapshotMsg(m) {
    return Object.freeze({ id: m.id, at: m.at, seat: m.seat, anon: m.anon, kind: m.kind, text: m.text, effect: m.effect, look: m.look, link: m.link, poll: m.poll });
  }
  /** Pure. Would a message sent by `seat` right now be anonymous? */
  function isAnon(model, seat) { return model.anonAll || model.anonSeats.includes(seat); }
  const ANON_COLOR = '#9A9AA8';
  const DIM = 0.2; // opacity of everything outside an active breakout
  function seatOf(model, id) { const s = model.seats.find((x) => x.id === id); if (!s) throw new Error(`no seat "${id}" (this room has ${model.seats.map((x) => x.id).join(', ')})`); return s; }
  function msgOf(model, id) { const m = model.messages.find((x) => x.id === id); if (!m) throw new Error(`message "${id}" is no longer on stage`); return m; }
  const activePin = (model, id) => model.pins.find((p) => p.msg === id && p.until === null) || null;

  function baseTtl(m) {
    if (m.kind === 'poll') return 24;
    if (m.kind === 'link') return 18;
    if (m.kind === 'emoji') return 4.5;
    const k = { plain: 1, whisper: 1, shout: 1, slam: 0.85, smoke: 1.2, spooky: 1.2 }[m.effect];
    if (k === undefined) bug('no ttl factor for effect ' + m.effect);
    return clamp(3.5 + m.text.length * 0.06, 4.5, 12) * k;
  }

  const livesMemo = new WeakMap();
  /** Pure (memoised by model identity). id → { dieAt, cause } where cause ∈ timer|next|replace|release|clear|closed|thaw|burn|bomb|none. */
  function livesOf(model) {
    const hit = livesMemo.get(model);
    if (hit) return hit;
    const ms = model.messages;
    const out = new Map();
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i], s = m.settings;
      let die = Infinity, cause = 'none';
      if (s.expiry === 'timer' || s.expiry === 'both') { die = m.at + baseTtl(m) * s.ttlScale; cause = 'timer'; }
      if (s.expiry === 'next-speaker' || s.expiry === 'both') {
        // An anonymous message always counts as "someone else", so a bubble that refuses to fade can't reveal its sender.
        const nx = ms.find((o, j) => j > i && o.level === m.level && (o.seat !== m.seat || o.anon || m.anon)); // only someone at the same table
        if (nx) { const d = Math.max(nx.at, m.at + 1.5) + FADE; if (d < die) { die = d; cause = 'next'; } }
      }
      if (s.replyKeepsAlive) {
        for (let j = i + 1; j < ms.length; j++) {
          const o = ms[j];
          if (o.target && o.target.kind === 'msg' && o.target.id === m.id) die = Math.max(die, o.at + 2.5 + FADE);
        }
      }
      // Replace-stacking would link two messages to one sender, so it never involves anonymous messages.
      const nxSame = m.anon ? undefined : ms.find((o, j) => j > i && o.seat === m.seat && !o.anon && o.level === m.level);
      if (nxSame && nxSame.settings.stacking === 'replace') { const d = nxSame.at + FADE; if (d < die) { die = d; cause = 'replace'; } }
      // a hold keeps a bubble alive; once released it lingers ~1.5 s, then fades (pins are bookmarks: they keep nothing alive)
      const keepers = model.holds.filter((h) => h.msg === m.id);
      if (keepers.some((p) => p.until === null)) { die = Infinity; cause = 'none'; }
      else if (keepers.length > 0) { const u = Math.max(...keepers.map((p) => p.until)) + 2.4; if (u > die) { die = u; cause = 'release'; } }
      if (model.clearedAt !== null && m.at <= model.clearedAt) { const d = model.clearedAt + FADE; if (d < die) { die = d; cause = 'clear'; } }
      // a closed poll fades now — even pinned or held
      const cl = model.closed.find((c) => c.msg === m.id);
      if (cl !== undefined) { const d = cl.at + FADE; if (d < die) { die = d; cause = 'closed'; } }
      // slingshot hits: a snowball keeps it alive while iced; fire and bombs destroy it — even pinned or held
      for (const f of model.msgFx) {
        if (f.msg !== m.id) continue;
        if (f.kind === 'frozen') { if (die !== Infinity && f.at + FREEZE_S + FADE > die) { die = f.at + FREEZE_S + FADE; cause = 'thaw'; } }
        else { const d = f.at + 1.1; if (d < die) { die = d; cause = f.kind; } }
      }
      out.set(m.id, Object.freeze({ dieAt: die, cause }));
    }
    livesMemo.set(model, out);
    return out;
  }

  function prune(model, at) {
    const lives = livesOf(model);
    const keep = model.messages.filter((m) => lives.get(m.id).dieAt > at - 8);
    if (keep.length === model.messages.length) return model;
    const ids = new Set(keep.map((m) => m.id));
    const pick = (obj) => Object.freeze(Object.fromEntries(Object.entries(obj).filter(([k]) => ids.has(k))));
    return Object.freeze({ ...model, messages: Object.freeze(keep), pins: model.pins /* bookmarks outlive their bubbles */, holds: Object.freeze(model.holds.filter((h) => ids.has(h.msg))), msgFx: Object.freeze(model.msgFx.filter((f) => ids.has(f.msg))), closed: Object.freeze(model.closed.filter((c) => ids.has(c.msg))), votes: pick(model.votes), reactions: pick(model.reactions), ratings: pick(model.ratings) });
  }

  /** Pure reducer. Returns a new frozen model or throws a user-readable Error. */
  function reduce(model, action) {
    checkAction(action);
    if (action.at < model.lastAt) throw new Error(`action at ${action.at.toFixed(3)} s is earlier than the previous one (${model.lastAt.toFixed(3)} s); stage time must not go backwards`);
    const base = { ...model, lastAt: action.at };
    switch (action.type) {
      case 'say': {
        seatOf(model, action.seat);
        const parsed = parseMessage(action.text);
        if (parsed.kind !== 'text' && action.effect !== 'auto' && action.effect !== 'plain') {
          throw new Error(`the ${action.effect} effect works on text messages; this one is a ${parsed.kind} — switch the effect to Auto`);
        }
        if (action.look !== null && (parsed.kind === 'poll' || parsed.kind === 'emoji')) {
          throw new Error(`fonts, colours and bold/italic/strike apply to written messages; this one is ${parsed.kind === 'poll' ? 'a poll' : 'emoji only'} — reset the text look first`);
        }
        const target = action.target === undefined ? null : action.target;
        const open = openRooms(model);
        const here = levelOfSeat(model, action.seat, open);
        if (target !== null) {
          if (target.kind === 'seat') {
            seatOf(model, target.id); if (target.id === action.seat) throw new Error('a seat cannot direct a message at itself');
            if (levelOfSeat(model, target.id, open) !== here) throw new Error(`${seatOf(model, target.id).name} is at another table right now`);
          } else if (target.kind === 'msg') {
            const tm = msgOf(model, target.id);
            if (levelOfRoom(model, tm.room, open) !== here) throw new Error('that bubble is at another table');
            if (!(livesOf(model).get(tm.id).dieAt > action.at)) throw new Error('that bubble has already faded — pick something still on stage');
          } else bug('target kind ' + target.kind);
        }
        const seq = model.seq + 1;
        const msg = Object.freeze({
          id: 'm' + seq, seat: action.seat, at: action.at,
          kind: parsed.kind, text: parsed.text, link: parsed.link, poll: parsed.poll,
          effect: action.effect === 'auto' ? inferEffect(parsed) : action.effect,
          target: target === null ? null : Object.freeze({ ...target }),
          look: action.look === null ? null : Object.freeze({ ...action.look }),
          anon: isAnon(model, action.seat), // snapshotted: switching anonymity off later never unmasks this
          room: roomForSeat(model, action.seat),
          level: here, // the table it was said at (snapshotted): "next speaker" fading only counts the same table
          volume: action.volume,
          settings: model.settings,
          seed: Math.floor(hash01(model.seed, seq) * 1e6),
        });
        // Private-room chat is never written to history (not merely hidden), so making the room public later can't expose it.
        const keep = model.record.on && (msg.room === null || !roomOf(model, msg.room).private);
        const history = keep
          ? Object.freeze([...model.history, Object.freeze({ ...snapshotMsg(msg), topic: currentTopic(model), theme: currentTheme(model), room: msg.room })])
          : model.history;
        return prune(Object.freeze({ ...base, seq, history, messages: Object.freeze([...model.messages, msg]) }), action.at);
      }
      case 'vote': {
        seatOf(model, action.seat);
        const m = msgOf(model, action.msg);
        if (m.kind !== 'poll') throw new Error('only polls can be voted on');
        if (model.closed.some((c) => c.msg === m.id)) throw new Error('that poll is closed');
        if (action.option >= m.poll.options.length) throw new Error(`this poll has ${m.poll.options.length} options; got option ${action.option}`);
        const prev = model.votes[m.id] === undefined ? [] : model.votes[m.id];
        const next = Object.freeze([...prev.filter((v) => v.seat !== action.seat), Object.freeze({ seat: action.seat, option: action.option, at: action.at })]);
        return Object.freeze({ ...base, votes: Object.freeze({ ...model.votes, [m.id]: next }) });
      }
      case 'react': {
        seatOf(model, action.seat);
        const m = msgOf(model, action.msg);
        const g = graphemes(action.emoji.trim());
        if (g.length !== 1 || !EMOJI_ONLY_RE.test(g[0])) throw new Error('a reaction must be a single emoji');
        const prev = model.reactions[m.id] === undefined ? [] : model.reactions[m.id];
        return Object.freeze({ ...base, reactions: Object.freeze({ ...model.reactions, [m.id]: Object.freeze([...prev, Object.freeze({ seat: action.seat, emoji: g[0], at: action.at })]) }) });
      }
      case 'pin': {
        const m = msgOf(model, action.msg);
        if (activePin(model, m.id)) throw new Error('that bubble is already pinned');
        if (!(livesOf(model).get(m.id).dieAt - FADE > action.at)) throw new Error('that bubble is already fading and cannot be pinned');
        // the archive keeps what was said (and the topic it was said in) for the pinned list, after the bubble has gone
        const archived = model.pinArchive.some((a) => a.id === m.id);
        const pinArchive = archived ? model.pinArchive : Object.freeze([...model.pinArchive, Object.freeze({ ...snapshotMsg(m), topic: logAt(model.topicLog, 'topic', m.at), room: m.room, pinnedAt: action.at })]);
        return Object.freeze({ ...base, pinArchive, pins: Object.freeze([...model.pins, Object.freeze({ msg: m.id, at: action.at, until: null })]) });
      }
      case 'unpin': { // works after the bubble has gone too: the pin outlives it
        const p = activePin(model, action.msg);
        if (!p) throw new Error('that bubble is not pinned');
        return Object.freeze({ ...base, pins: Object.freeze(model.pins.map((x) => (x === p ? Object.freeze({ ...x, until: action.at }) : x))) });
      }
      case 'settings':
        return Object.freeze({ ...base, settings: Object.freeze({ ...model.settings, ...action.settings }) });
      case 'clear':
        return Object.freeze({
          ...base, clearedAt: action.at,
          holds: Object.freeze(model.holds.map((h) => (h.until === null ? Object.freeze({ ...h, until: action.at }) : h))),
        });
      case 'moveSeat': {
        const key = levelOfSeat(model, action.seat, openRooms(model));
        const lv = levelState(model, key);
        const prev = lv.seatMoves[action.seat];
        const from = prev === undefined ? null : prev.to;
        const mv = Object.freeze({ from, to: action.to === null ? null : Object.freeze({ x: action.to.x, y: action.to.y }), at: action.at, instant: action.instant });
        return Object.freeze({ ...base, levels: Object.freeze({ ...model.levels, [key]: Object.freeze({ ...lv, seatMoves: Object.freeze({ ...lv.seatMoves, [action.seat]: mv }) }) }) });
      }
      case 'breakout': {
        const open = openRooms(model);
        const key = levelKey(action.level);
        if (key !== 'main' && !open.has(roomOf(model, key).id)) throw new Error(`room "${key}" is not open, so it cannot hold a breakout`);
        const lv = levelState(model, key);
        if (lv.activeRoom !== null && open.has(lv.activeRoom)) throw new Error(`${roomOf(model, lv.activeRoom).name} is maximised from this table — leave it before starting, changing or ending a breakout here`);
        if (action.members !== null) {
          action.members.forEach((id) => { if (levelOfSeat(model, id, open) !== key) throw new Error(`${seatOf(model, id).name} is at another table, so cannot join this breakout`); });
          if (new Set(action.members).size !== action.members.length) throw new Error('a breakout lists a seat twice');
        }
        const members = action.members === null ? null : Object.freeze([...action.members]);
        const starting = members !== null && lv.activeRoom === null;
        if (starting && action.room === null) throw new Error('starting a breakout needs room details (name and privacy)');
        if (!starting && action.room !== null) throw new Error('room details are only given when a breakout starts — use roomSettings to change them');
        let rooms = model.rooms, activeRoom = lv.activeRoom;
        if (starting) {
          const name = action.room.name.trim();
          if (!name) throw new Error('a room needs a name');
          const room = Object.freeze({ id: 'r' + (rooms.length + 1), name, private: action.room.private, members, parent: action.level, open: false, startedAt: action.at, endedAt: null, log: Object.freeze([roomEvent('start', action.at, members)]) });
          rooms = Object.freeze([...rooms, room]); activeRoom = room.id;
        } else if (members !== null) {
          rooms = Object.freeze(rooms.map((r) => (r.id === activeRoom ? withLog({ ...r, members }, roomEvent('members', action.at, members)) : r)));
        } else if (activeRoom !== null) {
          // Ending a room ends every room still running inside it (a sub-room can't outlive its parent).
          const doomed = new Set([activeRoom]);
          for (let grew = true; grew;) { grew = false; for (const x of rooms) if (x.endedAt === null && x.parent !== null && doomed.has(x.parent) && !doomed.has(x.id)) { doomed.add(x.id); grew = true; } }
          rooms = Object.freeze(rooms.map((r) => (doomed.has(r.id) && r.endedAt === null ? withLog({ ...r, endedAt: action.at }, roomEvent('end', action.at, r.members)) : r)));
          activeRoom = null;
          let levels = model.levels;
          for (const id of doomed) {
            if (levels[id] === undefined) continue; // never maximised, so it has no table of its own
            const inner = levels[id];
            if (inner.activeRoom !== null && doomed.has(inner.activeRoom)) levels = { ...levels, [id]: Object.freeze({ ...inner, activeRoom: null, breakout: Object.freeze({ members: null, prev: inner.breakout.members, at: action.at }) }) };
          }
          const nextLv = Object.freeze({ ...lv, activeRoom, breakout: Object.freeze({ members, prev: lv.breakout.members, at: action.at }) });
          return Object.freeze({ ...base, rooms, levels: Object.freeze({ ...levels, [key]: nextLv }) });
        }
        const nextLv = Object.freeze({ ...lv, activeRoom, breakout: Object.freeze({ members, prev: lv.breakout.members, at: action.at }) });
        return Object.freeze({ ...base, rooms, levels: Object.freeze({ ...model.levels, [key]: nextLv }) });
      }
      case 'maximise': {
        const r = roomOf(model, action.room);
        const open = openRooms(model);
        if (open.has(r.id)) throw new Error(`${r.name} is already maximised`);
        const parentKey = levelKey(r.parent);
        if (parentKey !== 'main' && !open.has(parentKey)) throw new Error(`${r.name} sits inside a room that is not open`);
        if (levelState(model, parentKey).activeRoom !== r.id) throw new Error(`${r.name} is not the running breakout at its table`);
        if (r.members.length < 2) throw new Error('a room needs at least two people to maximise');
        const levels = model.levels[r.id] === undefined ? Object.freeze({ ...model.levels, [r.id]: emptyLevel(action.at) }) : model.levels;
        return Object.freeze({
          ...base, levels,
          rooms: Object.freeze(model.rooms.map((x) => (x.id === r.id ? withLog({ ...x, open: true }, roomEvent('open', action.at, x.members)) : x))),
          zoomLog: Object.freeze([...model.zoomLog.slice(-15), Object.freeze({ dir: 'in', room: r.id, closed: Object.freeze([]), at: action.at })]),
        });
      }
      case 'leave': {
        const r = roomOf(model, action.room);
        const open = openRooms(model);
        if (!open.has(r.id)) throw new Error(`${r.name} is not maximised`);
        const under = (x) => x.parent !== null && (x.parent === r.id || under(roomOf(model, x.parent)));
        const closed = model.rooms.filter((x) => open.has(x.id) && (x.id === r.id || under(x))).map((x) => x.id);
        return Object.freeze({
          ...base,
          rooms: Object.freeze(model.rooms.map((x) => (closed.includes(x.id) ? withLog({ ...x, open: false }, roomEvent('close', action.at, x.members)) : x))),
          zoomLog: Object.freeze([...model.zoomLog.slice(-15), Object.freeze({ dir: 'out', room: r.id, closed: Object.freeze(closed), at: action.at })]),
        });
      }
      case 'hold': {
        const m = msgOf(model, action.msg);
        const cur = model.holds.find((h) => h.msg === m.id && h.until === null) || null;
        if (action.on) {
          if (cur) throw new Error('that bubble is already held');
          if (!(livesOf(model).get(m.id).dieAt - FADE > action.at)) throw new Error('that bubble is already fading and cannot be held');
          return Object.freeze({ ...base, holds: Object.freeze([...model.holds, Object.freeze({ msg: m.id, at: action.at, until: null })]) });
        }
        if (!cur) throw new Error('that bubble is not held');
        return Object.freeze({ ...base, holds: Object.freeze(model.holds.map((h) => (h === cur ? Object.freeze({ ...h, until: action.at }) : h))) });
      }
      case 'rate': {
        seatOf(model, action.seat);
        const m = msgOf(model, action.msg);
        const prev = model.ratings[m.id] === undefined ? [] : model.ratings[m.id];
        return Object.freeze({ ...base, ratings: Object.freeze({ ...model.ratings, [m.id]: Object.freeze([...prev, Object.freeze({ seat: action.seat, dir: action.dir, at: action.at })]) }) });
      }
      case 'launch': {
        const open = openRooms(model);
        const here = levelOfSeat(model, action.seat, open);
        const T = action.at + action.flight; // when it lands
        const tg = action.target;
        let next = { ...base };
        if (tg !== null && tg.kind === 'seat') {
          seatOf(model, tg.id);
          if (tg.id === action.seat) throw new Error('you cannot hit yourself');
          if (levelOfSeat(model, tg.id, open) !== here) throw new Error(`${seatOf(model, tg.id).name} is at another table`);
          const recent = model.emotes.filter((e) => e.at + EMOTE_DUR[e.kind] > action.at - 1);
          next.emotes = Object.freeze([...recent, Object.freeze({ seat: tg.id, kind: SEAT_HIT[action.kind], at: T })]);
        } else if (tg !== null && tg.kind === 'msg') {
          const m = msgOf(model, tg.id);
          if (levelOfRoom(model, m.room, open) !== here) throw new Error('that bubble is at another table');
          if (!(livesOf(model).get(m.id).dieAt > T)) throw new Error('that bubble will have gone before the shot lands');
          if (action.kind === 'upvote' || action.kind === 'downvote') {
            const prev = model.ratings[m.id] === undefined ? [] : model.ratings[m.id];
            next.ratings = Object.freeze({ ...model.ratings, [m.id]: Object.freeze([...prev, Object.freeze({ seat: action.seat, dir: action.kind === 'upvote' ? 1 : -1, at: T })]) });
          } else {
            const fx = action.kind === 'snowball' ? 'frozen' : action.kind === 'fire' ? 'burn' : 'bomb';
            next.msgFx = Object.freeze([...model.msgFx, Object.freeze({ msg: m.id, kind: fx, at: T })]);
          }
        } else if (tg !== null) bug('target kind ' + tg.kind);
        const shot = Object.freeze({ seat: action.seat, kind: action.kind, target: tg === null ? null : Object.freeze({ ...tg }), from: Object.freeze({ ...action.from }), to: Object.freeze({ ...action.to }), at: action.at, flight: action.flight, level: here, anon: isAnon(model, action.seat), seed: Math.floor(hash01(model.seed, Math.round(action.at * 1000)) * 1e6) });
        next.shots = Object.freeze([...model.shots.filter((s) => s.at + s.flight > action.at - 8), shot]);
        return Object.freeze(next);
      }
      case 'emote': {
        seatOf(model, action.seat);
        const recent = model.emotes.filter((e) => e.at + EMOTE_DUR[e.kind] > action.at - 1);
        return Object.freeze({ ...base, emotes: Object.freeze([...recent, Object.freeze({ seat: action.seat, kind: action.kind, at: action.at })]) });
      }
      case 'roomSettings': {
        const r = roomOf(model, action.room);
        const name = action.name === null ? r.name : action.name.trim();
        if (!name) throw new Error('a room needs a name');
        const next = Object.freeze({ ...r, name, private: action.private === null ? r.private : action.private });
        return Object.freeze({ ...base, rooms: Object.freeze(model.rooms.map((x) => (x.id === r.id ? next : x))) });
      }
      case 'anon': {
        if (action.seat === null) return Object.freeze({ ...base, anonAll: action.on });
        seatOf(model, action.seat);
        const rest = model.anonSeats.filter((id) => id !== action.seat);
        return Object.freeze({ ...base, anonSeats: Object.freeze(action.on ? [...rest, action.seat] : rest) });
      }
      case 'addSeat': {
        const n = model.seats.length;
        if (n >= MAX_SEATS) throw new Error(`the table seats at most ${MAX_SEATS} people`);
        const name = action.name.trim();
        if (!name) throw new Error('a participant needs a name');
        if (model.seats.some((s) => s.name.toLowerCase() === name.toLowerCase())) throw new Error(`there is already someone called ${name}`);
        const seat = Object.freeze({ id: 's' + n, index: n, name, color: SEAT_COLORS[n] });
        return Object.freeze({ ...base, seats: Object.freeze([...model.seats, seat]), seatsChange: Object.freeze({ at: action.at, prevCount: n }) });
      }
      case 'addTopic': {
        const title = action.title.trim().replace(/\s+/g, ' ');
        if (!title) throw new Error('a topic needs a title');
        const topic = Object.freeze({ id: 't' + (model.topics.length + 1), title, createdAt: action.at });
        return Object.freeze({ ...base, topics: Object.freeze([...model.topics, topic]) });
      }
      case 'addTheme': {
        const theme = Object.freeze({ id: 'th' + (model.themes.length + 1), ...themeDesign(action.theme), createdAt: action.at, editedAt: action.at });
        return Object.freeze({ ...base, themes: Object.freeze([...model.themes, theme]) });
      }
      case 'updateTheme': {
        const old = themeOf(model, action.theme);
        const theme = Object.freeze({ ...old, ...themeDesign(action.design), editedAt: action.at });
        return Object.freeze({ ...base, themes: Object.freeze(model.themes.map((x) => (x.id === old.id ? theme : x))) });
      }
      case 'setTheme': {
        if (action.theme !== null) themeOf(model, action.theme);
        if (currentTheme(model) === action.theme) return Object.freeze(base);
        return Object.freeze({ ...base, themeLog: Object.freeze([...model.themeLog, Object.freeze({ theme: action.theme, at: action.at })]) });
      }
      case 'addOutcome': {
        const tp = topicOf(model, action.topic);
        const m = msgOf(model, action.msg);
        if (model.outcomes.some((x) => x.topic === tp.id && x.msg.id === m.id)) throw new Error(`that's already an outcome of “${tp.title}”`);
        const poll = m.kind === 'poll' ? Object.freeze(pollCounts(model, m)) : null;
        const entry = Object.freeze({ id: 'oc' + (model.outcomes.length + 1), topic: tp.id, at: action.at, msg: snapshotMsg(m), room: m.room, poll });
        return Object.freeze({ ...base, outcomes: Object.freeze([...model.outcomes, entry]) });
      }
      case 'closePoll': {
        const m = msgOf(model, action.msg);
        if (m.kind !== 'poll') throw new Error('only polls can be closed');
        if (model.closed.some((c) => c.msg === m.id)) throw new Error('that poll is already closed');
        if (!(livesOf(model).get(m.id).dieAt > action.at)) throw new Error('that poll has already faded');
        return Object.freeze({ ...base, closed: Object.freeze([...model.closed, Object.freeze({ msg: m.id, at: action.at })]) });
      }
      case 'recordMsg': {
        const m = msgOf(model, action.msg);
        if (model.history.some((h) => h.id === m.id)) throw new Error('that message is already in the chat history');
        if (m.room !== null && roomOf(model, m.room).private) throw new Error('that was said in a private room, so it can\'t go on the record');
        const entry = Object.freeze({ ...snapshotMsg(m), topic: logAt(model.topicLog, 'topic', m.at), theme: logAt(model.themeLog, 'theme', m.at), room: m.room });
        const k = model.history.findIndex((h) => h.at > m.at);
        const history = k === -1 ? [...model.history, entry] : [...model.history.slice(0, k), entry, ...model.history.slice(k)];
        return Object.freeze({ ...base, history: Object.freeze(history) });
      }
      case 'setTopic': {
        if (action.topic !== null) topicOf(model, action.topic);
        if (currentTopic(model) === action.topic) return Object.freeze(base);
        return Object.freeze({ ...base, topicLog: Object.freeze([...model.topicLog, Object.freeze({ topic: action.topic, at: action.at })]) });
      }
      case 'record': {
        if (model.record.on === action.on) return Object.freeze(base);
        const rec = Object.freeze({ on: action.on, at: action.at });
        return Object.freeze({ ...base, record: rec, recordLog: Object.freeze([...model.recordLog, rec]) });
      }
      case 'caption':
        return Object.freeze({ ...base, caption: action.text === null ? null : Object.freeze({ text: action.text, at: action.at }) });
      default: bug('unhandled action ' + action.type);
    }
  }

  // ───────────────────────────── text specs (pure) ─────────────────────────────
  function pollCounts(model, m) {
    const vs = model.votes[m.id] === undefined ? [] : model.votes[m.id];
    const counts = m.poll.options.map((_, i) => vs.filter((v) => v.option === i).length);
    return { counts, total: vs.length };
  }
  function reactionSummary(model, m) {
    const rs = model.reactions[m.id] === undefined ? [] : model.reactions[m.id];
    const order = [];
    const counts = new Map();
    for (const r of rs) { if (!counts.has(r.emoji)) order.push(r.emoji); counts.set(r.emoji, (counts.get(r.emoji) || 0) + 1); }
    return order.map((e) => [e, counts.get(e)]);
  }
  function textSpec(model, m, compact, t) {
    const seat = seatOf(model, m.seat);
    const visibleReactions = reactionSummary({ reactions: { [m.id]: (model.reactions[m.id] || []).filter((r) => r.at + 0.55 <= t) } }, m);
    const spec = { kind: m.kind, effect: m.effect, text: m.text, look: m.look, color: m.anon ? ANON_COLOR : seat.color, reactions: visibleReactions, compact, pinned: !!activePin(model, m.id) };
    if (m.kind === 'link') spec.link = m.link;
    if (m.kind === 'poll') { const c = pollCounts(model, m); spec.poll = { question: m.poll.question, options: m.poll.options, counts: c.counts, total: c.total }; }
    spec.key = JSON.stringify(spec);
    return spec;
  }
  function plainSpec(o) { const s = { ...o }; s.key = JSON.stringify(s); return s; }

  // ───────────────────────────── layout (pure, given `measure`) ─────────────────────────────
  function stackSlot(seatMsgs, m, t, lives) {
    const ev = [];
    for (const o of seatMsgs) {
      if (o.at <= m.at || o.id === m.id) continue;
      const end = lives.get(o.id).dieAt;
      if (o.at <= t) ev.push([o.at, 1]);
      if (end <= t && end > o.at) ev.push([end, -1]);
    }
    ev.sort((a, b) => a[0] - b[0]);
    let k = 0, kp = 0, tc = -Infinity;
    for (const [et, d] of ev) { kp = k; k += d; tc = et; }
    return { k, kp, tc };
  }
  function slotPose(mode, base, seat, dir, h, k) {
    if (k <= 0 || mode === 'replace') return { x: base.x, y: base.y, scale: 1, alpha: 1 };
    if (mode === 'push') {
      let tx = -dir.y, ty = dir.x;
      if (ty > 0.01 || (Math.abs(ty) <= 0.01 && tx < 0)) { tx = -tx; ty = -ty; }
      const step = h * 0.78 + 12;
      return { x: base.x + tx * step * k - dir.x * 16 * k, y: base.y + ty * step * k - dir.y * 16 * k, scale: Math.pow(0.86, k), alpha: Math.pow(0.8, k) };
    }
    if (mode === 'orbit') {
      const v = rotate(base.x - seat.x, base.y - seat.y, -0.72 * k);
      return { x: seat.x + v.x, y: seat.y + v.y, scale: Math.pow(0.9, k), alpha: Math.pow(0.84, k) };
    }
    bug('stacking mode ' + mode);
  }
  /** Pure: entry/idle/exit motion per effect. */
  function animate(m, age, exitF, t, cause) {
    const s = m.seed;
    const r = { scale: 1, alpha: 1, dx: 0, dy: 0, rot: 0, inF: 1, exitF, dissolve: 0 };
    const replaceLike = cause === 'replace';
    if (m.kind === 'emoji') {
      r.scale = 0.15 + 0.85 * easeOutElastic(clamp01(age / 0.9));
      r.dy = -Math.abs(Math.sin(age * 7)) * 16 * Math.exp(-age * 2.2);
      r.rot = Math.sin(age * 5 + s) * 0.12 * Math.exp(-age * 1.5);
      r.scale *= 1 - 0.6 * exitF; r.alpha = 1 - exitF;
      return r;
    }
    switch (m.effect) {
      case 'plain':
        r.scale = 0.6 + 0.4 * easeOutBack(clamp01(age / 0.38));
        r.alpha = clamp01(age / 0.14);
        break;
      case 'whisper':
        r.alpha = clamp01(age / 0.9) * 0.95;
        r.scale = 0.94;
        r.dy = Math.sin(t * 1.3 + s) * 2.5 - exitF * 34;
        r.dx = Math.cos(t * 0.9 + s) * 2;
        break;
      case 'shout': {
        r.scale = 1 + 0.38 * Math.exp(-age * 6) * Math.cos(age * 24);
        const amp = 3.5 * Math.exp(-age * 1.4) + 0.9;
        r.dx = Math.sin(t * 61 + s) * amp; r.dy = Math.cos(t * 53 + s * 1.7) * amp;
        r.alpha = clamp01(age / 0.06);
        break;
      }
      case 'slam': {
        const tilt = (hash01(s, 3) - 0.5) * 0.12;
        if (age < 0.18) { const k = age / 0.18; r.scale = 3.4 - 2.4 * easeInCubic(k); r.alpha = k; r.rot = tilt + (1 - k) * 0.3; }
        else { const a = age - 0.18; r.scale = 1 + 0.09 * Math.exp(-a * 9) * Math.cos(a * 38); r.rot = tilt; }
        break;
      }
      case 'smoke':
        r.inF = clamp01(age / 1.3);
        r.dy = Math.sin(t * 0.8 + s) * 3 - exitF * 20;
        break;
      case 'spooky': {
        const flick = age < 1 ? (hash01(Math.floor(t * 14), s) > 0.3 ? 1 : 0.35) : 0.9 + 0.1 * Math.sin(t * 9 + s);
        r.alpha = clamp01(age / 0.7) * flick;
        r.dy = Math.sin(t * 1.7 + s) * 5;
        r.rot = Math.sin(t * 1.1 + s) * 0.035;
        break;
      }
      default: bug('animate effect ' + m.effect);
    }
    if (replaceLike) { r.dissolve = exitF; return r; }
    if (cause === 'burn') { r.dissolve = exitF; r.dy -= exitF * 10; return r; } // burns away from the edges, embers rising
    if (cause === 'bomb') { r.dissolve = Math.min(1, exitF * 1.6); r.scale *= 1 + 0.45 * Math.sin(Math.PI * Math.min(1, exitF * 2)); return r; }
    if (m.effect === 'smoke' || m.effect === 'slam') return r; // shader handles their exit
    if (m.effect === 'spooky') { r.alpha *= (1 - exitF) * (hash01(Math.floor(t * 20), s + 1) > exitF ? 1 : 0.2); return r; }
    r.alpha *= 1 - exitF;
    r.scale *= 1 - 0.22 * exitF;
    return r;
  }

  // ───────────────────────────── personal effects (emotes) ─────────────────────────────
  const NO_EMOTE = Object.freeze({ dx: 0, dy: 0, scale: 1, glow: 0, tint: [0, 0, 0], tintA: 0, blush: 0, frost: 0, particles: [], shock: null });
  /** Pure. How a seat looks `t` seconds into an emote. x, y, r: the seat's resting centre and radius in px. */
  function emoteState(e, t, x, y, r, color) {
    const age = t - e.at, dur = EMOTE_DUR[e.kind], p = clamp01(age / dur);
    const fadeIO = clamp01(age / 0.25) * clamp01((dur - age) / 0.4);
    const s = { ...NO_EMOTE, particles: [] };
    const seed = Math.floor(e.at * 1000);
    switch (e.kind) {
      case 'shudder': { const env = 1 - p; s.dx = Math.sin(age * 72) * 7 * env; s.dy = Math.cos(age * 55) * 2.5 * env; s.scale = 1 + 0.04 * Math.sin(age * 40) * env; break; }
      case 'bounce': { // happy side-to-side: sway left↔right, hopping up at each end, with a squash on landing
        const env = Math.min(1, age / 0.15) * Math.pow(1 - p, 0.8);
        const w = age * Math.PI * 2 * 1.35;
        const hop = Math.abs(Math.sin(w));
        s.dx = Math.sin(w * 0.5) * 16 * env;
        s.dy = -hop * 16 * env;
        s.scale = 1 + (hop < 0.2 ? (0.2 - hop) * 0.5 : -0.03 * hop) * env;
        break; }
      case 'freeze': { // ices over fast, holds still, then cracks free with a shiver and a spray of ice
        const thaw = p < 0.84 ? 1 : 1 - (p - 0.84) / 0.16;
        s.frost = easeOutCubic(clamp01(age / 0.35)) * thaw;
        s.tint = [0.72, 0.9, 1]; s.tintA = 0.55 * s.frost;
        s.glow = 0;
        if (p > 0.72 && p < 0.86) { const k = (p - 0.72) / 0.14; s.dx = Math.sin(age * 85) * 2.5 * k; }
        const tau = age - dur * 0.84;
        if (tau >= 0 && tau < 0.6) for (let i = 0; i < 14; i++) {
          const a = (i / 14) * TAU + hash01(seed, i) * 0.5, v = 120 + hash01(seed, i + 30) * 140;
          s.particles.push({ mode: 1, x: x + Math.cos(a) * (r + v * tau), y: y + Math.sin(a) * (r + v * tau) + 200 * tau * tau, size: 3 + hash01(seed, i + 60) * 4, rot: 0, alpha: 1 - tau / 0.6, color: [0.85, 0.95, 1] });
        }
        for (let i = 0; i < 6; i++) { // a few flakes drifting down while frozen
          const ph = (age * 0.5 + i / 6 + hash01(seed, i + 90)) % 1;
          s.particles.push({ mode: 1, x: x + (hash01(seed, i + 70) - 0.5) * r * 3 + Math.sin(age * 2 + i) * 6, y: y - r * 1.4 + ph * r * 2.6, size: 2.5, rot: 0, alpha: Math.sin(Math.PI * ph) * 0.8 * s.frost, color: [0.9, 0.97, 1] });
        }
        break; }
      case 'inflate': {
        if (p < 0.25) s.scale = 1 + 0.75 * easeOutElastic(p / 0.25);
        else if (p < 0.72) s.scale = 1.75 + Math.sin(age * 5) * 0.035;
        else { const k = (p - 0.72) / 0.28; s.scale = 1.75 - 0.75 * easeInOutCubic(k) + Math.sin(k * Math.PI * 3) * 0.09 * (1 - k); }
        break; }
      case 'shrink': {
        if (p < 0.2) s.scale = 1 - 0.58 * easeOutCubic(p / 0.2);
        else if (p < 0.72) s.scale = 0.42 + Math.sin(age * 9) * 0.025;
        else s.scale = 0.42 + 0.58 * easeOutBack((p - 0.72) / 0.28);
        break; }
      case 'blush': {
        s.blush = Math.sqrt(Math.sin(Math.PI * p)); s.tint = [1, 0.45, 0.6]; s.tintA = 0.18 * s.blush;
        for (let i = 0; i < 3; i++) {
          const ph = clamp01((age - 0.3 - i * 0.55) / 1.4);
          if (ph <= 0 || ph >= 1) continue;
          s.particles.push({ mode: 0, emoji: '💗', x: x + (i - 1) * r * 0.7 + Math.sin(ph * 6 + i) * 5, y: y - r - ph * 46, size: 16 + 6 * Math.sin(Math.PI * ph), rot: Math.sin(ph * 5) * 0.3, alpha: Math.sin(Math.PI * ph) });
        }
        break; }
      case 'fire': {
        s.glow = 0.9 * fadeIO; s.tint = [1, 0.45, 0.1]; s.tintA = 0.25 * fadeIO;
        s.dx = Math.sin(age * 31) * 1.2 * fadeIO;
        for (let i = 0; i < 28; i++) {
          const ph = (age * 1.6 + i / 28 + hash01(seed, i)) % 1;
          const col = ph < 0.25 ? [1, 0.92, 0.45] : ph < 0.6 ? [1, 0.55, 0.12] : [0.9, 0.2, 0.06];
          const side = (hash01(seed, i + 40) - 0.5) * 2;
          s.particles.push({
            mode: 2, x: x + side * r * 0.85 * (1 - ph * 0.6) + Math.sin(age * 8 + i) * 5 * ph, y: y + r * 0.1 - ph * r * 3.2,
            size: r * (1.6 - ph * 1.1), rot: i + age * 2, alpha: Math.min(1, (1 - ph) * 1.4) * fadeIO, color: col,
          });
        }
        break; }
      case 'blowup': {
        if (age < 0.6) {
          const k = age / 0.6;
          s.scale = 1 + 0.6 * k * k; s.dx = Math.sin(age * 90) * 3 * k; s.dy = Math.cos(age * 77) * 3 * k;
          s.tint = [1, 0.25, 0.15]; s.tintA = (0.25 + 0.35 * k) * (Math.sin(age * 40) > 0 ? 1 : 0.5);
        } else if (age < 1.3) s.scale = 0.01;
        else s.scale = Math.max(0.01, easeOutBack((age - 1.3) / 1.1));
        if (age >= 0.6 && age < 1.8) s.shock = { x, y, age: age - 0.6, strength: 1.3 };
        const tau = age - 0.6;
        if (tau >= 0 && tau < 0.9) for (let i = 0; i < 16; i++) {
          const a = (i / 16) * TAU + hash01(seed, i) * 0.4, v = 180 + hash01(seed, i + 20) * 200;
          s.particles.push({ mode: 1, x: x + Math.cos(a) * (r + v * tau), y: y + Math.sin(a) * (r + v * tau) + 260 * tau * tau, size: 4 + hash01(seed, i + 50) * 5, rot: 0, alpha: 1 - tau / 0.9, color });
        }
        if (tau >= 0 && tau < 0.35) s.particles.push({ mode: 2, x, y, size: r * (3 + tau * 10), rot: 0, alpha: (1 - tau / 0.35) * 0.9, color: [1, 0.85, 0.6] });
        break; }
      default: bug('emote ' + e.kind);
    }
    return s;
  }

  // ───────────────────────────── chat activity → reactive tables ─────────────────────────────
  const TABLE_R = 0.6; // table radius in ring units
  const KICK = { plain: 0.9, whisper: 0.25, shout: 1.8, slam: 3.2, smoke: 0.6, spooky: 1.1 };
  /**
   * Pure. Every message and reaction "kicks" the table from the speaker's side (in ring units, centre = 0,0).
   * Anonymous messages kick from a seeded spot instead, so the table never reveals who spoke.
   */
  function kicksOf(model, seatUnit) {
    const out = [];
    for (const m of model.messages) {
      const s = m.kind === 'text' ? KICK[m.effect] : m.kind === 'emoji' ? 1.5 : 0.8;
      if (s === undefined) bug('no kick strength for effect ' + m.effect);
      let u;
      if (m.anon) { const a = hash01(m.seed, 91) * TAU; u = { x: Math.cos(a), y: Math.sin(a) }; }
      else u = seatUnit(m.seat);
      out.push({ at: m.at + (m.effect === 'slam' ? 0.18 : 0), x: u.x * TABLE_R, y: u.y * TABLE_R, s });
      for (const r of model.reactions[m.id] === undefined ? [] : model.reactions[m.id]) {
        const ru = seatUnit(r.seat);
        out.push({ at: r.at + 0.55, x: ru.x * TABLE_R, y: ru.y * TABLE_R, s: 0.5 });
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }

  const BALL_N = 36, BALL_DT = 1 / 60, BALL_MAX_CATCHUP = 600; // BALL_N: the most balls a pool can hold (shader array size)
  const BALL_PALETTES = ['rainbow', 'accents', 'tones'];
  function strHash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h | 0; }
  // shape: { count 6..36, size 0..1, bounce 0..1 } from the theme's ball-pool settings
  function ballInit(key, startAt, shape) {
    if (!(Number.isInteger(shape.count) && shape.count >= 1 && shape.count <= BALL_N)) bug('ball count ' + shape.count);
    const h = strHash(key), n = shape.count;
    const pos = new Float64Array(n * 2), vel = new Float64Array(n * 2), rad = new Float64Array(n);
    const base = 0.03 + 0.05 * shape.size; // ring units: about 3–11% of the table across
    // bounce → wall/ball restitution and rolling friction (0.5 ≈ the original feel)
    const e = 0.35 + 0.6 * shape.bounce, friction = 0.975 + 0.02 * shape.bounce;
    for (let i = 0; i < n; i++) {
      rad[i] = base * (0.8 + 0.4 * hash01(h, i * 3));
      let px = 0, py = 0;
      for (let tr = 0; tr < 40; tr++) {
        const a = hash01(h, i * 101 + tr * 7) * TAU, rr = Math.sqrt(hash01(h, i * 131 + tr * 11)) * (TABLE_R - rad[i]);
        px = Math.cos(a) * rr; py = Math.sin(a) * rr;
        let ok = true;
        for (let j = 0; j < i && ok; j++) if (Math.hypot(px - pos[j * 2], py - pos[j * 2 + 1]) < rad[i] + rad[j]) ok = false;
        if (ok) break;
      }
      pos[i * 2] = px; pos[i * 2 + 1] = py;
    }
    return { t: startAt, step: 0, h, n, e, friction, pos, vel, rad };
  }
  function ballStep(st, ks) {
    const { pos, vel, rad, n, e, friction } = st;
    for (const k of ks) for (let i = 0; i < n; i++) {
      const dx = pos[i * 2] - k.x, dy = pos[i * 2 + 1] - k.y, d = Math.hypot(dx, dy) + 1e-6;
      const f = k.s * 1.5 * Math.exp(-d / 0.4);
      vel[i * 2] += (dx / d) * f; vel[i * 2 + 1] += (dy / d) * f;
    }
    for (let i = 0; i < n; i++) {
      vel[i * 2] += (hash01(st.h + st.step, i) - 0.5) * 0.004; vel[i * 2 + 1] += (hash01(st.h - st.step, i + 7) - 0.5) * 0.004;
      vel[i * 2] *= friction; vel[i * 2 + 1] *= friction;
      pos[i * 2] += vel[i * 2] * BALL_DT; pos[i * 2 + 1] += vel[i * 2 + 1] * BALL_DT;
      const d = Math.hypot(pos[i * 2], pos[i * 2 + 1]), lim = TABLE_R - rad[i];
      if (d > lim) {
        const nx = pos[i * 2] / d, ny = pos[i * 2 + 1] / d;
        pos[i * 2] = nx * lim; pos[i * 2 + 1] = ny * lim;
        const vn = vel[i * 2] * nx + vel[i * 2 + 1] * ny;
        if (vn > 0) { vel[i * 2] -= (1 + e) * vn * nx; vel[i * 2 + 1] -= (1 + e) * vn * ny; }
      }
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const dx = pos[j * 2] - pos[i * 2], dy = pos[j * 2 + 1] - pos[i * 2 + 1], d = Math.hypot(dx, dy), min = rad[i] + rad[j];
      if (d >= min || d < 1e-9) continue;
      const nx = dx / d, ny = dy / d, push = (min - d) / 2;
      pos[i * 2] -= nx * push; pos[i * 2 + 1] -= ny * push; pos[j * 2] += nx * push; pos[j * 2 + 1] += ny * push;
      const rv = (vel[j * 2] - vel[i * 2]) * nx + (vel[j * 2 + 1] - vel[i * 2 + 1]) * ny;
      if (rv < 0) { const imp = -((1 + e) / 2) * rv; vel[i * 2] -= imp * nx; vel[i * 2 + 1] -= imp * ny; vel[j * 2] += imp * nx; vel[j * 2 + 1] += imp * ny; }
    }
    st.step++;
  }
  /**
   * A ball-pool simulation memo. Results are a deterministic function of (key, startAt, kicks, t): it integrates at a
   * fixed 60 Hz from the topic's start and caches progress so each frame only advances the new steps. Going back in
   * time (a looping script) restarts from the start. By design, a gap of more than 10 s (e.g. a hidden tab) is not
   * replayed step-by-step: the pool jumps ahead with the balls where they were, since friction has settled them anyway.
   */
  function createBallSim() {
    const caches = new Map();
    return Object.freeze({
      balls(key, startAt, t, kicks, shape) {
        let st = caches.get(key);
        if (st === undefined || t < st.t) {
          st = ballInit(key, startAt, shape);
          caches.set(key, st);
          if (caches.size > 6) caches.delete(caches.keys().next().value);
        }
        let n = 0;
        while (st.t + BALL_DT <= t && n < BALL_MAX_CATCHUP) {
          const t0 = st.t, t1 = t0 + BALL_DT;
          ballStep(st, kicks.filter((k) => k.at > t0 && k.at <= t1));
          st.t = t1; n++;
        }
        if (st.t + BALL_DT <= t) st.t = t; // documented catch-up cap (see above)
        const out = [];
        for (let i = 0; i < st.n; i++) out.push([st.pos[i * 2], st.pos[i * 2 + 1], st.rad[i]]);
        return out;
      },
    });
  }

  /**
   * Pure. Where every seat rests at time t (before emotes and screen shake), plus the circle's geometry.
   * t may be Infinity for "once every transition has settled" — hosts use that to place UI around a seat.
   */
  function seatGeometry(model, t, view) {
    if (model.level === undefined) throw new Error('seatGeometry draws one table — pass levelView(model, level), not the whole model');
    const cx = view.w / 2, cy = view.h / 2;
    const R = Math.min(view.w, view.h) * 0.405;
    const seatR = clamp(R * 0.1, 18, 32);
    const seatPos = new Map(), seatPop = new Map();
    // When someone joins, existing seats glide from their old spacing to the new one and the newcomer pops in.
    const sc = model.seatsChange;
    const kRing = sc.at > t ? 0 : easeInOutCubic(clamp01((t - sc.at) / 0.8));
    model.seats.forEach((s, i) => {
      const aNew = Math.PI / 2 + (i * TAU) / model.seats.length;
      const aOld = i < sc.prevCount ? Math.PI / 2 + (i * TAU) / sc.prevCount : aNew;
      const a = lerp(aOld, aNew, kRing);
      seatPop.set(s.id, i < sc.prevCount ? 1 : easeOutBack(kRing));
      const ring = { x: Math.cos(a), y: Math.sin(a) };
      const mv = model.seatMoves[s.id];
      let u = ring;
      if (mv !== undefined) {
        const from = mv.from === null ? ring : mv.from, to = mv.to === null ? ring : mv.to;
        const k = mv.at > t ? 0 : mv.instant ? 1 : easeOutCubic(clamp01((t - mv.at) / 0.4));
        u = { x: lerp(from.x, to.x, k), y: lerp(from.y, to.y, k) };
      }
      seatPos.set(s.id, { x: cx + u.x * R, y: cy + u.y * R, a, moved: mv !== undefined && mv.to !== null });
    });
    return { cx, cy, R, seatR, seatPos, seatPop };
  }

  // ───────────────────────────── levels: maximised rooms as their own tables ─────────────────────────────
  const viewMemo = new WeakMap();
  /**
   * Pure (memoised by model identity). One table projected into the flat shape layout draws: only the seats sitting
   * there (evenly spaced round a fresh ring), only the chat that belongs there, and that table's own breakout and seat
   * moves. `open` is the set of maximised rooms to assume (the current one, or the one before a zoom for animation).
   */
  function projectLevel(model, key, open) {
    const memoKey = key + '|' + [...open].sort().join(',');
    let per = viewMemo.get(model);
    if (per === undefined) { per = new Map(); viewMemo.set(model, per); }
    const hit = per.get(memoKey);
    if (hit !== undefined) return hit;
    if (key !== 'main' && !open.has(key)) bug('projecting a room that is not open: ' + key);
    const lv = levelState(model, key);
    const seatIds = new Set(model.seats.filter((x) => levelOfSeat(model, x.id, open) === key).map((x) => x.id));
    const seats = model.seats.filter((x) => seatIds.has(x.id));
    const messages = model.messages.filter((m) => seatIds.has(m.seat) && levelOfRoom(model, m.room, open) === key);
    const ids = new Set(messages.map((m) => m.id));
    // A breakout that has been maximised from here has taken its members away, so this table shows no breakout.
    const arOpen = lv.activeRoom !== null && open.has(lv.activeRoom);
    const proj = Object.freeze({
      ...model, level: key,
      seats: Object.freeze(seats), messages: Object.freeze(messages),
      reactions: Object.freeze(Object.fromEntries(Object.entries(model.reactions).filter(([id]) => ids.has(id)).map(([id, rs]) => [id, Object.freeze(rs.filter((x) => seatIds.has(x.seat)))]))),
      emotes: Object.freeze(model.emotes.filter((e) => seatIds.has(e.seat))),
      shots: Object.freeze(model.shots.filter((sh) => sh.level === key)),
      seatMoves: lv.seatMoves,
      breakout: arOpen ? Object.freeze({ members: null, prev: null, at: 0 }) : lv.breakout,
      activeRoom: arOpen ? null : lv.activeRoom,
      seatsChange: seats.length === model.seats.length ? model.seatsChange : Object.freeze({ at: 0, prevCount: seats.length }),
    });
    livesMemo.set(proj, livesOf(model)); // lives are decided on the whole room, never re-derived per table
    per.set(memoKey, proj);
    return proj;
  }
  /** Pure. The table `level` (null = main, or a maximised room id) as it stands now, in layout's flat shape. */
  function levelView(model, level) { return projectLevel(model, levelKey(level), openRooms(model)); }
  /** Pure. The table `seat` is at now: null for the main table, else a maximised room id. */
  function seatLevel(model, seat) { const k = levelOfSeat(model, seat, openRooms(model)); return k === 'main' ? null : k; }

  const ZOOM_S = 1.1; // maximise / leave animation length
  function zoomFor(model, me, t) {
    for (let i = model.zoomLog.length - 1; i >= 0; i--) {
      const z = model.zoomLog[i];
      if (z.at > t || t >= z.at + ZOOM_S) continue;
      if (roomOf(model, z.room).members.includes(me)) return z;
    }
    return null;
  }

  /**
   * Pure. Computes everything the renderer draws at time t, for the table `me` sits at (the main table when me is
   * null). Right after a maximise or leave that moved `me`, it blends the old table into the new one: members glide
   * to their new spots, everyone else fades, and the breakout outline swells past the screen edge (or shrinks back).
   * @param measure (spec) => { w, h, regions } — injected so layout stays testable without a DOM.
   * @param preview null, or { design: ThemeDesign, since } — a theme being edited, drawn in place of the room's theme
   *   for this viewer only (it is not in the model, so nobody else sees it). `since` = stage time the preview began.
   */
  function layout(model, t, view, measure, me, sim, preview) {
    if (!(view.w > 0 && view.h > 0)) bug('layout needs a non-empty view');
    if (preview !== null && !(preview && preview.design && typeof preview.since === 'number')) bug('layout preview must be null or { design, since }');
    const open = openRooms(model);
    const key = me === null ? 'main' : levelOfSeat(model, me, open);
    const P1 = projectLevel(model, key, open);
    const z = me === null ? null : zoomFor(model, me, t);
    if (z === null) return layoutLevel(P1, t, view, measure, me, sim, null, preview);
    const fromOpen = new Set(open);
    if (z.dir === 'in') fromOpen.delete(z.room);
    else if (z.dir === 'out') z.closed.forEach((id) => fromOpen.add(id));
    else bug('zoom direction ' + z.dir);
    const fromKey = levelOfSeat(model, me, fromOpen);
    if (fromKey === key) return layoutLevel(P1, t, view, measure, me, sim, null, preview);
    const k = easeInOutCubic(clamp01((t - z.at) / ZOOM_S));
    const P0 = projectLevel(model, fromKey, fromOpen);
    const g0 = seatGeometry(P0, t, view), g1 = seatGeometry(P1, t, view);
    const warp = new Map();
    for (const [id, q] of g1.seatPos) { const p = g0.seatPos.get(id); if (p !== undefined) warp.set(id, { x: lerp(p.x, q.x, k), y: lerp(p.y, q.y, k) }); }
    const F0 = layoutLevel(P0, t, view, measure, me, sim, null, preview);
    const F1 = layoutLevel(P1, t, view, measure, me, sim, warp, preview);
    const in0 = new Set(F0.seats.map((x) => x.id)), in1 = new Set(F1.seats.map((x) => x.id));
    const b0 = new Set(F0.bubbles.map((x) => x.id)), b1 = new Set(F1.bubbles.map((x) => x.id));
    const fade = (o, a) => ({ ...o, alpha: o.alpha * a });
    // the breakout's outline swells from its group out past the screen edge while fading (or the reverse on leave)
    const swell = (h, e) => {
      if (h === null) return null;
      const sc = 1 + 3.4 * e;
      const c = { x: lerp(h.c.x, F1.center.x, e), y: lerp(h.c.y, F1.center.y, e) };
      return { c, pts: h.pts.map((p) => ({ x: c.x + (p.x - h.c.x) * sc, y: c.y + (p.y - h.c.y) * sc })), r: h.r * sc, alpha: h.alpha * (1 - e) };
    };
    return {
      ...F1,
      seats: [...F0.seats.filter((x) => !in1.has(x.id)).map((x) => fade(x, 1 - k)), ...F1.seats.map((x) => (in0.has(x.id) ? x : fade(x, k)))],
      // a bubble on both tables (the breakout's own chat) is drawn once, riding along with its gliding speaker
      bubbles: [...F0.bubbles.filter((b) => !b1.has(b.id)).map((b) => fade(b, 1 - k)), ...F1.bubbles.map((b) => (b0.has(b.id) ? b : fade(b, k)))],
      threads: [...F0.threads.map((x) => fade(x, 1 - k)), ...F1.threads.map((x) => fade(x, k))],
      particles: [...F0.particles.map((x) => fade(x, 1 - k)), ...F1.particles],
      atmosphere: { smoke: lerp(F0.atmosphere.smoke, F1.atmosphere.smoke, k), spooky: lerp(F0.atmosphere.spooky, F1.atmosphere.spooky, k) },
      hull: z.dir === 'in' ? swell(F0.hull, k) : swell(F1.hull, 1 - k),
      zoom: { dir: z.dir, k },
    };
  }

  /** Pure. Lays out one projected table (see projectLevel). `warp` (or null) overrides some seats' positions. */
  function layoutLevel(model, t, view, measure, me, sim, warp, preview) {
    if (me !== null) seatOf(model, me);
    const lives = livesOf(model);
    const { cx, cy, R, seatR, seatPos, seatPop } = seatGeometry(model, t, view);
    if (warp !== null) for (const [id, p] of warp) { const q = seatPos.get(id); if (q === undefined) bug('warping a seat not at this table: ' + id); seatPos.set(id, { ...q, x: p.x, y: p.y }); }

    // breakout: membership fades over 0.45 s; members' bubbles face the group's centre
    const bo = model.breakout;
    const boK = bo.at > t ? 0 : easeInOutCubic(clamp01((t - bo.at) / 0.45));
    const inList = (list, id) => list !== null && list.includes(id);
    const dimOf = (list, id) => (list === null || list.includes(id) ? 1 : DIM);
    const factor = (id) => lerp(dimOf(bo.prev, id), dimOf(bo.members, id), boK);
    const centroid = (list) => {
      if (list === null || list.length < 2) return null;
      const ps = list.map((id) => seatPos.get(id));
      return { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length };
    };
    const boNow = centroid(bo.members), boPrev = centroid(bo.prev);
    const roomFocusFor = (seat) => {
      const a = inList(bo.prev, seat) && boPrev ? boPrev : { x: cx, y: cy };
      const b = inList(bo.members, seat) && boNow ? boNow : { x: cx, y: cy };
      return { x: lerp(a.x, b.x, boK), y: lerp(a.y, b.y, boK) };
    };
    // hull = smooth union of capsules from the group centre to each member (drawn in the background pass)
    const hullOf = (list, c) => ({ c, pts: list.map((id) => { const p = seatPos.get(id); return { x: p.x, y: p.y }; }), r: seatR + 26 });
    let hull = null;
    if (boNow) hull = { ...hullOf(bo.members, boNow), alpha: boK };
    else if (boPrev) hull = { ...hullOf(bo.prev, boPrev), alpha: 1 - boK };
    const msgById = new Map(model.messages.map((m) => [m.id, m]));
    const live = model.messages.filter((m) => m.at <= t && t < lives.get(m.id).dieAt);

    // screen shake from slams/shouts (applied to everything except the background)
    let shx = 0, shy = 0;
    for (const m of live) {
      const age = t - m.at;
      if (m.kind === 'text' && m.effect === 'slam' && age >= 0.18 && age < 1.1) { const amp = 10 * Math.exp(-(age - 0.18) * 6.5) * factor(m.seat); shx += Math.sin(t * 93 + m.seed) * amp; shy += Math.cos(t * 71 + m.seed) * amp; }
      if (m.kind === 'text' && m.effect === 'shout' && age < 1.2) { const amp = 2.2 * Math.exp(-age * 2.5) * factor(m.seat); shx += Math.sin(t * 57 + m.seed) * amp; shy += Math.cos(t * 49 + m.seed) * amp; }
    }

    const bySeat = new Map(model.seats.map((s) => [s.id, model.messages.filter((m) => m.seat === s.id && !m.anon)]));
    const posMap = new Map();
    const bubbles = [];
    const pendingThreads = [];
    const particles = [];
    const shocks = [];
    let smokeAmt = 0, spookyAmt = 0;
    const seatFocus = new Map();

    for (const m of live) {
      const life = lives.get(m.id);
      const age = t - m.at;
      const exitF = clamp01((t - (life.dieAt - FADE)) / FADE);
      const sp = seatPos.get(m.seat);
      if (!sp) bug('message from unknown seat ' + m.seat);
      const full = measure(textSpec(model, m, false, t));

      // focus: centre, a seat, or an earlier bubble
      let focus = roomFocusFor(m.seat);
      let threadTo = null;
      if (m.target) {
        if (m.target.kind === 'seat') { const tp = seatPos.get(m.target.id); focus = tp; threadTo = { kind: 'seat', id: m.target.id }; }
        else {
          const tp = posMap.get(m.target.id);
          if (tp) { focus = tp; threadTo = { kind: 'msg', id: m.target.id }; }
          else { const tm = msgById.get(m.target.id); if (tm) focus = seatPos.get(tm.seat); }
        }
      }
      // volume: 0 → 70% size, tucked by the speaker; 0.5 → as-is; 1 → 130% size and ~0.36R further into the circle
      const vol = { scale: 0.7 + 0.6 * m.volume, reach: Math.max(0, m.volume - 0.5) * 2 * 0.36 };
      // votes: the bubble eases (with an overshoot) from its old score size to its new one, popping up or squishing down
      const rated = (model.ratings[m.id] === undefined ? [] : model.ratings[m.id]).filter((r) => r.at <= t);
      if (rated.length > 0) {
        const last = rated[rated.length - 1];
        const k = clamp01((t - last.at) / 0.45);
        const from = scoreScale(scoreAt(model, m.id, last.at - 1e-6)), to = scoreScale(scoreAt(model, m.id, t));
        vol.scale *= lerp(from, to, easeOutBack(k)) * (1 + (last.dir > 0 ? 0.12 : last.dir < 0 ? -0.1 : 0) * Math.sin(Math.PI * k));
      }
      const hold = activeHold(model, m.id, t);
      let dir = null, pose;
      if (m.anon) {
        // Anonymous: float at a seeded spot around the room (or breakout) centre. No tail, no stacking,
        // no seat glow or facing — position must not hint at who said it.
        const c = roomFocusFor(m.seat);
        // golden-angle spiral by send order keeps consecutive anonymous bubbles apart
        const n = parseInt(m.id.slice(1), 10);
        if (!Number.isInteger(n)) bug('message id without a sequence number: ' + m.id);
        const ang = n * 2.39996 + hash01(m.seed, 77) * 0.3 + Math.sin(t * 0.25 + (m.seed % 97)) * 0.06;
        const rad = R * (n % 2 === 0 ? 0.3 : 0.46);
        pose = { x: c.x + Math.cos(ang) * rad, y: c.y + Math.sin(ang) * rad, scale: vol.scale, alpha: 1 };
      } else {
        dir = norm(focus.x - sp.x, focus.y - sp.y);
        if (dir === null) dir = norm(cx - sp.x, cy - sp.y);
        if (dir === null) bug('seat sits exactly at the centre');
        const ext = (Math.abs(dir.x) * full.w / 2 + Math.abs(dir.y) * full.h / 2) * vol.scale;
        const dist = seatR + 24 + ext + vol.reach * R;
        const base = { x: sp.x + dir.x * dist, y: sp.y + dir.y * dist };
        // a held bubble keeps the stacking slot it had when it was held: later messages don't push it
        const sl = stackSlot(bySeat.get(m.seat), m, hold === null ? t : hold.at, lives);
        const kE = sl.tc === -Infinity ? 1 : easeOutBack(clamp01((t - sl.tc) / 0.5));
        const A = slotPose(model.settings.stacking, base, sp, dir, full.h * vol.scale, sl.kp);
        const B = slotPose(model.settings.stacking, base, sp, dir, full.h * vol.scale, sl.k);
        pose = { x: lerp(A.x, B.x, kE), y: lerp(A.y, B.y, kE), scale: lerp(A.scale, B.scale, kE) * vol.scale, alpha: lerp(A.alpha, B.alpha, kE) };
      }

      const entry = full;
      let rot = 0;

      const an = animate(m, age, exitF, t, life.cause);
      const x = pose.x + an.dx + shx, y = pose.y + an.dy + shy;
      const scale = pose.scale * an.scale;
      const dim = factor(m.seat);
      const alpha = clamp01(pose.alpha * an.alpha * dim);
      rot += an.rot;
      const texHalf = [entry.w / 2, entry.h / 2];
      const half = (m.kind === 'text' && m.effect === 'shout') ? [texHalf[0] + 8, texHalf[1] + 8] : texHalf;

      let tail = [0, 0];
      if (!m.anon && m.kind !== 'emoji') {
        const toSeat = norm(sp.x + shx - x, sp.y + shy - y);
        if (toSeat) {
          const tipW = { x: sp.x + shx - toSeat.x * (seatR + 9), y: sp.y + shy - toSeat.y * (seatR + 9) };
          const l = rotate((tipW.x - x) / scale, (tipW.y - y) / scale, -rot);
          const maxL = Math.max(half[0], half[1]) + 64;
          const ll = Math.hypot(l.x, l.y);
          const k = ll > maxL ? maxL / ll : 1;
          tail = [l.x * k, l.y * k];
        }
      }

      let highlight = 0;
      for (const o of live) {
        if (o.target && o.target.kind === 'msg' && o.target.id === m.id) highlight = Math.max(highlight, 0.35 + 0.65 * Math.exp(-(t - o.at) * 1.6));
      }

      const b = {
        id: m.id, seat: m.seat, x, y, scale, rot, alpha, half, texHalf, tail,
        effectId: m.kind === 'text' ? EFFECT_ID[m.effect] : 0,
        kindId: KIND_ID[m.kind],
        inF: an.inF, exitF: an.exitF, dissolve: an.dissolve, highlight,
        seed: (m.seed % 1000) / 1000, color: hexRgb(m.anon ? ANON_COLOR : seatOf(model, m.seat).color), anon: m.anon,
        entry, regions: entry.regions, age, at: m.at, held: hold !== null,
        frost: model.msgFx.filter((f) => f.msg === m.id && f.kind === 'frozen' && f.at <= t && t < f.at + FREEZE_S)
          .reduce((a, f) => Math.max(a, clamp01((t - f.at) / 0.25) * clamp01((f.at + FREEZE_S - t) / 0.5)), 0),
      };
      bubbles.push(b);
      posMap.set(m.id, { x, y, b });
      if (dir !== null) seatFocus.set(m.seat, dir);
      if (threadTo) pendingThreads.push({ m, b, threadTo });

      // atmosphere + shocks
      if (m.kind === 'text' && m.effect === 'smoke') smokeAmt += alpha * 0.6;
      if (m.kind === 'text' && m.effect === 'spooky') spookyAmt += alpha * 0.65;
      if (m.kind === 'text' && m.effect === 'slam' && age >= 0.18 && age < 1.5) shocks.push({ x, y, age: age - 0.18, strength: dim });
      if (m.kind === 'text' && m.effect === 'shout' && age < 0.9) shocks.push({ x, y, age, strength: 0.45 * dim });

      // particles (everything this message emits is dimmed with its speaker)
      const firstParticle = particles.length;
      if (life.cause === 'burn' && exitF > 0) { // flames licking up off a burning bubble
        for (let i = 0; i < 16; i++) {
          const ph = (t * 1.8 + i / 16 + hash01(m.seed, i + 300)) % 1;
          const col = ph < 0.3 ? [1, 0.9, 0.45] : ph < 0.65 ? [1, 0.52, 0.12] : [0.85, 0.2, 0.06];
          particles.push({ mode: 2, x: x + (hash01(m.seed, i + 320) - 0.5) * half[0] * 2 * scale, y: y + half[1] * scale * (0.6 - ph * 2.2), size: 22 * (1.2 - ph * 0.7), rot: i + t, alpha: (1 - ph) * Math.min(1, exitF * 3) * (1 - exitF * 0.5), color: col });
        }
      }
      for (const r of rated) { // vote arrows: up floats off the top in orange, down sinks off the bottom in blue
        const tau = t - r.at;
        if (r.dir === 0 || tau >= 0.9) continue;
        const off = (hash01(m.seed, r.seat.charCodeAt(1)) - 0.5) * half[0] * scale;
        const e = easeOutCubic(tau / 0.9);
        particles.push({
          mode: 4, x: x + off, y: r.dir > 0 ? y - half[1] * scale - 8 - e * 54 : y + half[1] * scale + 8 + e * 46,
          size: 24 * (1 + 0.4 * Math.sin(Math.PI * Math.min(1, tau / 0.3))), rot: r.dir > 0 ? 0 : Math.PI, alpha: 1 - Math.pow(tau / 0.9, 2),
          color: r.dir > 0 ? [1, 0.55, 0.24] : [0.48, 0.61, 1],
        });
      }
      if (m.kind === 'emoji') {
        const gs = graphemes(m.text);
        for (let i = 0; i < 14; i++) {
          const tau = age - 0.08;
          if (tau < 0 || tau > 1.5) continue;
          const ang = (i / 14) * TAU + hash01(m.seed, i) * 0.6;
          const sp2 = 170 + hash01(m.seed, i + 40) * 170;
          particles.push({ mode: 0, emoji: gs[i % gs.length], x: x + Math.cos(ang) * sp2 * tau, y: y + Math.sin(ang) * sp2 * tau + 0.5 * 560 * tau * tau, size: 26 * (1 - tau / 1.5 * 0.5), rot: (hash01(m.seed, i + 80) - 0.5) * 6 * tau, alpha: 1 - Math.pow(tau / 1.5, 2) });
        }
      }
      if (m.kind === 'text' && m.effect === 'slam') {
        const tau = age - 0.18;
        if (tau >= 0 && tau < 0.8) for (let i = 0; i < 12; i++) {
          const ang = (i / 12) * TAU + hash01(m.seed, i) * 0.5;
          const v = 260 + hash01(m.seed, i + 20) * 220;
          const ex = x + Math.cos(ang) * (half[0] * scale * 0.9 + v * tau), ey = y + Math.sin(ang) * (half[1] * scale * 0.9 + v * tau) + 300 * tau * tau;
          particles.push({ mode: 1, x: ex, y: ey, size: 3 + hash01(m.seed, i + 60) * 4, rot: 0, alpha: 1 - tau / 0.8, color: [1, 1, 1] });
        }
      }
      if (m.kind === 'text' && m.effect === 'smoke') {
        for (let i = 0; i < 7; i++) {
          const ph = (t * 0.32 + i / 7 + hash01(m.seed, i)) % 1;
          particles.push({ mode: 2, x: x + (hash01(m.seed, i + 7) - 0.5) * half[0] * 1.6 * scale + Math.sin(t + i) * 6, y: y - half[1] * scale - ph * 70, size: 16 + ph * 36, rot: i + t * 0.3, alpha: (1 - ph) * 0.32 * alpha * (0.3 + 0.7 * Math.sin(Math.PI * ph)), color: [0.7, 0.7, 0.74] });
        }
      }
      if (m.kind === 'text' && m.effect === 'spooky' && age > 0.4) {
        for (let i = 0; i < 4; i++) {
          const ph = (t * 0.22 + i / 4 + hash01(m.seed, i + 3)) % 1;
          particles.push({ mode: 2, x: x + Math.sin(ph * 9 + i * 2) * half[0] * scale, y: y + half[1] * scale - ph * 90, size: 10 + ph * 18, rot: 0, alpha: (1 - ph) * 0.35 * alpha, color: [0.45, 1, 0.4] });
        }
      }
      const rs = model.reactions[m.id] === undefined ? [] : model.reactions[m.id];
      for (const r of rs) {
        const tau = t - r.at;
        if (tau < 0 || tau > 1.3) continue;
        const from = seatPos.get(r.seat);
        const to = { x: x + half[0] * scale * 0.7, y: y - half[1] * scale };
        if (tau < 0.55) {
          const e = easeInOutCubic(tau / 0.55);
          particles.push({ mode: 0, emoji: r.emoji, x: lerp(from.x, to.x, e) + shx, y: lerp(from.y, to.y, e) - Math.sin(Math.PI * e) * 90 + shy, size: 34 - 8 * e, rot: (1 - e) * 1.2, alpha: 1 });
        } else {
          const k = (tau - 0.55) / 0.75;
          for (let i = 0; i < 6; i++) {
            const ang = (i / 6) * TAU + 0.4;
            particles.push({ mode: 0, emoji: r.emoji, x: to.x + Math.cos(ang) * 46 * easeOutCubic(k), y: to.y + Math.sin(ang) * 46 * easeOutCubic(k), size: 16 * (1 - k * 0.5), rot: k * 2, alpha: 1 - k });
          }
        }
      }
      // puffs (mode 2) were built from the already-dimmed bubble alpha; the rest dim here
      for (let i = firstParticle; i < particles.length; i++) if (particles[i].mode !== 2) particles[i] = { ...particles[i], alpha: particles[i].alpha * dim };
    }

    // ── topic visuals: chat activity drives the reactive tables and moods ──
    const seatUnit = (id) => { const p = seatPos.get(id); const u = norm(p.x - cx, p.y - cy); return u === null ? { x: 0, y: 1 } : u; };
    const kicks = kicksOf(model, seatUnit);
    let act = 0;
    for (const k of kicks) if (k.at <= t) act += k.s * Math.exp(-(t - k.at) / 3);
    const activity = clamp01(act / 2.5);
    const imps = kicks.filter((k) => k.at <= t && t - k.at < 6).slice(-8)
      .map((k) => ({ x: cx + k.x * R, y: cy + k.y * R, age: t - k.at, strength: k.s }));
    // the look comes from the theme log (independent of the topic)
    const tlog = model.themeLog.filter((e) => e.at <= t);
    const tCur = tlog.length > 0 ? tlog[tlog.length - 1] : null;
    const tPrev = tlog.length > 1 ? tlog[tlog.length - 2] : null;
    const tK = tCur === null ? 1 : easeInOutCubic(clamp01((t - tCur.at) / 1.2));
    // one theme as a render layer; `key` + `from` name its ball pool (a new key starts a fresh pool at `from`)
    const layerOfTheme = (tp, key, from) => {
      let balls = [];
      const bf = tp.fx.balls;
      if (tp.table === 'balls') {
        if (sim === null) bug('a ball-pool theme needs a ball simulation (pass createBallSim())');
        const shape = { count: bf.count, size: bf.size, bounce: bf.bounce };
        balls = sim.balls(key + '@' + from + '#' + model.level + '#' + bf.count + ',' + bf.size + ',' + bf.bounce, from, t, kicks, shape);
      }
      // per-effect settings, packed for the shader: x/y for the backdrop, x..w for the circle
      const moodFx = tp.mood === 'rain' ? [tp.fx.rain.amount, tp.fx.rain.speed] : tp.mood === 'sky' ? [tp.fx.sky.cover, tp.fx.sky.speed] : tp.mood === 'sunset' ? [tp.fx.sunset.glow, 0] : [0, 0];
      const tableFx = tp.table === 'balls' ? [BALL_PALETTES.indexOf(bf.colors), 0, 0, 0] : tp.table === 'ocean' ? [tp.fx.ocean.waves, tp.fx.ocean.speed, 0, 0] : tp.table === 'smoke' ? [tp.fx.smoke.density, tp.fx.smoke.speed, 0, 0] : [0, 0, 0, 0];
      return { mood: MOODS.indexOf(tp.mood) + 1, table: TABLES.indexOf(tp.table) + 1, moodColor: hexRgb(tp.moodColor), tableColor: hexRgb(tp.tableColor), image: tp.image, balls, moodFx, tableFx, accents: tp.accents.map(hexRgb) };
    };
    const layerOf = (entry) => {
      if (entry === null || entry.theme === null) return { mood: 0, table: 0, moodColor: [0, 0, 0], tableColor: [0, 0, 0], image: null, balls: [], moodFx: [0, 0], tableFx: [0, 0, 0, 0], accents: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] };
      const tp = themeOf(model, entry.theme);
      // each table has its own pool; an edited pool shape (count/size) starts afresh, from the edit
      return layerOfTheme(tp, entry.theme, Math.max(entry.at, tp.editedAt));
    };
    // A local preview (a theme being edited) replaces the room's look for this viewer only.
    const layers = preview !== null
      ? [{ ...layerOfTheme(preview.design, 'preview', preview.since), alpha: 1 }]
      : tCur !== null && tK < 1
        ? [{ ...layerOf(tPrev), alpha: 1 }, { ...layerOf(tCur), alpha: tK }]
        : [{ ...layerOf(tCur), alpha: 1 }];

    // ── slingshot: projectiles in flight, then their impacts ──
    for (const sh of model.shots) {
      const T = sh.at + sh.flight;
      if (t < sh.at || t > T + 2.6) continue;
      // Anonymous slingers launch from a seeded point on the ring, so the shot doesn't reveal them.
      const a0 = hash01(sh.seed, 7) * TAU;
      const from = sh.anon ? { x: cx + Math.cos(a0) * R, y: cy + Math.sin(a0) * R } : { x: cx + sh.from.x * R, y: cy + sh.from.y * R };
      let dest = { x: cx + sh.to.x * R, y: cy + sh.to.y * R };
      if (sh.target !== null && sh.target.kind === 'seat') { const sp = seatPos.get(sh.target.id); if (sp) dest = { x: sp.x + shx, y: sp.y + shy }; }
      if (sh.target !== null && sh.target.kind === 'msg') { const tp = posMap.get(sh.target.id); if (tp) dest = { x: tp.x, y: tp.y }; }
      const dx = dest.x - from.x, dy = dest.y - from.y, dist = Math.hypot(dx, dy) || 1;
      const at = (e) => ({ x: from.x + dx * e, y: from.y + dy * e }); // straight, along the line the slinger aimed
      if (t < T) {
        const e = (t - sh.at) / sh.flight;
        const p = at(e);
        const q = at(Math.min(1, e + 0.02));
        const heading = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2;
        for (let k = 1; k <= 4; k++) { // trail
          const tp = at(Math.max(0, e - k * 0.045));
          const tc = sh.kind === 'fire' ? [1, 0.55, 0.15] : sh.kind === 'snowball' ? [0.85, 0.95, 1] : sh.kind === 'bomb' ? [0.75, 0.72, 0.68] : sh.kind === 'upvote' ? [1, 0.55, 0.24] : [0.48, 0.61, 1];
          particles.push({ mode: 2, x: tp.x, y: tp.y, size: 18 - k * 2.5, rot: k, alpha: 0.5 - k * 0.1, color: tc });
        }
        if (sh.kind === 'upvote') particles.push({ mode: 4, x: p.x, y: p.y, size: 26, rot: heading, alpha: 1, color: [1, 0.55, 0.24] });
        else if (sh.kind === 'downvote') particles.push({ mode: 4, x: p.x, y: p.y, size: 26, rot: heading + Math.PI, alpha: 1, color: [0.48, 0.61, 1] });
        else if (sh.kind === 'snowball') { particles.push({ mode: 1, x: p.x, y: p.y, size: 18, rot: 0, alpha: 1, color: [0.94, 0.98, 1] }); particles.push({ mode: 3, x: p.x, y: p.y, size: 22, rot: 0, alpha: 0.7, color: [0.6, 0.82, 1] }); }
        else if (sh.kind === 'fire') { particles.push({ mode: 2, x: p.x, y: p.y, size: 34, rot: t * 4, alpha: 0.95, color: [1, 0.5, 0.12] }); particles.push({ mode: 1, x: p.x, y: p.y, size: 11, rot: 0, alpha: 1, color: [1, 0.92, 0.55] }); }
        else if (sh.kind === 'bomb') {
          particles.push({ mode: 1, x: p.x, y: p.y, size: 20, rot: 0, alpha: 1, color: [0.16, 0.16, 0.19] });
          particles.push({ mode: 3, x: p.x, y: p.y, size: 21, rot: 0, alpha: 0.8, color: [0.5, 0.5, 0.55] });
          const sa = t * 9; particles.push({ mode: 2, x: p.x + Math.cos(sa) * 3 + 6, y: p.y - 11 + Math.sin(sa) * 2, size: 12 + 4 * Math.sin(t * 40), rot: t, alpha: 1, color: [1, 0.85, 0.3] });
        } else bug('shot kind ' + sh.kind);
        continue;
      }
      // impacts
      const tau = t - T;
      if (sh.kind === 'snowball' && tau < 0.55) for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU + hash01(sh.seed, i) * 0.5, v = 90 + hash01(sh.seed, i + 20) * 110;
        particles.push({ mode: 1, x: dest.x + Math.cos(a) * v * tau, y: dest.y + Math.sin(a) * v * tau + 120 * tau * tau, size: 3 + hash01(sh.seed, i + 40) * 4, rot: 0, alpha: 1 - tau / 0.55, color: [0.92, 0.97, 1] });
      }
      if (sh.kind === 'fire' && sh.target === null && tau < 0.8) for (let i = 0; i < 8; i++) {
        const ph = clamp01(tau / 0.8);
        particles.push({ mode: 2, x: dest.x + (hash01(sh.seed, i) - 0.5) * 30, y: dest.y - ph * (20 + 30 * hash01(sh.seed, i + 9)), size: 18 * (1 - ph * 0.5), rot: i, alpha: (1 - ph) * 0.8, color: [0.55, 0.52, 0.5] });
      }
      if (sh.kind === 'bomb') { // a chain of five firework bursts around the impact
        for (let k = 0; k < 5; k++) {
          const bt = tau - k * 0.28;
          if (bt < 0 || bt > 1.4) continue;
          const ox = k === 0 ? 0 : (hash01(sh.seed, k * 13) - 0.5) * 180, oy = k === 0 ? 0 : (hash01(sh.seed, k * 17) - 0.5) * 150;
          const bx = dest.x + ox, by = dest.y + oy;
          const hue = FIREWORK[Math.floor(hash01(sh.seed, k * 29) * FIREWORK.length)];
          if (bt < 0.25) particles.push({ mode: 2, x: bx, y: by, size: 60 + bt * 260, rot: 0, alpha: (1 - bt / 0.25) * 0.9, color: [1, 0.95, 0.8] });
          if (k === 0 && bt < 1.2) shocks.push({ x: bx, y: by, age: bt, strength: 1.2 });
          for (let i = 0; i < 22; i++) {
            const a = (i / 22) * TAU + hash01(sh.seed, k * 50 + i) * 0.3, v = 120 + hash01(sh.seed, k * 70 + i) * 120;
            const fe = 1 - Math.exp(-bt * 3);
            particles.push({ mode: 1, x: bx + Math.cos(a) * v * fe * 0.9, y: by + Math.sin(a) * v * fe * 0.9 + 60 * bt * bt, size: 4.5 * (1 - bt / 1.4) + 1.5, rot: 0, alpha: (1 - bt / 1.4) * (hash01(Math.floor(t * 30), i + k) > 0.15 ? 1 : 0.4), color: i % 3 === 0 ? [1, 0.97, 0.85] : hue });
          }
        }
      }
    }

    // threads: from source bubble edge to target (seat ring or bubble edge)
    const threads = [];
    for (const { m, b, threadTo } of pendingThreads) {
      let tx, ty, tr;
      if (threadTo.kind === 'seat') { const s = seatPos.get(threadTo.id); tx = s.x + shx; ty = s.y + shy; tr = seatR + 9; }
      else { const p = posMap.get(threadTo.id); tx = p.x; ty = p.y; const d0 = norm(b.x - tx, b.y - ty); tr = d0 ? (Math.abs(d0.x) * p.b.half[0] + Math.abs(d0.y) * p.b.half[1]) * p.b.scale + 8 : 0; }
      const d = norm(tx - b.x, ty - b.y);
      if (!d) continue;
      const sr = (Math.abs(d.x) * b.half[0] + Math.abs(d.y) * b.half[1]) * b.scale + 6;
      const x0 = b.x + d.x * sr, y0 = b.y + d.y * sr, x1 = tx - d.x * tr, y1 = ty - d.y * tr;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      const len = Math.hypot(x1 - x0, y1 - y0);
      let nx = -d.y, ny = d.x;
      if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; }
      const age = t - m.at;
      threads.push({ x0, y0, x1, y1, cx: mx + nx * len * 0.22, cy: my + ny * len * 0.22, color: b.color, alpha: b.alpha * clamp01(age / 0.25), grow: easeOutCubic(clamp01(age / 0.55)), len });
    }

    const seats = model.seats.map((s) => {
      const p = seatPos.get(s.id);
      const last = [...model.messages].reverse().find((m) => m.seat === s.id && !m.anon && m.at <= t);
      const glow = last ? Math.exp(-(t - last.at) * 0.7) : 0;
      let pulse = 0;
      for (const m of live) if (m.target && m.target.kind === 'seat' && m.target.id === s.id) pulse = Math.max(pulse, 0.4 + 0.6 * Math.exp(-(t - m.at) * 1.2));
      const fd = seatFocus.get(s.id);
      const rf = roomFocusFor(s.id);
      // A seat dragged exactly onto its focus point has no direction; by rule it then faces up.
      const focus = fd ? fd : (norm(rf.x - p.x, rf.y - p.y) || { x: 0, y: -1 });
      const out = norm(p.x - cx, p.y - cy);
      const below = p.moved || out === null || Math.abs(out.x) > 0.5;
      const isMe = s.id === me;
      const color = hexRgb(s.color);
      const playing = model.emotes.filter((e) => e.seat === s.id && e.at <= t && t < e.at + EMOTE_DUR[e.kind]);
      const em = playing.length ? emoteState(playing[playing.length - 1], t, p.x + shx, p.y + shy, seatR, color) : NO_EMOTE;
      for (const q of em.particles) particles.push({ ...q, alpha: q.alpha * factor(s.id) });
      if (em.shock !== null) shocks.push(em.shock);
      const ex = p.x + shx + em.dx, ey = p.y + shy + em.dy;
      return {
        id: s.id, x: ex, y: ey, r: seatR * Math.max(0.01, seatPop.get(s.id) * em.scale), color, glow: Math.max(glow, em.glow), pulse, focus: [focus.x, focus.y],
        alpha: factor(s.id) * clamp01(seatPop.get(s.id)), me: isMe, member: inList(bo.members, s.id),
        tint: em.tint, tintA: em.tintA, blush: em.blush, frost: em.frost,
        initial: measure(plainSpec({ kind: 'initial', text: s.name.charAt(0), size: Math.round(seatR * 2) })),
        label: measure(plainSpec({ kind: 'label', text: isMe ? s.name + (isAnon(model, s.id) ? ' · you · hidden' : ' · you') : s.name, me: isMe })),
        labelX: (below ? ex : ex + out.x * (seatR + 22)),
        labelY: (below ? ey + seatR * Math.max(1, em.scale) + 20 : ey + out.y * (seatR * Math.max(1, em.scale) + 20)),
      };
    });

    // reaction flights draw above bubbles; bubbles draw in the order they were said
    bubbles.sort((a, b) => a.at - b.at);
    const caption = model.caption ? { entry: measure(plainSpec({ kind: 'caption', text: model.caption.text })), x: cx, y: 28, alpha: clamp01((t - model.caption.at) / 0.4) } : null;
    return {
      view: { w: view.w, h: view.h }, t, center: { x: cx, y: cy }, R, seatR, shake: { x: shx, y: shy },
      seats, bubbles, threads, particles, shocks: shocks.slice(-4),
      atmosphere: { smoke: clamp01(smokeAmt), spooky: clamp01(spookyAmt) }, caption, hull,
      layers, imps, activity, zoom: null,
    };
  }

  /** Pure. Stage CSS px → ring-radius units from the table centre (the space moveSeat uses). */
  function toRoom(frame, x, y) { return { x: (x - frame.center.x) / frame.R, y: (y - frame.center.y) / frame.R }; }
  /** Pure. Seat ids whose centres fall inside a stage-px rectangle (any corner order). */
  function seatsIn(frame, x0, y0, x1, y1) {
    const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
    return frame.seats.filter((s) => s.x >= lx && s.x <= hx && s.y >= ly && s.y <= hy).map((s) => s.id);
  }

  /** Pure. What is under (x, y) in stage CSS px? Seats win over bubbles so your own seat stays grabbable. */
  function hitTest(frame, x, y) {
    for (const s of frame.seats) if (Math.hypot(x - s.x, y - s.y) <= s.r + 10) return { kind: 'seat', seat: s.id };
    for (let i = frame.bubbles.length - 1; i >= 0; i--) {
      const b = frame.bubbles[i];
      if (b.alpha < 0.12) continue; // fading out; breakout-dimmed bubbles (0.2) stay clickable
      const p = rotate((x - b.x) / b.scale, (y - b.y) / b.scale, -b.rot);
      if (Math.abs(p.x) <= b.half[0] + 4 && Math.abs(p.y) <= b.half[1] + 4) {
        const tx = p.x + b.texHalf[0], ty = p.y + b.texHalf[1];
        const region = b.regions.find((r) => tx >= r.x && tx <= r.x + r.w && ty >= r.y && ty <= r.y + r.h);
        return region ? { kind: 'region', msg: b.id, region } : { kind: 'msg', msg: b.id };
      }
    }
    for (const s of frame.seats) if (Math.hypot(x - s.x, y - s.y) <= s.r + 10) return { kind: 'seat', seat: s.id };
    return null;
  }

  // ───────────────────────────── scripted studies (pure) ─────────────────────────────
  Schemas.Study = Type.Object({
    name: Type.String({ minLength: 1, description: 'Human name of the study.', examples: ['Atmosphere'] }),
    seats: Type.Integer({ min: 2, max: 8, description: 'Participants in the loop.', examples: [4] }),
    seed: Type.Integer({ min: 0, description: 'Visual seed.', examples: [3] }),
    period: Type.Number({ min: 2, description: 'Loop length in seconds; the script restarts from an empty room.', examples: [16] }),
    settings: partial(Schemas.Settings),
    steps: Type.Array(Type.Object({
      t: Type.Number({ min: 0, description: 'Seconds into the loop. Steps must be sorted by t.', examples: [0.3] }),
      action: Type.Object({}, { description: 'An action without `at` (filled from t).' }),
    }, { description: 'One scripted action.' }), { minItems: 1, description: 'The scripted timeline.' }),
  }, { description: 'A looping, deterministic demo timeline.' });
  function checkStudy(st) {
    // Steps' actions are validated by reduce; only check the envelope here.
    const env = { ...st, steps: st.steps.map((s) => ({ t: s.t, action: {} })) };
    check(Schemas.Study, env, 'study');
    for (let i = 1; i < st.steps.length; i++) if (st.steps[i].t < st.steps[i - 1].t) throw new Error(`study "${st.name}": step ${i} is earlier than step ${i - 1}`);
    const last = st.steps[st.steps.length - 1].t;
    if (last >= st.period) throw new Error(`study "${st.name}": last step at ${last}s is outside the ${st.period}s loop`);
    scriptModelAt(st, st.period - 1e-6); // replay once so script errors surface at mount, not mid-loop
  }
  /** Pure. Model after applying every step with t ≤ tau. */
  function scriptModelAt(st, tau) {
    let m = createModel({ seats: st.seats, seed: st.seed, settings: st.settings });
    for (const s of st.steps) {
      if (s.t > tau) break;
      try { m = reduce(m, { ...s.action, at: s.t }); }
      catch (e) { throw new Error(`study "${st.name}" step at ${s.t}s: ${e.message}`); }
    }
    return m;
  }
  const say = (seat, text, effect, target) => ({ type: 'say', seat, text, effect, target, look: null, volume: 0.5 });
  const toSeat = (id) => ({ kind: 'seat', id });
  const toMsg = (id) => ({ kind: 'msg', id });
  const studies = Object.freeze({
    atmosphere: { name: 'Atmosphere', seats: 4, seed: 11, period: 16, settings: { ttlScale: 1.4 }, steps: [
      { t: 0.3, action: say('s0', 'the fog is rolling in again 💨', 'auto', null) },
      { t: 2.4, action: say('s1', 'did you hear that? 👻', 'auto', null) },
      { t: 4.6, action: say('s2', '(it came from the cellar)', 'auto', toMsg('m2')) },
      { t: 6.8, action: say('s3', 'it is right behind you 💀', 'auto', toSeat('s2')) },
      { t: 9.2, action: say('s0', '~ just the radiator, probably', 'auto', toMsg('m4')) },
      { t: 14.4, action: { type: 'clear' } },
    ] },
    volume: { name: 'Volume', seats: 4, seed: 5, period: 14, settings: { ttlScale: 1.2 }, steps: [
      { t: 0.3, action: say('s0', 'psst… are you awake?', 'whisper', null) },
      { t: 1.9, action: say('s1', 'yeah, what is up?', 'auto', toSeat('s0')) },
      { t: 3.4, action: say('s0', 'THE DEPLOY IS ON FIRE', 'auto', null) },
      { t: 5.0, action: say('s2', 'NOT IT!!', 'auto', null) },
      { t: 6.6, action: say('s3', 'STOP.', 'auto', toMsg('m4')) },
      { t: 8.4, action: say('s1', '(it was me)', 'auto', null) },
      { t: 12.6, action: { type: 'clear' } },
    ] },
    emoji: { name: 'Emoji', seats: 4, seed: 23, period: 13, settings: { ttlScale: 1.6 }, steps: [
      { t: 0.3, action: say('s0', 'karaoke tonight, who is in?', 'auto', null) },
      { t: 1.5, action: say('s1', '🎤', 'auto', null) },
      { t: 2.4, action: { type: 'react', seat: 's2', msg: 'm1', emoji: '🔥' } },
      { t: 2.8, action: { type: 'react', seat: 's3', msg: 'm1', emoji: '🔥' } },
      { t: 3.1, action: { type: 'react', seat: 's1', msg: 'm1', emoji: '😂' } },
      { t: 4.2, action: say('s2', '🎉🎉🎉', 'auto', null) },
      { t: 5.8, action: say('s3', 'only if I pick the first song', 'auto', toMsg('m1')) },
      { t: 7.0, action: { type: 'react', seat: 's0', msg: 'm4', emoji: '👍' } },
      { t: 7.3, action: { type: 'react', seat: 's1', msg: 'm4', emoji: '👍' } },
      { t: 7.6, action: { type: 'react', seat: 's2', msg: 'm4', emoji: '😮' } },
      { t: 8.6, action: say('s0', '🔥', 'auto', toSeat('s3')) },
      { t: 11.6, action: { type: 'clear' } },
    ] },
    directed: { name: 'Directed', seats: 5, seed: 41, period: 16, settings: { ttlScale: 1.5 }, steps: [
      { t: 0.3, action: say('s0', 'so… who broke the build?', 'auto', null) },
      { t: 1.9, action: say('s1', 'Cam pushed last', 'auto', toSeat('s2')) },
      { t: 3.5, action: say('s2', 'I only touched the docs!', 'auto', toMsg('m2')) },
      { t: 5.1, action: say('s3', 'CI says Friday, 4:59pm', 'auto', toMsg('m1')) },
      { t: 6.8, action: say('s4', 'ah. that is a red flag', 'auto', toSeat('s3')) },
      { t: 8.6, action: say('s0', 'I deployed at 4:58', 'whisper', toMsg('m4')) },
      { t: 14.4, action: { type: 'clear' } },
    ] },
    stacking: { name: 'Stacking', seats: 3, seed: 17, period: 24, settings: { ttlScale: 2 }, steps: [].concat(...['push', 'orbit', 'replace'].map((mode, i) => {
      const o = i * 8;
      return [
        { t: o + 0.0, action: { type: 'settings', settings: { stacking: mode } } },
        { t: o + 0.0, action: { type: 'caption', text: 'stacking · ' + mode } },
        { t: o + 0.4, action: say('s0', 'first thought', 'auto', null) },
        { t: o + 1.4, action: say('s0', 'second thought', 'auto', null) },
        { t: o + 2.4, action: say('s0', 'actually, a third', 'auto', null) },
        { t: o + 3.6, action: say('s1', 'take your time', 'auto', toSeat('s0')) },
        { t: o + 4.6, action: say('s0', 'ok. final answer.', 'auto', null) },
        { t: o + 7.0, action: { type: 'clear' } },
      ];
    })) },
    practical: { name: 'Practical', seats: 4, seed: 29, period: 22, settings: {}, steps: [
      { t: 0.3, action: say('s0', '/poll Friday lunch? | Ramen | Tacos | Salad bar', 'auto', null) },
      { t: 1.7, action: { type: 'vote', seat: 's1', msg: 'm1', option: 0 } },
      { t: 2.2, action: { type: 'vote', seat: 's2', msg: 'm1', option: 1 } },
      { t: 2.7, action: { type: 'vote', seat: 's3', msg: 'm1', option: 0 } },
      { t: 3.6, action: say('s1', 'menu for the ramen place https://example.com/menus/ramen-friday', 'auto', null) },
      { t: 5.6, action: { type: 'pin', msg: 'm1' } },
      { t: 5.8, action: { type: 'hold', msg: 'm1', on: true } },
      { t: 6.4, action: { type: 'pin', msg: 'm2' } },
      { t: 7.6, action: say('s2', 'pinned both, holding the poll. vote by noon', 'auto', null) },
      { t: 8.6, action: { type: 'vote', seat: 's0', msg: 'm1', option: 0 } },
      { t: 9.6, action: say('s3', 'ramen it is 🍜', 'auto', toMsg('m1')) },
      { t: 10.6, action: { type: 'react', seat: 's2', msg: 'm4', emoji: '🎉' } },
      { t: 17.5, action: { type: 'hold', msg: 'm1', on: false } },
      { t: 20.6, action: { type: 'clear' } },
    ] },
  });

  // ═════════════════════════════ EDGE: text rasteriser ═════════════════════════════
  const F_SANS = '"Instrument Sans", system-ui, sans-serif';
  const F_SERIF = '"Instrument Serif", Georgia, serif';
  const F_MONO = '"JetBrains Mono", ui-monospace, monospace';
  const F_EMOJI = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  const STYLES = {
    plain: { family: F_SANS, weight: 500, italic: false, px: 17, lh: 23, color: '#17181d', maxW: 250, pad: [16, 11], align: 'left', dark: false },
    whisper: { family: F_SERIF, weight: 400, italic: true, px: 19, lh: 23, color: 'rgba(226,228,242,0.92)', maxW: 230, pad: [18, 12], align: 'left', dark: true },
    shout: { family: '"Anton", Impact, sans-serif', weight: 400, italic: false, px: 26, lh: 31, color: '#141414', maxW: 260, pad: [18, 12], align: 'center', upper: true, dark: false },
    slam: { family: '"Anton", Impact, sans-serif', weight: 400, italic: false, px: 34, lh: 38, color: '#0c0c0c', maxW: 260, pad: [20, 12], align: 'center', upper: true, dark: false },
    smoke: { family: F_SERIF, weight: 400, italic: true, px: 22, lh: 26, color: '#f1eee6', maxW: 240, pad: [24, 18], align: 'center', dark: true, shadow: 'rgba(255,255,255,0.35)' },
    spooky: { family: '"Creepster", fantasy', weight: 400, italic: false, px: 24, lh: 29, color: '#bfff9f', maxW: 250, pad: [22, 15], align: 'center', dark: true, shadow: 'rgba(120,255,90,0.7)' },
  };
  // A message's "look" layers on top of its delivery style: font family (scaled to similar visual size), weight, slant, colour.
  function lookFont(st, look) {
    const lf = look === null || look.font === 'default' ? null : LOOK_FONTS[look.font];
    const scale = lf === null ? 1 : lf.scale;
    const italic = st.italic || (look !== null && look.italic);
    const weight = look !== null && look.bold ? 700 : st.weight;
    const px = Math.round(st.px * scale);
    return { font: `${italic ? 'italic ' : ''}${weight} ${px}px ${lf === null ? st.family : lf.family}`, lh: Math.round(st.lh * scale), px };
  }
  function lookColor(base, dark, look) {
    if (look === null || look.color === 'default') return base;
    const c = LOOK_COLORS[look.color];
    return dark ? c.onDark : c.onLight;
  }
  const FONTS_TO_LOAD = [...new Set([
    ...Object.values(STYLES).map((s) => lookFont(s, null).font),
    ...Object.values(LOOK_FONTS).map((f) => `400 20px ${f.family}`),
    `600 16px ${F_SANS}`, `400 12px ${F_MONO}`, `500 12px ${F_MONO}`,
  ])];

  function createTextCache(dpr, onEvict) {
    const scratch = document.createElement('canvas').getContext('2d');
    if (!scratch) throw new Error('2D canvas is unavailable; cannot rasterise chat text');
    const map = new Map();
    let frameNo = 0;
    const width = (font, s) => { scratch.font = font; return scratch.measureText(s).width; };
    function wrap(font, text, maxW, maxLines) {
      const words = text.split(/\s+/).filter((w) => w.length > 0);
      const lines = [];
      let cur = '';
      const pushWord = (w) => {
        if (width(font, w) <= maxW) { cur = w; return; }
        let piece = '';
        for (const g of graphemes(w)) { if (width(font, piece + g) > maxW && piece) { lines.push(piece); piece = g; } else piece += g; }
        cur = piece;
      };
      for (const w of words) {
        if (!cur) { pushWord(w); continue; }
        const test = cur + ' ' + w;
        if (width(font, test) <= maxW) cur = test; else { lines.push(cur); pushWord(w); }
      }
      if (cur) lines.push(cur);
      if (maxLines !== undefined && lines.length > maxLines) { const kept = lines.slice(0, maxLines); kept[maxLines - 1] = ellipsize(font, kept[maxLines - 1] + '…', maxW); return kept; }
      return lines;
    }
    function ellipsize(font, s, maxW) {
      if (width(font, s) <= maxW) return s;
      const g = graphemes(s.replace(/…$/, ''));
      while (g.length > 0 && width(font, g.join('') + '…') > maxW) g.pop();
      return g.join('') + '…';
    }
    function chipsOps(reactions, x, y, dark, ops) {
      let cx = x;
      for (const [e, n] of reactions) {
        const label = String(n);
        const w = 10 + width(`15px ${F_EMOJI}`, e) + 5 + width(`500 12px ${F_MONO}`, label) + 10;
        ops.push({ t: 'rect', x: cx, y, w, h: 24, r: 12, fill: dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)' });
        ops.push({ t: 'text', font: `15px ${F_EMOJI}`, color: '#000', x: cx + 10, y: y + 12.5, s: e, align: 'left' });
        ops.push({ t: 'text', font: `500 12px ${F_MONO}`, color: dark ? '#ECEAE3' : '#2a2b31', x: cx + w - 10, y: y + 12.5, s: label, align: 'right' });
        cx += w + 6;
      }
      return cx - x - 6;
    }
    const chipsWidth = (reactions) => reactions.reduce((acc, [e, n]) => acc + 25 + width(`15px ${F_EMOJI}`, e) + width(`500 12px ${F_MONO}`, String(n)) + 6, -6);

    function layoutSpec(spec) {
      const ops = [], regions = [];
      switch (spec.kind) {
        case 'text': {
          const st = STYLES[spec.effect];
          if (!st) bug('no style for effect ' + spec.effect);
          const lk = lookFont(st, spec.look);
          const color = lookColor(st.color, st.dark, spec.look);
          const strike = spec.look !== null && spec.look.strike;
          const text = st.upper ? spec.text.toUpperCase() : spec.text;
          const lines = wrap(lk.font, text, st.maxW);
          const tw = Math.max(...lines.map((l) => width(lk.font, l)));
          const hasR = spec.reactions.length > 0;
          const w = Math.ceil(Math.max(44, Math.max(tw, hasR ? chipsWidth(spec.reactions) : 0) + st.pad[0] * 2));
          const h = Math.ceil(Math.max(44, lines.length * lk.lh + st.pad[1] * 2 + (hasR ? 30 : 0)));
          lines.forEach((l, i) => ops.push({ t: 'text', font: lk.font, color, x: st.align === 'center' ? w / 2 : st.pad[0], y: st.pad[1] + lk.lh * (i + 0.5) + 1, s: l, align: st.align, shadow: st.shadow, strike: strike ? Math.max(1.5, lk.px * 0.08) : 0 }));
          if (hasR) chipsOps(spec.reactions, st.align === 'center' ? (w - chipsWidth(spec.reactions)) / 2 : st.pad[0], h - st.pad[1] - 24, st.dark, ops);
          return { w, h, ops, regions };
        }
        case 'emoji': {
          const font = `62px ${F_EMOJI}`;
          const w = Math.ceil(width(font, spec.text) + 20);
          ops.push({ t: 'text', font, color: '#000', x: w / 2, y: 42, s: spec.text, align: 'center' });
          return { w, h: 84, ops, regions };
        }
        case 'link': return spec.compact ? compactLink(spec, ops, regions) : linkCard(spec, ops, regions);
        case 'poll': return spec.compact ? compactPoll(spec, ops, regions) : pollCard(spec, ops, regions);
        case 'initial': {
          const s = spec.size;
          ops.push({ t: 'text', font: `600 ${Math.round(s * 0.44)}px ${F_SANS}`, color: 'rgba(12,12,16,0.86)', x: s / 2, y: s / 2 + 1, s: spec.text, align: 'center' });
          return { w: s, h: s, ops, regions };
        }
        case 'label': {
          const font = `600 13px ${F_SANS}`;
          const w = Math.ceil(width(font, spec.text) + 12);
          ops.push({ t: 'text', font, color: spec.me ? '#FFC870' : '#CFCDC5', x: w / 2, y: 10.5, s: spec.text, align: 'center' });
          return { w, h: 21, ops, regions };
        }
        case 'caption': {
          const font = `500 12px ${F_MONO}`;
          const s = spec.text.toUpperCase();
          const w = Math.ceil(width(font, s) + 28);
          ops.push({ t: 'rect', x: 0.5, y: 0.5, w: w - 1, h: 27, r: 14, fill: 'rgba(255,255,255,0.07)', stroke: 'rgba(255,255,255,0.16)' });
          ops.push({ t: 'text', font, color: '#D8D5CC', x: w / 2, y: 14.5, s, align: 'center' });
          return { w, h: 28, ops, regions };
        }
        case 'topic': {
          const font = `600 12px ${F_SANS}`;
          const s = spec.text.toUpperCase().split('').join(' ');
          const w = Math.ceil(width(font, s) + 40);
          ops.push({ t: 'rect', x: 0.5, y: 0.5, w: w - 1, h: 29, r: 15, fill: 'rgba(8,8,12,0.55)', stroke: 'rgba(255,255,255,0.22)' });
          ops.push({ t: 'text', font: `500 9px ${F_MONO}`, color: '#A3A2AC', x: 14, y: 15.5, s: '●', align: 'left' });
          ops.push({ t: 'text', font, color: '#F3F1EA', x: w / 2 + 6, y: 15.5, s, align: 'center' });
          return { w, h: 30, ops, regions };
        }
        case 'emojiSprite': {
          ops.push({ t: 'text', font: `52px ${F_EMOJI}`, color: '#000', x: 32, y: 35, s: spec.emoji, align: 'center' });
          return { w: 64, h: 64, ops, regions };
        }
        default: bug('no rasteriser for spec kind ' + spec.kind);
      }
    }
    function header(label, spec, W, pad, ops, regions) {
      ops.push({ t: 'text', font: `500 11px ${F_MONO}`, color: '#A3A2AC', x: pad, y: pad + 8, s: label, align: 'left' });
      const px = W - pad - 24, py = pad - 4;
      ops.push({ t: 'pin', x: px, y: py, s: 24, filled: spec.pinned, color: spec.color });
      regions.push({ kind: 'pin', x: px - 4, y: py - 4, w: 32, h: 32 });
      return pad + 26;
    }
    function linkCard(spec, ops, regions) {
      const W = 276, pad = 14;
      let y = header('LINK', spec, W, pad, ops, regions);
      if (spec.text) {
        const base = { family: F_SANS, weight: 400, italic: false, px: 15, lh: 20 };
        const lk = lookFont(base, spec.look);
        const lines = wrap(lk.font, spec.text, W - pad * 2);
        const strike = spec.look !== null && spec.look.strike ? Math.max(1.5, lk.px * 0.08) : 0;
        lines.forEach((l, i) => ops.push({ t: 'text', font: lk.font, color: lookColor('#ECEAE3', true, spec.look), x: pad, y: y + 10 + i * lk.lh, s: l, align: 'left', strike }));
        y += lines.length * lk.lh + 8;
      }
      ops.push({ t: 'rect', x: pad, y, w: 42, h: 42, r: 10, fill: spec.color });
      ops.push({ t: 'text', font: `600 19px ${F_SANS}`, color: 'rgba(12,12,16,0.88)', x: pad + 21, y: y + 22, s: spec.link.domain.charAt(0).toUpperCase(), align: 'center' });
      ops.push({ t: 'text', font: `400 12px ${F_MONO}`, color: '#A3A2AC', x: pad + 54, y: y + 9, s: ellipsize(`400 12px ${F_MONO}`, spec.link.domain, W - pad * 2 - 54), align: 'left' });
      const tf = `600 15px ${F_SANS}`;
      const tl = wrap(tf, spec.link.title, W - pad * 2 - 54, 2);
      tl.forEach((l, i) => ops.push({ t: 'text', font: tf, color: '#F3F1EA', x: pad + 54, y: y + 29 + i * 19, s: l, align: 'left' }));
      y += Math.max(42, 20 + tl.length * 19) + 12;
      if (spec.reactions.length) { chipsOps(spec.reactions, pad, y, true, ops); y += 30; }
      return { w: W, h: Math.ceil(y + pad - 10), ops, regions };
    }
    function pollCard(spec, ops, regions) {
      const W = 292, pad = 14, inner = W - pad * 2;
      const p = spec.poll;
      let y = header(`POLL · ${p.total} ${p.total === 1 ? 'VOTE' : 'VOTES'}`, spec, W, pad, ops, regions);
      const qf = `600 16px ${F_SANS}`;
      const ql = wrap(qf, p.question, inner);
      ql.forEach((l, i) => ops.push({ t: 'text', font: qf, color: '#F3F1EA', x: pad, y: y + 10 + i * 21, s: l, align: 'left' }));
      y += ql.length * 21 + 10;
      const max = Math.max(1, ...p.counts);
      p.options.forEach((o, i) => {
        const n = p.counts[i];
        ops.push({ t: 'rect', x: pad, y, w: inner, h: 36, r: 9, fill: 'rgba(255,255,255,0.06)' });
        if (n > 0) ops.push({ t: 'rect', x: pad, y, w: Math.max(18, inner * (n / Math.max(p.total, 1))), h: 36, r: 9, fill: rgba(spec.color, n === max ? 0.55 : 0.32) });
        ops.push({ t: 'text', font: `500 14px ${F_SANS}`, color: '#F3F1EA', x: pad + 12, y: y + 18.5, s: ellipsize(`500 14px ${F_SANS}`, o, inner - 60), align: 'left' });
        ops.push({ t: 'text', font: `500 12px ${F_MONO}`, color: '#D8D6CF', x: pad + inner - 12, y: y + 18.5, s: String(n), align: 'right' });
        regions.push({ kind: 'vote', option: i, x: pad, y, w: inner, h: 36 });
        y += 42;
      });
      // Cancel closes the poll; Save keeps its result as an outcome of the current topic, then closes it.
      const bh = 30, sw = 108, cw = 76;
      ops.push({ t: 'text', font: `400 10px ${F_MONO}`, color: '#A3A2AC', x: pad, y: y + bh / 2, s: 'TAP TO VOTE', align: 'left' });
      ops.push({ t: 'rect', x: W - pad - sw - 8 - cw, y, w: cw, h: bh, r: 8, fill: 'rgba(255,255,255,0.06)', stroke: 'rgba(255,255,255,0.22)' });
      ops.push({ t: 'text', font: `500 12px ${F_SANS}`, color: '#E6E4DD', x: W - pad - sw - 8 - cw / 2, y: y + bh / 2 + 0.5, s: 'Cancel', align: 'center' });
      regions.push({ kind: 'pollCancel', x: W - pad - sw - 8 - cw, y, w: cw, h: bh });
      ops.push({ t: 'rect', x: W - pad - sw, y, w: sw, h: bh, r: 8, fill: rgba(spec.color, 0.9) });
      ops.push({ t: 'text', font: `600 12px ${F_SANS}`, color: 'rgba(12,12,16,0.9)', x: W - pad - sw / 2, y: y + bh / 2 + 0.5, s: 'Save outcome', align: 'center' });
      regions.push({ kind: 'pollSave', x: W - pad - sw, y, w: sw, h: bh });
      y += bh + 6;
      if (spec.reactions.length) { chipsOps(spec.reactions, pad, y + 4, true, ops); y += 32; }
      return { w: W, h: Math.ceil(y + pad - 2), ops, regions };
    }
    function compactLink(spec, ops, regions) {
      const W = 220, pad = 10;
      ops.push({ t: 'rect', x: pad, y: pad, w: 30, h: 30, r: 8, fill: spec.color });
      ops.push({ t: 'text', font: `600 14px ${F_SANS}`, color: 'rgba(12,12,16,0.88)', x: pad + 15, y: pad + 16, s: spec.link.domain.charAt(0).toUpperCase(), align: 'center' });
      const tf = `600 13px ${F_SANS}`;
      ops.push({ t: 'text', font: tf, color: '#F3F1EA', x: pad + 40, y: pad + 8, s: ellipsize(tf, spec.link.title, W - pad * 2 - 40 - 28), align: 'left' });
      ops.push({ t: 'text', font: `400 10px ${F_MONO}`, color: '#A3A2AC', x: pad + 40, y: pad + 23, s: ellipsize(`400 10px ${F_MONO}`, spec.link.domain, W - pad * 2 - 40 - 28), align: 'left' });
      ops.push({ t: 'pin', x: W - pad - 20, y: pad + 3, s: 20, filled: true, color: spec.color });
      regions.push({ kind: 'pin', x: W - pad - 26, y: pad - 3, w: 32, h: 32 });
      return { w: W, h: 50, ops, regions };
    }
    function compactPoll(spec, ops, regions) {
      const W = 220, pad = 10, inner = W - pad * 2;
      const p = spec.poll;
      const qf = `600 13px ${F_SANS}`;
      ops.push({ t: 'text', font: qf, color: '#F3F1EA', x: pad, y: pad + 9, s: ellipsize(qf, p.question, inner - 28), align: 'left' });
      ops.push({ t: 'pin', x: W - pad - 20, y: pad - 1, s: 20, filled: true, color: spec.color });
      regions.push({ kind: 'pin', x: W - pad - 26, y: pad - 7, w: 32, h: 32 });
      let y = pad + 24;
      const max = Math.max(1, ...p.counts);
      p.options.forEach((o, i) => {
        const n = p.counts[i];
        ops.push({ t: 'rect', x: pad, y, w: inner, h: 22, r: 6, fill: 'rgba(255,255,255,0.06)' });
        if (n > 0) ops.push({ t: 'rect', x: pad, y, w: Math.max(12, inner * (n / Math.max(p.total, 1))), h: 22, r: 6, fill: rgba(spec.color, n === max ? 0.55 : 0.32) });
        ops.push({ t: 'text', font: `500 12px ${F_SANS}`, color: '#F3F1EA', x: pad + 8, y: y + 11.5, s: ellipsize(`500 12px ${F_SANS}`, o, inner - 40), align: 'left' });
        ops.push({ t: 'text', font: `500 11px ${F_MONO}`, color: '#D8D6CF', x: pad + inner - 8, y: y + 11.5, s: String(n), align: 'right' });
        regions.push({ kind: 'vote', option: i, x: pad, y, w: inner, h: 22 });
        y += 26;
      });
      return { w: W, h: y + pad - 4, ops, regions };
    }
    function rr(ctx, x, y, w, h, r) {
      const rad = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rad, y); ctx.arcTo(x + w, y, x + w, y + h, rad); ctx.arcTo(x + w, y + h, x, y + h, rad);
      ctx.arcTo(x, y + h, x, y, rad); ctx.arcTo(x, y, x + w, y, rad); ctx.closePath();
    }
    function paint(l) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(l.w * dpr)); c.height = Math.max(1, Math.ceil(l.h * dpr));
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.textBaseline = 'middle';
      for (const op of l.ops) {
        if (op.t === 'text') {
          ctx.font = op.font; ctx.fillStyle = op.color; ctx.textAlign = op.align;
          if (op.shadow) { ctx.shadowColor = op.shadow; ctx.shadowBlur = 10; } else { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; }
          ctx.fillText(op.s, op.x, op.y);
          if (op.strike) {
            const tw = ctx.measureText(op.s).width;
            const x0 = op.align === 'center' ? op.x - tw / 2 : op.align === 'right' ? op.x - tw : op.x;
            ctx.shadowBlur = 0; ctx.fillRect(x0, op.y - op.strike / 2 + 1, tw, op.strike);
          }
        } else if (op.t === 'rect') {
          ctx.shadowBlur = 0; rr(ctx, op.x, op.y, op.w, op.h, op.r); ctx.fillStyle = op.fill; ctx.fill();
          if (op.stroke) { ctx.strokeStyle = op.stroke; ctx.lineWidth = 1; ctx.stroke(); }
        } else if (op.t === 'pin') {
          const { x, y, s } = op;
          ctx.shadowBlur = 0;
          ctx.save(); ctx.translate(x + s / 2, y + s / 2); ctx.rotate(0.6); ctx.translate(-s / 2, -s / 2);
          ctx.lineWidth = 1.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
          ctx.strokeStyle = op.filled ? op.color : '#A3A2AC'; ctx.fillStyle = op.color;
          ctx.beginPath(); ctx.moveTo(s * 0.5, s * 0.62); ctx.lineTo(s * 0.5, s * 0.94); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(s * 0.22, s * 0.62); ctx.lineTo(s * 0.78, s * 0.62); ctx.stroke();
          rr(ctx, s * 0.33, s * 0.1, s * 0.34, s * 0.52, 3);
          if (op.filled) ctx.fill(); ctx.stroke();
          ctx.restore();
        } else bug('paint op ' + op.t);
      }
      return c;
    }
    return {
      get(spec) {
        let e = map.get(spec.key);
        if (!e) {
          const l = layoutSpec(spec);
          e = { key: spec.key, w: l.w, h: l.h, regions: l.regions, canvas: paint(l), tex: null, used: frameNo };
          map.set(spec.key, e);
        }
        e.used = frameNo;
        return e;
      },
      emoji(ch) { return this.get(plainSpec({ kind: 'emojiSprite', emoji: ch })); },
      sweep() { frameNo++; if (frameNo % 120 !== 0) return; for (const [k, e] of map) if (frameNo - e.used > 240) { onEvict(e); map.delete(k); } },
      invalidate() { for (const e of map.values()) onEvict(e); map.clear(); },
    };
  }

  // ═════════════════════════════ EDGE: WebGL renderer ═════════════════════════════
  const GLSL_NOISE = `
float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x), u.y); }
float fbm(vec2 p){ float v=0., a=.5; for(int i=0;i<5;i++){ v+=a*noise(p); p=p*2.03+vec2(1.7,9.2); a*=.5; } return v; }
vec4 over(vec4 top, vec4 under){ return top + under*(1.-top.a); }
`;
  const VS_QUAD = `#version 300 es
layout(location=0) in vec2 aPos;
uniform vec4 uRect; uniform vec2 uRes;
out vec2 vPx;
void main(){ vec2 px = uRect.xy + aPos*uRect.zw; vPx = px; vec2 c = px/uRes*2.0-1.0; gl_Position = vec4(c.x, -c.y, 0., 1.); }`;
  const FS_BG = `#version 300 es
precision highp float;
in vec2 vPx; out vec4 o;
uniform vec2 uRes, uCenter; uniform float uTime, uR, uSmoke, uSpooky; uniform vec4 uShock[4]; uniform int uShocks;
uniform vec2 uHullC; uniform vec2 uHullP[12]; uniform int uHullN; uniform float uHullR, uHullA;
// topic layer: 0 = the default room; moods 1 colour 2 rain 3 sky 4 sunset; tables 1 colour 2 felt 3 wood 4 marble 5 photo 6 balls 7 ocean 8 smoke
uniform int uMood, uTable; uniform vec3 uMoodColor, uTableColor; uniform sampler2D uImage; uniform float uLayerAlpha, uActivity;
uniform vec3 uBalls[36]; uniform int uBallN; uniform vec4 uImp[8]; uniform int uImpN;
// per-effect theme settings (see Schemas.ThemeFx): backdrop x/y, circle x..w; three accent colours
uniform vec2 uMoodFx; uniform vec4 uTableFx; uniform vec3 uAccent[3];
${GLSL_NOISE}
float sdSeg(vec2 p, vec2 a, vec2 b){ vec2 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/max(dot(ba,ba),1e-4),0.,1.); return length(pa-ba*h); }
float sminH(float a, float b, float k){ float h=clamp(.5+.5*(b-a)/k,0.,1.); return mix(b,a,h) - k*h*(1.-h); }
vec3 hsv(float h, float s, float v){ vec3 k = clamp(abs(mod(h*6.+vec3(0.,4.,2.),6.)-3.)-1.,0.,1.); return v*mix(vec3(1.),k,s); }
vec3 moodBg(vec2 p, float r){
  vec2 uv = p/uRes;
  if (uMood==1) return mix(uMoodColor*.45, uMoodColor*1.05, smoothstep(1.6, 0., r));
  if (uMood==2){
    vec3 c = mix(uMoodColor*.55, uMoodColor*.85 + vec3(.02,.03,.05), uv.y);
    float rain = 0.;
    for (int i=0;i<3;i++){ float fi = float(i); float sc = 1. + fi*.7;
      vec2 q = vec2((p.x + p.y*.18)*sc/9., (p.y*sc + uTime*(700. + fi*260.)*(.35 + 1.3*uMoodFx.y))/110.);
      vec2 id = floor(q); float h = hash(id + fi*17.); vec2 f = fract(q);
      float dens = (.05 + .45*uMoodFx.x) + .4*uActivity;
      rain += smoothstep(.09, 0., abs(f.x - .5 - (h-.5)*.7)) * smoothstep(0., .5, f.y) * smoothstep(1., .55, f.y) * step(h, dens) * (.22 - fi*.05); }
    return c + vec3(.6,.7,.85)*rain; }
  if (uMood==3){
    vec3 top = mix(vec3(.10,.20,.38), uMoodColor, .35);
    vec3 c = mix(top, vec3(.42,.55,.68), smoothstep(0., 1., uv.y));
    float cl = fbm(vec2(p.x*.0025 + uTime*.04*uMoodFx.y*(1. + uActivity*3.), p.y*.005 + uTime*.002));
    float lo = mix(.62, .3, uMoodFx.x); // more cover → clouds start at thinner noise
    c = mix(c, vec3(.86,.88,.92), smoothstep(lo, lo + .35, cl)*.6);
    return c*.6; }
  if (uMood==4){
    float y = uv.y;
    vec3 c = y < .6 ? mix(vec3(.20,.10,.30), vec3(.92,.45,.22), smoothstep(0., .6, y)) : mix(vec3(.92,.45,.22), vec3(.25,.08,.18), smoothstep(.6, 1., y));
    c = mix(c, uMoodColor, .2);
    float sd = length(p - vec2(.5*uRes.x, .66*uRes.y));
    c += vec3(1.,.6,.3)*exp(-sd/(50. + 90.*uMoodFx.x))*(.2 + 1.*uMoodFx.x);
    float cl = fbm(vec2(p.x*.003 + uTime*.01*(1. + uActivity*2.), p.y*.02));
    c = mix(c, c*.55, smoothstep(.55, .8, cl)*smoothstep(.75, .3, y));
    return c*.68; }
  return vec3(0.);
}
float waveH(vec2 tp){
  float ts = uTime*(.3 + 1.4*uTableFx.y);
  float h = sin(dot(tp, vec2(4., 2.5)) + ts*1.3)*.25 + sin(dot(tp, vec2(-3., 5.)) + ts*1.7)*.18 + (fbm(tp*3. + ts*.15) - .5)*.5;
  for (int i=0;i<8;i++){ if (i>=uImpN) break; vec4 im = uImp[i];
    vec2 ip = (im.xy - uCenter)/uR; float dist = length(tp - ip); float age = im.z;
    h += sin(dist*28. - age*9.) * exp(-age*.9) * exp(-dist*2.) * im.w * .9 * smoothstep(age*.35 + .12, age*.35 - .04, dist); }
  return h*(1. + uActivity*.6)*(.3 + 1.4*uTableFx.x);
}
vec3 tableSurf(vec2 p, vec2 d, float r){
  vec3 tc = uTableColor; vec2 tp = d/uR;
  if (uTable==1) return tc*(.55 + .25*smoothstep(.6, 0., r));
  if (uTable==2) return tc*(.5 + .2*smoothstep(.6, 0., r))*(.92 + .12*noise(p*.9));
  if (uTable==3){ float w = fbm(tp*vec2(1.2, 4.))*.35; float g = fract((tp.x + w)*7. + .15*sin(tp.y*3.));
    float grain = noise(vec2(p.x*.6, p.y*.04));
    return mix(tc*.5, tc*.88, smoothstep(.0, .85, g)*(.85 + .15*grain))*(.92 + .08*noise(p*vec2(.03, .8))); }
  if (uTable==4){ float v = abs(sin(tp.x*5. + tp.y*3. + fbm(tp*3.)*6.));
    return mix(mix(tc*.95, tc*.55, pow(1.-v, 6.)), vec3(.9), .15)*.75; }
  if (uTable==5) return texture(uImage, tp/1.2 + .5).rgb*.78;
  if (uTable==6){
    vec3 c = tc*.24*(.9 + .1*noise(p*.5));
    vec3 L = normalize(vec3(-.4, -.5, .8));
    for (int i=0;i<36;i++){ if (i>=uBallN) break; vec3 b = uBalls[i];
      vec2 bp = uCenter + b.xy*uR; float br = b.z*uR;
      float sh = smoothstep(br*1.15, br*.5, length(p - bp - vec2(br*.3, br*.4)));
      c *= 1. - .4*sh;
      vec2 q = p - bp; float dd = length(q);
      if (dd < br + 1.){
        vec3 n = vec3(q/br, sqrt(max(0., 1. - dot(q,q)/(br*br))));
        int pal = int(uTableFx.x + .5); // 0 rainbow, 1 accents, 2 tones of the table colour
        vec3 bc = pal == 1 ? uAccent[i - (i/3)*3] : pal == 2 ? tc*(.55 + .9*hash(vec2(float(i), 3.1))) : mix(hsv(fract(float(i)*.618 + .07), .62, .95), tc, .15);
        float lit = .35 + .65*max(dot(n, L), 0.);
        float spec = pow(max(dot(reflect(vec3(0.,0.,-1.), n), L), 0.), 24.);
        c = mix(c, bc*lit + spec*.6, smoothstep(br + .8, br - .8, dd)); } }
    return c; }
  if (uTable==7){
    float e = .006; float h0 = waveH(tp), hx = waveH(tp + vec2(e, 0.)), hy = waveH(tp + vec2(0., e));
    vec3 n = normalize(vec3((h0 - hx)/e*.03, (h0 - hy)/e*.03, 1.));
    vec3 c = mix(tc*.3, mix(tc, vec3(.5,.8,.9), .4), clamp(.5 + .35*h0, 0., 1.));
    c += pow(max(dot(n, normalize(vec3(.3, -.5, .8))), 0.), 40.)*.7 + smoothstep(.55, .85, h0)*.35;
    return c; }
  if (uTable==8){
    vec2 q = tp;
    for (int i=0;i<8;i++){ if (i>=uImpN) break; vec4 im = uImp[i];
      vec2 dv = q - (im.xy - uCenter)/uR; float dl = length(dv) + 1e-3;
      q += dv/dl * exp(-dl*3.) * im.w * exp(-im.z*.7) * .25; }
    float sp = (.01 + .12*uTableFx.y) + .25*uActivity;
    float n1 = fbm(q*3. + vec2(uTime*sp, -uTime*sp*.7));
    float n2 = fbm(q*5. - n1*2. + uTime*sp*.5);
    float lo = mix(.62, .3, uTableFx.x); // denser → more of the noise shows as smoke
    return mix(vec3(.035), tc*1.2, smoothstep(lo, lo + .55, n2)); }
  return vec3(0.);
}
void main(){
  vec2 p = vPx; vec2 d = p - uCenter; float r = length(d)/uR;
  vec3 col = uMood == 0 ? mix(vec3(.040,.042,.055), vec3(.085,.078,.07), smoothstep(1.35, 0.0, r)) : moodBg(p, r);
  vec2 q = p;
  for (int i=0;i<4;i++){ if (i>=uShocks) break; vec4 s = uShock[i];
    vec2 sd = p - s.xy; float sr = length(sd); float front = s.z*720.;
    float w = exp(-pow((sr-front)/22., 2.)) * s.w * exp(-s.z*2.6);
    col += vec3(1.,.86,.62)*w*.22; q += (sr>0.? sd/sr : vec2(0.))*w*10.; }
  float table = smoothstep(.62, .60, r);
  if (uTable == 0) col += table*vec3(.018,.016,.012);
  else col = mix(col, tableSurf(p, d, r), table);
  col += exp(-abs(r-.61)*70.)*.06*vec3(1.,.82,.55);
  float a = atan(d.y, d.x);
  col += exp(-abs(r-1.)*90.) * step(.55, fract(a*48./6.2831853)) * .045;
  float n = fbm(q*.004 + vec2(uTime*.03, -uTime*.05));
  float n2 = fbm(q*.008 - vec2(uTime*.045) + n*1.7);
  col = mix(col, col + vec3(.55,.55,.6)*n2*.38, uSmoke);
  float flick = .88 + .12*noise(vec2(uTime*7., 1.));
  vec3 spook = col*vec3(.55,.8,.62)*flick + vec3(.05,.13,.06)*n2*(1.-smoothstep(0.,1.5,r));
  col = mix(col, spook, uSpooky);
  if (uHullA > 0.){
    float hd = 1e5;
    for (int i=0;i<12;i++){ if (i>=uHullN) break; hd = sminH(hd, sdSeg(p, uHullC, uHullP[i]) - uHullR, 70.); }
    hd += (noise(p*.02 + uTime*.3) - .5)*6.;
    vec2 hc = p - uHullC;
    float dash = step(.45, fract(atan(hc.y, hc.x)/6.2831853*64. - uTime*.35));
    float edge = smoothstep(1.6, .2, abs(hd)) * mix(.3, .95, dash);
    float wash = smoothstep(0., -80., hd)*.05 + exp(-abs(hd)/14.)*.08;
    col += vec3(1.,.71,.28)*(edge*.55 + wash)*uHullA;
  }
  float vig = smoothstep(1.25, .35, length((p-uRes*.5)/max(uRes.x,uRes.y)*1.5));
  col *= mix(mix(.5,.32,uSpooky), 1., vig);
  col += (hash(p + fract(uTime)*91.) - .5)*.018;
  o = vec4(col*uLayerAlpha, uLayerAlpha);
}`;
  const FS_SEAT = `#version 300 es
precision highp float;
in vec2 vPx; out vec4 o;
uniform vec2 uC, uFocus; uniform float uR, uGlow, uPulse, uTime, uAlpha, uTintA, uBlush, uFrost; uniform vec3 uColor, uTint; uniform sampler2D uTex;
${GLSL_NOISE}
void main(){
  vec2 d = vPx - uC; float r = length(d);
  vec4 col = vec4(0.);
  // the halo fades to exactly zero before the quad edge (uR + 72), so a strong glow never shows a box
  float halo = exp(-max(r-uR,0.)/14.) * (.10 + .55*uGlow) * step(uR-1., r) * smoothstep(uR + 70., uR + 30., r);
  col = over(vec4(uColor*halo, halo), col);
  float ph = fract(uTime*.8); float pr = uR + 8. + ph*28.;
  float pulse = smoothstep(2.5, 0., abs(r-pr)) * (1.-ph) * uPulse;
  col = over(vec4(uColor*pulse, pulse), col);
  float ring = smoothstep(1.6, .4, abs(r-(uR+6.))) * (.16 + .5*uGlow);
  col = over(vec4(uColor*ring, ring), col);
  vec2 nd = r > 0. ? d/r : vec2(0.);
  float ang = acos(clamp(dot(nd, uFocus), -1., 1.));
  float wedge = smoothstep(.55, .38, ang) * smoothstep(2.6, .9, abs(r-(uR+6.)));
  col = over(vec4(uColor*wedge, wedge), col);
  float disc = smoothstep(uR+1., uR-1., r);
  vec3 dc = mix(uColor*(.82 + .18*(-d.y/uR)), uTint, uTintA);
  if (uBlush > 0.){ // rosy cheeks
    float ck = exp(-pow(length(d - vec2(-.48*uR, .2*uR))/(.24*uR), 2.)) + exp(-pow(length(d - vec2(.48*uR, .2*uR))/(.24*uR), 2.));
    dc = mix(dc, vec3(1., .42, .55), clamp(ck*.75*uBlush, 0., 1.)); }
  vec4 lab = texture(uTex, clamp(d/(2.*uR)+.5, 0., 1.));
  vec4 dv = over(lab, vec4(dc, 1.)) * disc;
  col = over(dv, col);
  if (uFrost > 0.){ // ice shell: faceted, translucent, slightly larger than the avatar, with a bright rim and glints
    float a = atan(d.y, d.x);
    float shellR = uR*(1.24 + .07*abs(fract(a*7./6.2831853) - .5)); // jagged, crystalline outline
    float inside = smoothstep(shellR + 1., shellR - 1., r);
    float facet = step(.5, fract(a*1.6 + r*.06))*.16 + fbm(d*.12 + 3.)*.4;
    float crack = smoothstep(.03, 0., abs(fract(a*2.3 + fbm(d*.05)*1.5) - .5) - .47) * .5;
    vec3 ic = vec3(.72,.9,1.)*(.75 + facet) + crack;
    float rim = smoothstep(2.4, 0., abs(r - shellR));
    float glint = pow(max(0., 1. - length(d/uR - vec2(-.45, -.55))*2.)*1., 3.);
    vec4 ice = vec4(ic*.55, .55)*inside + vec4(vec3(.95,.99,1.)*rim, rim) + vec4(vec3(glint), glint)*inside;
    col = over(ice*uFrost, col); }
  o = col * uAlpha;
}`;
  const FS_BUBBLE = `#version 300 es
precision highp float;
in vec2 vPx; out vec4 o;
uniform vec2 uC, uHalf, uTexHalf, uTail;
uniform float uScale, uRot, uTime, uIn, uExit, uDissolve, uAlpha, uSeed, uHighlight, uAnon, uHeld, uFrost;
uniform int uEffect, uKind;
uniform vec3 uColor;
uniform sampler2D uTex;
${GLSL_NOISE}
float sdRoundBox(vec2 p, vec2 b, float r){ vec2 q = abs(p)-b+r; return length(max(q,0.)) + min(max(q.x,q.y),0.) - r; }
float sdTaper(vec2 p, vec2 a, vec2 b, float ra, float rb){ vec2 pa=p-a, ba=b-a; float h=clamp(dot(pa,ba)/max(dot(ba,ba),1e-4),0.,1.); return length(pa-ba*h) - mix(ra,rb,h); }
float smin(float a, float b, float k){ float h=clamp(.5+.5*(b-a)/k,0.,1.); return mix(b,a,h) - k*h*(1.-h); }
float shape(vec2 q){
  float r = uKind==2 ? 14. : ((uEffect==2||uEffect==3) ? 8. : min(uHalf.y, 22.));
  float d = sdRoundBox(q, uHalf, r);
  if (uEffect==2){ float a = atan(q.y/uHalf.y, q.x/uHalf.x);
    float sp = abs(fract(a*22./6.2831853 + uSeed + floor(uTime*8.)*.013) - .5)*2.;
    d -= (sp - .35)*12.; }
  if (uEffect==5){ float hem = smoothstep(.1*uHalf.y, uHalf.y, q.y);
    d += sin(q.x*.11 + uTime*2.6 + uSeed*6.)*6.*hem; d += (noise(q*.04 + uTime*.7) - .5)*4.; }
  if (uEffect==4){ d += (fbm(q*.02 + vec2(uSeed*7., -uTime*.35)) - .5)*30.; }
  float tl = length(uTail);
  if (uKind != 1 && tl > 1.){
    vec2 b = clamp(uTail, -uHalf + 16., uHalf - 16.);
    if (uEffect==1){
      d = min(d, length(q - mix(b, uTail, .62)) - 6.5);
      d = min(d, length(q - mix(b, uTail, .92)) - 3.5);
    } else if (uEffect != 4){
      vec2 tip = uTail;
      if (uEffect==5) tip += vec2(sin(uTime*3.+uSeed*5.), cos(uTime*2.3))*5.;
      float ra = (uEffect==2||uEffect==3) ? 13. : (uKind==2 ? 9. : 11.);
      d = smin(d, sdTaper(q, b, tip, ra, 1.2), uEffect==3 ? 2. : 7.);
    }
  }
  return d;
}
void main(){
  vec2 p = vPx - uC;
  float c = cos(uRot), s = sin(uRot);
  vec2 q = vec2(c*p.x + s*p.y, -s*p.x + c*p.y) / uScale;
  float aa = 1./uScale;
  float d = shape(q);
  float soft = uEffect==4 ? 9. : aa*1.2;
  float body = smoothstep(soft, -soft, d);
  vec3 fill = vec3(.955,.945,.92); float fillA = 1.;
  vec3 line = uColor; float lineW = 2.; float lineA = 1.;
  if (uKind==2){ fill = vec3(.105,.11,.14); fillA = .97; lineW = 1.5; lineA = .6; }
  else if (uKind==1){ fillA = 0.; lineA = 0.; }
  else if (uEffect==1){ fill = vec3(.78,.8,.95); fillA = .1; line = vec3(.82,.84,.96); lineW = 1.3;
    lineA = .6*step(.45, fract(atan(q.y, q.x)*7. + uTime*.2)); }
  else if (uEffect==2){ fill = vec3(1.,.83,.2); line = vec3(.07); lineW = 3.; }
  else if (uEffect==3){ fill = vec3(1.); line = vec3(.04); lineW = 4.5; }
  else if (uEffect==4){ float n = fbm(q*.035 + vec2(uSeed, -uTime*.25)); fill = mix(vec3(.12,.12,.14), vec3(.46,.46,.5), n); fillA = .9; lineA = 0.; }
  else if (uEffect==5){ fill = vec3(.06,.045,.09); fillA = .93; line = vec3(.6,1.,.5); lineW = 1.5; lineA = .9; }
  if (uAnon > .5 && uKind != 1){ // anonymous: neutral, gently marching dashed outline
    line = vec3(.75,.75,.82); lineW = max(lineW, 2.); lineA = max(lineA, .9) * step(.42, fract(atan(q.y, q.x)*9. - uTime*.4)); }
  vec4 col = vec4(0.);
  if (uKind != 1 && uEffect != 4 && uEffect != 1){
    if (uEffect==2 || uEffect==3){ float sh = smoothstep(aa, -aa, shape(q - vec2(6.,7.)))*.85; col = vec4(0.,0.,0.,sh); }
    else { float sh = smoothstep(16., -8., shape(q - vec2(0.,6.)))*.42; col = vec4(0.,0.,0.,sh); }
  }
  if (uEffect==5){ float g = exp(-max(d,0.)/9.)*.55*(.75 + .25*noise(vec2(uTime*9., uSeed*20.))) * (1.-body);
    col = over(vec4(vec3(.35,.9,.3)*g, g), col); }
  col = over(vec4(fill*fillA, fillA)*body, col);
  float ol = smoothstep(lineW*.5 + aa, lineW*.5 - aa, abs(d)) * lineA;
  col = over(vec4(line*ol, ol), col);
  if (uFrost > 0.){ // snowballed: an icy glaze with frost creeping in from the edge, a crystalline rim and a glint
    float edgeFrost = smoothstep(-26., 0., d) * (.55 + .45*fbm(q*.09 + uSeed*9.));
    vec3 ice = vec3(.82,.94,1.);
    col.rgb = mix(col.rgb, ice*col.a, clamp((.35 + .5*edgeFrost)*uFrost*body, 0., 1.));
    float rimR = smoothstep(2.6, 0., abs(d + 1.5 - 2.*abs(fract(atan(q.y, q.x)*3.) - .5)));
    float gl = pow(max(0., 1. - length(q/uHalf - vec2(-.6, -.55))*1.8), 3.);
    col = over(vec4(vec3(.95,.99,1.)*(rimR + gl)*uFrost, (rimR + gl)*uFrost*.9), col); }
  if (uHeld > 0.){ // held: a steady double amber outline with four little clamps
    float ring = smoothstep(1.6, .4, abs(d - 5.)) + smoothstep(1.2, .3, abs(d - 9.))*.55;
    float ang = atan(q.y, q.x);
    float clamp4 = smoothstep(.12, .06, abs(fract(ang/6.2831853*4. + .125) - .5) - .38) * smoothstep(3., .5, abs(d - 7.));
    float hv = clamp(ring + clamp4, 0., 1.)*.95;
    col = over(vec4(vec3(1.,.71,.28)*hv, hv), col); }
  if (uHighlight > 0.){ float rr = 6. + 3.*sin(uTime*5.); float hl = smoothstep(2.5, .6, abs(d - rr))*uHighlight;
    col = over(vec4(uColor*hl, hl), col); }
  vec2 uv = (q + uTexHalf)/(2.*uTexHalf);
  if (uEffect==5){ uv.x += sin(uv.y*16. + uTime*3.)*.006; uv.y += sin(uv.x*9. + uTime*2.2)*.012; }
  if (uEffect==4){ uv += (vec2(noise(q*.05 + uTime*.6), noise(q*.05 - uTime*.6)) - .5)*.02; }
  vec4 tx = vec4(0.);
  if (uv.x >= 0. && uv.x <= 1. && uv.y >= 0. && uv.y <= 1.){
    if (uEffect==1){ vec2 px = 1./(2.*uTexHalf);
      tx = (texture(uTex,uv)*2. + texture(uTex,uv+vec2(px.x,0.)) + texture(uTex,uv-vec2(px.x,0.)) + texture(uTex,uv+vec2(0.,px.y)) + texture(uTex,uv-vec2(0.,px.y)))/6.; }
    else tx = texture(uTex, uv);
  }
  col = over(tx, col);
  if (uEffect==3 && uExit > 0.){ vec2 cell = floor(q/14.); float h = hash(cell + uSeed*31.); col *= 1. - step(h, uExit*1.15 - .05); }
  float diss = uDissolve;
  if (uEffect==4) diss = max(diss, max(1. - uIn, uExit));
  if (diss > 0.){
    float n = fbm(q*.045 + uSeed*13.);
    float thr = diss*1.15 - .07;
    float keep = smoothstep(thr - .03, thr + .03, n);
    float edge = smoothstep(.07, 0., abs(n - thr)) * body * step(.001, diss);
    vec3 ec = uEffect==4 ? vec3(.8,.79,.76) : (uEffect==5 ? vec3(.5,1.,.4) : vec3(1.,.62,.28));
    col = over(vec4(ec, 1.)*edge*.8, col*keep);
  }
  o = col*uAlpha;
}`;
  const VS_THREAD = `#version 300 es
layout(location=0) in vec2 aPos; layout(location=1) in vec2 aUV;
uniform vec2 uRes; out vec2 vUV;
void main(){ vUV = aUV; vec2 c = aPos/uRes*2.-1.; gl_Position = vec4(c.x, -c.y, 0., 1.); }`;
  const FS_THREAD = `#version 300 es
precision highp float;
in vec2 vUV; out vec4 o;
uniform vec3 uColor; uniform float uAlpha, uTime, uLen, uGrow;
void main(){
  float u = vUV.x, v = vUV.y;
  if (u > uGrow) discard;
  float core = smoothstep(.38, .12, abs(v));
  float dash = step(.42, fract(u*uLen/15. - uTime*1.8));
  float glow = exp(-v*v*5.)*.25;
  float head = smoothstep(uGrow - .06, uGrow, u) * step(uGrow, .999);
  float a = (core*mix(.3, 1., max(dash, head)) + glow) * uAlpha;
  o = vec4(uColor*a, a);
}`;
  const FS_SPRITE = `#version 300 es
precision highp float;
in vec2 vPx; out vec4 o;
uniform vec2 uC, uHalf; uniform float uRot, uAlpha; uniform int uMode; uniform vec3 uColor; uniform sampler2D uTex;
${GLSL_NOISE}
void main(){
  vec2 p = vPx - uC; float c = cos(uRot), s = sin(uRot);
  p = vec2(c*p.x + s*p.y, -s*p.x + c*p.y);
  vec2 uv = p/(2.*uHalf) + .5;
  if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) discard;
  vec4 col;
  if (uMode==0) col = texture(uTex, uv);
  else if (uMode==1){ float d = length(p/uHalf); float a = smoothstep(1., .8, d); col = vec4(uColor*a, a); }
  else if (uMode==2){ float d = length(p/uHalf); float a = exp(-d*d*3.)*(.55 + .45*noise(p*.09 + uRot)); col = vec4(uColor*a, a); }
  else if (uMode==3){ float d = length(p/uHalf); float a = smoothstep(.16, .0, abs(d - .78)); col = vec4(uColor*a, a); }
  else { // vote arrow (points up; rotate by π for down): triangular head + stem, with a soft glow
    vec2 q = vec2(p.x, -p.y)/uHalf;
    vec2 h = q - vec2(0., .12);
    float head = max(abs(h.x)*1.15 + h.y*.66 - .48, -h.y - .2);
    float stem = max(abs(q.x) - .17, abs(q.y + .42) - .3);
    float d = min(head, stem);
    float a = smoothstep(.05, -.03, d);
    float g = exp(-max(d, 0.)*9.)*.45;
    col = vec4(uColor*(a + g*(1.-a)), max(a, g)); }
  o = col*uAlpha;
}`;

  function createRenderer(canvas, dpr) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: true, alpha: false });
    if (!gl) throw new Error('WebGL2 is not available here — the chat stage needs it');
    function compile(type, src, label) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(sh); gl.deleteShader(sh); throw new Error(`shader "${label}" failed to compile: ${log}`); }
      return sh;
    }
    function program(vs, fs, label) {
      const p = gl.createProgram();
      const v = compile(gl.VERTEX_SHADER, vs, label + '.vs'), f = compile(gl.FRAGMENT_SHADER, fs, label + '.fs');
      gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`program "${label}" failed to link: ${gl.getProgramInfoLog(p)}`);
      gl.deleteShader(v); gl.deleteShader(f);
      return { p, u: new Map() };
    }
    const P = { bg: program(VS_QUAD, FS_BG, 'bg'), seat: program(VS_QUAD, FS_SEAT, 'seat'), bubble: program(VS_QUAD, FS_BUBBLE, 'bubble'), thread: program(VS_THREAD, FS_THREAD, 'thread'), sprite: program(VS_QUAD, FS_SPRITE, 'sprite') };
    const U = (prog, name) => { let l = prog.u.get(name); if (l === undefined) { l = gl.getUniformLocation(prog.p, name); prog.u.set(name, l); } return l; };

    const quadVao = gl.createVertexArray();
    gl.bindVertexArray(quadVao);
    const qb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const threadVao = gl.createVertexArray();
    gl.bindVertexArray(threadVao);
    const tb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, tb);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);
    const SEGS = 40;
    const tdata = new Float32Array((SEGS + 1) * 2 * 4);

    function texOf(entry) {
      if (entry.tex) return entry.tex;
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, entry.canvas);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      entry.tex = t;
      return t;
    }
    const blank = { canvas: (() => { const c = document.createElement('canvas'); c.width = 1; c.height = 1; return c; })(), tex: null };
    const images = new Map(); // topic photo id → texture
    let css = { w: 0, h: 0 };

    function quad(prog, x, y, w, h) {
      gl.uniform4f(U(prog, 'uRect'), x, y, w, h);
      gl.uniform2f(U(prog, 'uRes'), css.w, css.h);
      gl.bindVertexArray(quadVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function bindTex(prog, entry) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texOf(entry)); gl.uniform1i(U(prog, 'uTex'), 0); }
    function sprite(entry, x, y, hw, hh, rot, alpha, mode, color) {
      const p = P.sprite;
      gl.uniform2f(U(p, 'uC'), x, y); gl.uniform2f(U(p, 'uHalf'), hw, hh);
      gl.uniform1f(U(p, 'uRot'), rot); gl.uniform1f(U(p, 'uAlpha'), alpha); gl.uniform1i(U(p, 'uMode'), mode);
      gl.uniform3f(U(p, 'uColor'), color[0], color[1], color[2]);
      bindTex(p, entry);
      const r = Math.hypot(hw, hh);
      quad(p, x - r, y - r, r * 2, r * 2);
    }

    function render(frame, cache) {
      if (css.w === 0) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const t = frame.t;
      // background
      let p = P.bg; gl.useProgram(p.p);
      gl.uniform2f(U(p, 'uCenter'), frame.center.x, frame.center.y);
      gl.uniform1f(U(p, 'uTime'), t); gl.uniform1f(U(p, 'uR'), frame.R);
      gl.uniform1f(U(p, 'uSmoke'), frame.atmosphere.smoke); gl.uniform1f(U(p, 'uSpooky'), frame.atmosphere.spooky);
      const sh = new Float32Array(16);
      frame.shocks.forEach((s, i) => sh.set([s.x, s.y, s.age, s.strength], i * 4));
      gl.uniform4fv(U(p, 'uShock[0]'), sh); gl.uniform1i(U(p, 'uShocks'), frame.shocks.length);
      const hull = frame.hull;
      if (hull !== null && hull.pts.length > 12) bug('hull supports at most 12 members');
      const hp = new Float32Array(24);
      if (hull !== null) hull.pts.forEach((q, i) => hp.set([q.x, q.y], i * 2));
      gl.uniform2fv(U(p, 'uHullP[0]'), hp);
      gl.uniform1i(U(p, 'uHullN'), hull === null ? 0 : hull.pts.length);
      gl.uniform2f(U(p, 'uHullC'), hull === null ? 0 : hull.c.x, hull === null ? 0 : hull.c.y);
      gl.uniform1f(U(p, 'uHullR'), hull === null ? 0 : hull.r);
      gl.uniform1f(U(p, 'uHullA'), hull === null ? 0 : hull.alpha);
      gl.uniform1f(U(p, 'uActivity'), frame.activity);
      const ip = new Float32Array(32);
      frame.imps.forEach((m, i) => ip.set([m.x, m.y, m.age, m.strength], i * 4));
      gl.uniform4fv(U(p, 'uImp[0]'), ip); gl.uniform1i(U(p, 'uImpN'), frame.imps.length);
      // topic layers: the previous topic underneath, the new one fading in on top
      for (const L of frame.layers) {
        if (L.alpha <= 0.002) continue;
        gl.uniform1i(U(p, 'uMood'), L.mood); gl.uniform1i(U(p, 'uTable'), L.table);
        gl.uniform3f(U(p, 'uMoodColor'), L.moodColor[0], L.moodColor[1], L.moodColor[2]);
        gl.uniform3f(U(p, 'uTableColor'), L.tableColor[0], L.tableColor[1], L.tableColor[2]);
        gl.uniform1f(U(p, 'uLayerAlpha'), L.alpha);
        gl.uniform2f(U(p, 'uMoodFx'), L.moodFx[0], L.moodFx[1]);
        gl.uniform4f(U(p, 'uTableFx'), L.tableFx[0], L.tableFx[1], L.tableFx[2], L.tableFx[3]);
        gl.uniform3fv(U(p, 'uAccent[0]'), new Float32Array(L.accents.flat()));
        if (L.balls.length > 36) bug('at most 36 balls');
        const bb = new Float32Array(36 * 3);
        L.balls.forEach((b, i) => bb.set(b, i * 3));
        gl.uniform3fv(U(p, 'uBalls[0]'), bb); gl.uniform1i(U(p, 'uBallN'), L.balls.length);
        gl.activeTexture(gl.TEXTURE1);
        if (L.image !== null) {
          const tex = images.get(L.image);
          if (tex === undefined) throw new Error(`topic image "${L.image}" is not loaded on this stage (images are local to this browser session)`);
          gl.bindTexture(gl.TEXTURE_2D, tex);
        } else gl.bindTexture(gl.TEXTURE_2D, texOf(blank));
        gl.uniform1i(U(p, 'uImage'), 1);
        gl.activeTexture(gl.TEXTURE0);
        quad(p, 0, 0, css.w, css.h);
      }
      // seats
      p = P.seat; gl.useProgram(p.p);
      for (const s of frame.seats) {
        gl.uniform1f(U(p, 'uAlpha'), s.alpha);
        gl.uniform3f(U(p, 'uTint'), s.tint[0], s.tint[1], s.tint[2]); gl.uniform1f(U(p, 'uTintA'), s.tintA); gl.uniform1f(U(p, 'uBlush'), s.blush); gl.uniform1f(U(p, 'uFrost'), s.frost);
        gl.uniform2f(U(p, 'uC'), s.x, s.y); gl.uniform2f(U(p, 'uFocus'), s.focus[0], s.focus[1]);
        gl.uniform1f(U(p, 'uR'), s.r); gl.uniform1f(U(p, 'uGlow'), s.glow); gl.uniform1f(U(p, 'uPulse'), s.pulse); gl.uniform1f(U(p, 'uTime'), t);
        gl.uniform3f(U(p, 'uColor'), s.color[0], s.color[1], s.color[2]);
        bindTex(p, s.initial);
        const ext = s.r + 72;
        quad(p, s.x - ext, s.y - ext, ext * 2, ext * 2);
      }
      // threads
      p = P.thread; gl.useProgram(p.p);
      gl.uniform2f(U(p, 'uRes'), css.w, css.h);
      for (const th of frame.threads) {
        for (let i = 0; i <= SEGS; i++) {
          const u = i / SEGS, iu = 1 - u;
          const bx = iu * iu * th.x0 + 2 * iu * u * th.cx + u * u * th.x1;
          const by = iu * iu * th.y0 + 2 * iu * u * th.cy + u * u * th.y1;
          let dx = 2 * iu * (th.cx - th.x0) + 2 * u * (th.x1 - th.cx), dy = 2 * iu * (th.cy - th.y0) + 2 * u * (th.y1 - th.cy);
          const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
          const w = 7;
          tdata.set([bx - dy * w, by + dx * w, u, -1, bx + dy * w, by - dx * w, u, 1], i * 8);
        }
        gl.bindVertexArray(threadVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, tb);
        gl.bufferData(gl.ARRAY_BUFFER, tdata, gl.DYNAMIC_DRAW);
        gl.uniform3f(U(p, 'uColor'), th.color[0], th.color[1], th.color[2]);
        gl.uniform1f(U(p, 'uAlpha'), th.alpha); gl.uniform1f(U(p, 'uTime'), t); gl.uniform1f(U(p, 'uLen'), th.len); gl.uniform1f(U(p, 'uGrow'), th.grow);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, (SEGS + 1) * 2);
      }
      // thread end rings
      gl.useProgram(P.sprite.p);
      for (const th of frame.threads) if (th.grow > 0.98) sprite(blank, th.x1, th.y1, 7, 7, 0, th.alpha, 3, th.color);
      // bubbles
      p = P.bubble; gl.useProgram(p.p);
      for (const b of frame.bubbles) {
        if (b.alpha <= 0.002) continue;
        gl.uniform2f(U(p, 'uC'), b.x, b.y); gl.uniform2f(U(p, 'uHalf'), b.half[0], b.half[1]);
        gl.uniform2f(U(p, 'uTexHalf'), b.texHalf[0], b.texHalf[1]); gl.uniform2f(U(p, 'uTail'), b.tail[0], b.tail[1]);
        gl.uniform1f(U(p, 'uScale'), b.scale); gl.uniform1f(U(p, 'uRot'), b.rot); gl.uniform1f(U(p, 'uTime'), t);
        gl.uniform1f(U(p, 'uIn'), b.inF); gl.uniform1f(U(p, 'uExit'), b.exitF); gl.uniform1f(U(p, 'uDissolve'), b.dissolve);
        gl.uniform1f(U(p, 'uAlpha'), b.alpha); gl.uniform1f(U(p, 'uSeed'), b.seed); gl.uniform1f(U(p, 'uHighlight'), b.highlight); gl.uniform1f(U(p, 'uAnon'), b.anon ? 1 : 0); gl.uniform1f(U(p, 'uHeld'), b.held ? 1 : 0); gl.uniform1f(U(p, 'uFrost'), b.frost);
        gl.uniform1i(U(p, 'uEffect'), b.effectId); gl.uniform1i(U(p, 'uKind'), b.kindId);
        gl.uniform3f(U(p, 'uColor'), b.color[0], b.color[1], b.color[2]);
        bindTex(p, b.entry);
        const r = (Math.max(Math.hypot(b.half[0], b.half[1]), Math.hypot(b.tail[0], b.tail[1])) + 44) * b.scale;
        quad(p, b.x - r, b.y - r, r * 2, r * 2);
      }
      // particles + labels + caption
      gl.useProgram(P.sprite.p);
      for (const q of frame.particles) {
        if (q.alpha <= 0.002) continue;
        if (q.mode === 0) sprite(cache.emoji(q.emoji), q.x, q.y, q.size / 2, q.size / 2, q.rot, q.alpha, 0, [1, 1, 1]);
        else sprite(blank, q.x, q.y, q.size / 2, q.size / 2, q.rot, q.alpha, q.mode, q.color);
      }
      for (const s of frame.seats) sprite(s.label, s.labelX, s.labelY, s.label.w / 2, s.label.h / 2, 0, 0.95 * s.alpha, 0, [1, 1, 1]);
      if (frame.caption) sprite(frame.caption.entry, frame.caption.x, frame.caption.y, frame.caption.entry.w / 2, frame.caption.entry.h / 2, 0, frame.caption.alpha, 0, [1, 1, 1]);
    }
    return {
      render,
      resize(w, h) { css = { w, h }; canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr)); },
      evict(entry) { if (entry.tex) { gl.deleteTexture(entry.tex); entry.tex = null; } },
      setImage(id, source) {
        const old = images.get(id);
        if (old !== undefined) gl.deleteTexture(old);
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        images.set(id, t);
      },
      dispose() {
        for (const t of images.values()) gl.deleteTexture(t);
        Object.values(P).forEach((x) => gl.deleteProgram(x.p));
        gl.deleteBuffer(qb); gl.deleteBuffer(tb); gl.deleteVertexArray(quadVao); gl.deleteVertexArray(threadVao);
        if (blank.tex) gl.deleteTexture(blank.tex);
        // No forced context loss: a host may hand the same <canvas> to a new stage (remount), which reuses this context.
      },
    };
  }

  // ═════════════════════════════ EDGE: stage factory ═════════════════════════════
  /**
   * Mounts a fully-running stage on a <canvas>. Returns a ready interface — no init() step.
   * opts: { model } (interactive) XOR { script } (looping study); onError(err) is required;
   *       clock?: () => seconds (defaults to performance.now — inject for deterministic tests);
   *       epoch?: clock reading that maps to stage time 0 (defaults to the clock at creation).
   */
  function createStage(canvas, opts) {
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('createStage needs a <canvas> element');
    if (!opts || typeof opts.onError !== 'function') throw new Error('createStage needs an onError(err) callback so failures are visible');
    const hasModel = opts.model !== undefined, hasScript = opts.script !== undefined;
    if (hasModel === hasScript) throw new Error('createStage needs exactly one of { model } or { script }');
    if (hasScript) checkStudy(opts.script);
    if (opts.clock !== undefined && typeof opts.clock !== 'function') throw new Error('clock must be a function returning seconds');
    const clock = opts.clock !== undefined ? opts.clock : () => performance.now() / 1000;
    const dpr = Math.min(2, window.devicePixelRatio);
    if (!(dpr > 0)) throw new Error('devicePixelRatio is not a positive number');

    const renderer = createRenderer(canvas, dpr);
    const cache = createTextCache(dpr, (e) => renderer.evict(e));
    // epoch: the clock reading that is stage time 0. A host that remounts the canvas passes the same epoch
    // so stage time (and every `at` already in its model) carries on instead of restarting at 0.
    if (opts.epoch !== undefined && !Number.isFinite(opts.epoch)) throw new Error('epoch must be a finite clock reading in seconds');
    const t0 = opts.epoch !== undefined ? opts.epoch : clock();
    const now = () => clock() - t0;
    let model = hasModel ? opts.model : null;
    let me = null; // the seat this viewer is ("you"); labels it and is what the host lets you drag
    let preview = null; // this viewer's unsaved theme preview (see setPreview), never part of the model
    let frame = null, raf = 0, visible = true, size = { w: 0, h: 0 }, disposed = false;
    let scriptMemo = { n: -1, model: null };
    const sim = createBallSim();

    const ro = new ResizeObserver((es) => { const r = es[0].contentRect; size = { w: r.width, h: r.height }; renderer.resize(size.w, size.h); draw(); }); // resizing blanks the canvas: redraw before it paints
    ro.observe(canvas);
    const io = new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; });
    io.observe(canvas);

    if (document.fonts) {
      Promise.all(FONTS_TO_LOAD.map((f) => document.fonts.load(f)))
        .then(() => { if (!disposed) cache.invalidate(); })
        .catch((e) => { if (!disposed) opts.onError(new Error('web fonts failed to load: ' + e.message)); });
    }

    function modelFor(lt) {
      const n = opts.script.steps.filter((s) => s.t <= lt).length;
      if (n !== scriptMemo.n) scriptMemo = { n, model: scriptModelAt(opts.script, lt) };
      return scriptMemo.model;
    }
    function tick() {
      raf = requestAnimationFrame(tick);
      draw();
    }
    function draw() {
      if (!visible || size.w === 0 || size.h === 0) return;
      try {
        const t = now();
        const lt = hasScript ? t % opts.script.period : t;
        const m = hasScript ? modelFor(lt) : model;
        frame = layout(m, lt, size, (spec) => cache.get(spec), me, sim, preview);
        renderer.render(frame, cache);
        cache.sweep();
      } catch (e) {
        cancelAnimationFrame(raf); raf = 0;
        opts.onError(e);
      }
    }
    raf = requestAnimationFrame(tick);

    return Object.freeze({
      now,
      model: () => { if (hasScript) throw new Error('this stage plays a script; it has no editable model'); return model; },
      setModel(m) { if (hasScript) throw new Error('this stage plays a script; it has no editable model'); model = m; },
      setMe(id) {
        if (hasScript) throw new Error('this stage plays a script; it has no viewer seat');
        if (id !== null) seatOf(model, id);
        me = id;
      },
      /**
       * Show a theme design on this stage only, in place of the room's theme — a live preview while someone edits a
       * theme (null = back to the room's own theme). Checked against the theme schema; the name may be a placeholder
       * and a photo table may have no image yet (it shows blank until one is chosen). Changing the ball pool's shape
       * restarts the preview pool; other changes apply instantly.
       */
      setPreview(design) {
        if (hasScript) throw new Error('this stage plays a script; it has no theme to preview');
        if (design === null) { preview = null; return; }
        check(Schemas.ThemeDesign, design, 'preview theme');
        if (design.image !== null && design.table !== 'photo') throw new Error('only a photo table takes an image');
        preview = Object.freeze({ design, since: preview === null ? now() : preview.since });
      },
      /** Register a picture for "photo" tables (an ImageBitmap, <img> or <canvas>). Local to this stage. */
      setImage(id, source) {
        if (typeof id !== 'string' || id.length === 0) throw new Error('setImage needs an id');
        if (!source || !(source.width > 0 && source.height > 0)) throw new Error('setImage needs a decoded image with a size');
        renderer.setImage(id, source);
      },
      hitTest(x, y) { return frame === null ? null : hitTest(frame, x, y); },
      toRoom(x, y) { if (frame === null) throw new Error('the stage has not drawn a frame yet'); return toRoom(frame, x, y); },
      /** Where a bubble was drawn in the last frame (stage CSS px), or null if it is not on stage. For hover UI. */
      bubbleBox(id) {
        if (frame === null) return null;
        const b = frame.bubbles.find((x) => x.id === id);
        return b === undefined ? null : { x: b.x, y: b.y, top: b.y - b.half[1] * b.scale, bottom: b.y + b.half[1] * b.scale, w: b.half[0] * 2 * b.scale };
      },
      seatsIn(x0, y0, x1, y1) { if (frame === null) throw new Error('the stage has not drawn a frame yet'); return seatsIn(frame, x0, y0, x1, y1); },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (raf) cancelAnimationFrame(raf);
        ro.disconnect(); io.disconnect();
        cache.invalidate(); renderer.dispose();
      },
    });
  }

  root.ChatGL = Object.freeze({
    VERSION, Schemas, Type, check, EFFECTS, SEAT_NAMES, SEAT_COLORS, DEFAULT_SETTINGS, FADE,
    LOOK_FONTS, LOOK_COLORS, MOODS, TABLES, REACTIVE_TABLES, BALL_PALETTES, MAX_SEATS, currentTopic, currentTheme, roomForSeat, levelView, seatLevel, roomTimeline, levelPath: (model, level) => levelPath(model, levelKey(level)), ZOOM_S, scoreAt, activeHold, seatGeometry, createBallSim, kicksOf, parseMessage, inferEffect, createModel, reduce, isAnon, livesOf, layout, hitTest, toRoom, seatsIn, scriptModelAt, studies,
    createStage,
  });
})(typeof window !== 'undefined' ? window : globalThis);
