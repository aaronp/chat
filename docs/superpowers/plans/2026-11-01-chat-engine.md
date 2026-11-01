# Chat Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A standalone, event-based chat engine, testable as pure data with no UI, with the WebGL UI rebuilt as a display of it.

**Architecture:** Events go in, state comes out: `apply(state, event)` folds an ordered list of events through small pieces that each own their records and refer to each other by ID. The WebGL UI turns its existing action vocabulary into events, and folds those events into the flat "stage model" its renderer already draws, so the renderer barely changes.

**Tech Stack:** Plain JavaScript ES modules (`.mjs`), no build step and no dependencies. `node:test` and `node:assert/strict`. Node 22+.

**Spec:** `docs/superpowers/specs/2026-11-01-chat-engine-design.md`. Read it first; this plan argues from it.

## Global Constraints

- `engine/` imports nothing from a view and touches no browser global except `crypto`.
- Events are JSON-serialisable and fit in 64 KiB (`MAX_EVENT_BYTES = 65536`), envelope included.
- List order is the only ordering. `at` is information and may go backwards.
- `apply` never throws for a bad event: it records a rejection and leaves state otherwise unchanged. Exceptions mean bugs.
- Unknown `kind`s and metadata keys are retained and ignored.
- No fading, pixels, seats on a ring or animation in `engine/`. "Minuted" is `webgl.*` data, never an engine concept.
- Never write "topic" for a relay channel. Topic here means a discussion subject.
- The traditional UI (`Main.dc.html`, `support.js`, `vendor/` at the repo root) is not touched. `make test` must keep running `url.test.mjs`.
- Refer to people with they/them in docs and comments.
- End every commit message with: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

## Review Focus

- The same event delivered twice, as a relay reconnect would do: the second is ignored, nothing doubles.
- A malformed event from a peer (wrong types, not an object, over 64 KiB): rejected and recorded, the chat carries on.
- An event pointing at an ID this device doesn't have, such as a reaction to an unknown message: rejected, no crash.
- A send the engine refuses, in the WebGL UI: the reason appears and the typed text stays in the box.
- A long chat: replaying 5,000 messages stays quick, so the page doesn't slow down as a conversation grows.

Each has a test in the task that owns the code.

---

## File Structure

```
engine/
  schema.mjs       Type + check, moved from chatgl.js
  chat.mjs         initialState, apply, replay; composes the pieces
  events.mjs       Envelope schema, Reject, MAX_EVENT_BYTES, event kinds → data schemas
  participants.mjs  rooms.mjs  topics.mjs  messages.mjs  polls.mjs  reactions.mjs
  ratings.mjs  pins.mjs  outcomes.mjs  settings.mjs  metadata.mjs  visibility.mjs
  body.mjs         parseBody (text → typed body), moved from parseMessage
  delivery.mjs     The shared `delivery` metadata: schema, inferEffect
  commands.mjs     Named commands: build a valid event or say why not
  store.mjs        createChat, createBus (in-memory transport)
  index.mjs        Re-exports the public API
  README.md        The API reference
  test/*.test.mjs  One per piece, plus replicas, litmus, boundaries
webgl/
  chatgl.mjs       Renamed from chatgl.js. Renderer and stage queries only
  stage-model.mjs  stageReduce: folds events into the flat model the renderer draws
  actions.mjs      translate: the page's action vocabulary → events, with screen-dependent checks
  session.mjs      createSession: store + stage model, the page's one entry point
  themes.mjs       Theme schemas and validation, moved from chatgl.js
  boot.mjs         Loads the modules, publishes globals, then loads support.js
  test/behaviour.test.mjs  Pinned WebGL behaviour, run through a driver
  test/smoke.mjs   Headless browser smoke test
```

## Shared Contracts

**Event:** `{ v: 1, id, chat, room, author, at, kind, data }`. `room` is a room ID or `null` for the main table; `at` is milliseconds. For the `room` value on each kind, see the spec's "What each event's `room` means".

**Event kinds and `data`:**

| Kind | `data` |
|---|---|
| `participant.joined` | `{ id, name }` |
| `room.started` | `{ id, parent, name, private, members }` |
| `room.membersChanged` | `{ room, members }` |
| `room.ended` / `room.maximised` / `room.closed` | `{ room }` |
| `room.updated` | `{ room, name, private }` (null keeps the current value) |
| `topic.added` | `{ id, title }` |
| `topic.set` | `{ topic }` (nullable) |
| `message.sent` | `{ id, body, target, meta }` |
| `poll.voted` | `{ message, option }` |
| `poll.closed` | `{ message }` |
| `reaction.added` | `{ message, emoji }` |
| `rating.set` | `{ message, dir }` (-1, 0, 1) |
| `pin.added` / `pin.removed` | `{ message }` |
| `outcome.added` | `{ id, topic, message }` |
| `setting.set` | `{ key, scope, value }`, scope `{ room }` or `{ participant }` |
| `metadata.set` | `{ target, key, value }` (null removes) |

`body` is `{ kind: 'text'|'emoji'|'link'|'poll', text, link, poll }`, the shape `parseMessage` returns today. `target` is `{ kind: 'participant'|'message', id }` or null. `meta` is `{ [key]: value }` or null.

**State:** `{ participants, rooms, topics, messages, polls, reactions, ratings, pins, outcomes, settings, metadata, log }`, each key owned by the piece of that name. `log` is `{ seq, seen, rejected: [{ id, kind, seq, reason }], unknown: [event] }`, owned by `chat.mjs`. `seq` counts events applied, and it's the position used for "as it stood when this was said", because `at` can't order anything.

**Piece contract:** every piece exports `initial` and `handlers`, where `handlers[kind] = (slice, event, state) => newSlice`. `state` is the state before this event. A handler rejects by throwing `new Reject(reason)`. A kind can have handlers in several pieces (`message.sent` is handled by `messages` and `metadata`), and a rejection from any of them discards all of them.

---

### Task 1: Event loop and participants

**Files:**
- Create: `engine/schema.mjs`, `engine/events.mjs`, `engine/chat.mjs`, `engine/participants.mjs`, `engine/test/chat.test.mjs`, `engine/test/participants.test.mjs`
- Modify: `Makefile` (`test` target)

**Interfaces:**
- Produces: `Type`, `check` from `schema.mjs`. `Reject`, `MAX_EVENT_BYTES`, `checkEnvelope(e)` from `events.mjs`. `initialState()`, `apply(state, event)`, `replay(events)`, `isRejected(state, eventId)` from `chat.mjs`. `participants.get(state, id)`, `participants.list(state)` from `participants.mjs`.

- [x] **Step 1: Commit the work already in the tree**: done (`c96681c` and the commit adding this plan).

- [ ] **Step 2: Write the failing tests**

`engine/test/chat.test.mjs`, with a local `ev(kind, data, over)` helper that fills the envelope:

- `same events replay to deep-equal state`
- `apply does not mutate the state it was given` (compare against a `structuredClone` taken before)
- `state survives a JSON round trip` (`JSON.parse(JSON.stringify(s))` deep-equals `s`)
- `at going backwards changes nothing`: two lists differing only in `at` order give the same `participants`
- `unknown kind is retained and otherwise ignored`: `log.unknown.length === 1`, not in `rejected`
- `a duplicate event id is ignored`: name `Ada` joins twice with one event ID; `participants.list` length 1, `log.rejected` empty
- `malformed events are rejected, never thrown`: for each of `null`, `'x'`, `{}`, `{ ...valid, at: 'soon' }`, `{ ...valid, data: { id: 5 } }`, `apply` returns and `log.rejected` grows by 1
- `an event over 64 KiB is rejected`: a `participant.joined` with padded `data` serialising over `MAX_EVENT_BYTES`
- `a non-Reject exception propagates`: a test-only handler throwing `TypeError` escapes `apply`. Export `applyWith(pieces, state, event)` to allow this

`engine/test/participants.test.mjs`:

- `a participant joins with a name and ID`
- `names are unique, case-insensitively`: `ada` after `Ada` is rejected with reason containing `already someone called`
- `names are trimmed, and blank names are rejected`
- `over 16 characters is rejected`

- [ ] **Step 3: Run to verify they fail**

Run: `node --test 'engine/test/*.test.mjs'`
Expected: FAIL, modules not found.

- [ ] **Step 4: Implement**

Move `Type`, `check` and `partial` to `schema.mjs` by copying them from `webgl/chatgl.js:20-75` (`chatgl.js` keeps its copy until Task 11 deletes it). Schemas keep their `description` and `examples`: they are the API's reference. `apply` order: envelope check, size check, duplicate check, unknown kind, data schema check, handlers. Use `new TextEncoder().encode(JSON.stringify(e)).length` for size. `log.seen` is an object keyed by event ID, not an array, so duplicate checks stay O(1).

- [ ] **Step 5: Wire up `make test`**

```make
test:
	node url.test.mjs
	node --test 'engine/test/*.test.mjs' 'webgl/test/*.test.mjs'
```

Run: `make test`. Expected: `url ok`, all engine tests PASS.

- [ ] **Step 6: Commit**: `git add engine Makefile && git commit -m "feat(engine): event loop and participants"`

### Task 2: Rooms

**Files:** Create `engine/rooms.mjs`, `engine/test/rooms.test.mjs`

**Interfaces:**
- Consumes: `Reject`, `participants.get`.
- Produces, all pure over state: `rooms.get(state, id)`, `rooms.tree(state)` (`[{ room, children }]`), `rooms.membersAt(state, id, seq)`, `rooms.tableOf(state, participantId)` (null or a maximised room ID), `rooms.activeBreakout(state, table)` (room ID or null), `rooms.roomFor(state, participantId)` (where their message goes; null = main), `rooms.pathTo(state, id)`, `rooms.isMaximisedAt(state, id, seq)`.
- Room record: `{ id, parent, name, private, members, open, startedSeq, endedSeq, startedAt, endedAt, log: [{ kind: 'start'|'members'|'open'|'close'|'end', seq, at, members }] }`.

- [ ] **Step 1: Write the failing tests**

Carry over each rule from `reduce` in `webgl/chatgl.js:691-757`, with the same reason text, because the WebGL UI shows these to people:

- `starting a breakout creates a room at that table`; `a second breakout at the same table is rejected`
- `members must be at that table`, reason contains `is at another table`; `a member listed twice is rejected`
- `a nested room needs its parent maximised`, reason contains `is not open`
- `changing members updates the room and its log`; `membersAt returns who was in it at an earlier seq`
- `ending a room ends every running room inside it`
- `maximise moves members to its own table`: `tableOf` is the room; everyone else's stays null
- `maximise needs two members and the running breakout`; `maximise twice is rejected`
- `a breakout can't start, change or end while one is maximised from that table`
- `rooms nest to any depth`: main → r1 → r2 → r3, all maximised; `pathTo(r3)` is `[r1, r2, r3]`; `tree` shows the nesting
- `closing a room closes the rooms maximised inside it`, members return to the table it opened from, and it carries on as a breakout
- `roomFor`: a member of a running breakout gets that room; a non-member gets the table's room or null
- `room.updated` renames and changes privacy; a blank name is rejected; null keeps the value

- [ ] **Step 2: Run to verify they fail**: `node --test engine/test/rooms.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `rooms.mjs`**, and register it in `chat.mjs` with its event schemas in `events.mjs`. Port `levelOfSeat`, `levelOfRoom`, `roomForSeat`, `levelPath` from `webgl/chatgl.js:473-502`.

- [ ] **Step 4: Run to verify they pass**: `node --test 'engine/test/*.test.mjs'`. Expected: PASS.

- [ ] **Step 5: Commit**: `feat(engine): rooms and their hierarchy`

### Task 3: Topics and settings

**Files:** Create `engine/topics.mjs`, `engine/settings.mjs`, `engine/test/topics.test.mjs`, `engine/test/settings.test.mjs`

**Interfaces:**
- Consumes: `rooms.get`, `participants.get`.
- Produces: `topics.list(state)`, `topics.get(state, id)`, `topics.current(state)`, `topics.at(state, seq)`. `settings.effective(state, { key, room, viewer, asOf })`, where `viewer` and `asOf` are optional.

**Known settings** (exact keys and defaults):

| Key | Default | Scope | Overridable |
|---|---|---|---|
| `anonymous.room` | `false` | room | No |
| `anonymous.self` | `false` | participant (own only) | No |
| `messages.duration` | `1` (0.25 to 4) | room | Yes |
| `messages.expiry` | `'timer'` | room | Yes |
| `messages.stacking` | `'push'` | room | Yes |
| `messages.replyKeepsAlive` | `true` | room | Yes |

Check these defaults against `DEFAULT_SETTINGS` in `webgl/chatgl.js`; if they differ, `chatgl.js` wins, since the UI must not change. Unlisted keys are stored and overridable, with `undefined` as their default.

- [ ] **Step 1: Write the failing tests**

Topics:
- `adding a topic doesn't make it current`; `setTopic makes it current`; `null clears it`; `setting the current topic again is a no-op`
- `topics.at gives the topic at an earlier seq`
- `an unknown topic is rejected`; `a blank title is rejected`; `whitespace in titles collapses`

Settings, one test per layer, using `messages.duration`:
- `default when nothing is set`; `a room's value beats the default`
- `a room inherits from its parent, up to the main table`
- `a nearer room beats its parent`
- `a viewer's override beats the room`
- `two viewers get different values, and other chat state is identical`
- `an override on a chat-affecting setting is rejected`: `anonymous.room` with `{ participant }` scope
- `someone else's override is rejected`: author ≠ the scope's participant
- `an invalid value for a known setting is rejected`: `messages.duration: 9`
- `asOf gives the room's value at that seq, but the override as it is now`
- `an unlisted key such as webgl.foo is stored, overridable and has no default`

- [ ] **Step 2: Run to verify they fail**: `node --test engine/test/topics.test.mjs engine/test/settings.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement** both pieces and register them. Store settings as `(scope, key) → [{ seq, value }]`.

- [ ] **Step 4: Run to verify they pass**: `node --test 'engine/test/*.test.mjs'`. Expected: PASS.

- [ ] **Step 5: Commit**: `feat(engine): topics and layered settings`

### Task 4: Messages and metadata

**Files:** Create `engine/messages.mjs`, `engine/metadata.mjs`, `engine/body.mjs`, `engine/delivery.mjs`, and tests for each

**Interfaces:**
- Consumes: `rooms.get`, `rooms.tableOf`, `settings.effective`, `participants.get`.
- Produces: `parseBody(text)` from `body.mjs`. `inferEffect(body)`, `DeliverySchema`, `EFFECTS` from `delivery.mjs`. `messages.get(state, id)`, `messages.inRoom(state, roomId)`, `messages.list(state)`. `metadata.get(state, target, key)`, `metadata.all(state, target)`, `metadata.target.message(id)` and `.participant(id)` and `.room(id)`, plus the constant `metadata.target.chat`. Target strings are `message:<id>`, `participant:<id>`, `room:<id>`, `chat`.
- Message record: `{ id, seq, at, author, room, body, target, anon }`.

- [ ] **Step 1: Write the failing tests**

- `a message is stored with its author, room, body and seq`
- `messages stay after any amount of time`: nothing prunes them
- `an unknown author or room is rejected`
- `a message into an ended room is accepted into that room`: the spec's "Messages that race with room changes"
- `a message is anonymous if the room's or the author's setting was on when it was sent`
- `turning anonymity off never unmasks earlier messages`
- `directing at yourself is rejected`; `directing at someone at another table is rejected`, reason contains `at another table`
- `replying to a message at another table is rejected`, reason `that bubble is at another table`
- `an unknown target ID is rejected`
- `meta on message.sent lands in metadata in the same step`: `metadata.get(s, 'message:m', 'delivery')` deep-equals what was sent
- `a rejected message writes no metadata`
- `metadata is last-write-wins per target and key`; `null removes it`
- `the engine stores unknown keys and values untouched`
- `parseBody`: move today's coverage of `/poll Q | A | B`, URLs and 1-3 emoji; `inferEffect`: ALL CAPS → shout; `!!` → slam; `(parens)` → whisper; `👻` → spooky; `~` → smoke
- `DeliverySchema accepts { effect, volume, look } and rejects an unknown effect`

- [ ] **Step 2: Run to verify they fail**: `node --test 'engine/test/*.test.mjs'`. Expected: FAIL on the new files.

- [ ] **Step 3: Implement.** Store `messages` as `{ byId, order }`, so lookups are O(1). Move `parseMessage` and `inferEffect` from `webgl/chatgl.js:322-376`, renaming the former to `parseBody`.

- [ ] **Step 4: Run to verify they pass**: `node --test 'engine/test/*.test.mjs'`. Expected: PASS.

- [ ] **Step 5: Commit**: `feat(engine): messages and metadata`

### Task 5: Things that point at messages

**Files:** Create `engine/polls.mjs`, `engine/reactions.mjs`, `engine/ratings.mjs`, `engine/pins.mjs`, `engine/outcomes.mjs`, `engine/test/references.test.mjs`

**Interfaces:**
- Consumes: `messages.get`, `topics.get`, `participants.get`.
- Produces: `polls.counts(state, msgId)` (`{ counts, total }`), `polls.isClosed(state, msgId)`. `reactions.of(state, msgId)`. `ratings.score(state, msgId)`, `ratings.of(state, msgId)`. `pins.list(state)` (active, in pin order), `pins.isPinned(state, msgId)`. `outcomes.ofTopic(state, topicId)`, `outcomes.get(state, id)`. Outcome record: `{ id, topic, message, pollResult, seq, at }`.

- [ ] **Step 1: Write the failing tests**

- `each piece rejects an unknown message ID`, with no crash, table-driven across `poll.voted`, `poll.closed`, `reaction.added`, `rating.set`, `pin.added`, `outcome.added`
- `only polls can be voted on or closed`; `voting again moves your vote`; `voting in a closed poll is rejected`; `an out-of-range option is rejected`; `closing twice is rejected`
- `a reaction must be a single emoji`; `reactions from the same person both count`
- `each person has one rating per message; the score is the sum`; `0 withdraws it`
- `pinning twice is rejected`; `unpinning something not pinned is rejected`; `a pin works however old the message is`
- `an outcome stores the message ID, plus a poll's result at that moment`: later votes don't change `pollResult`
- `a message can be an outcome of a topic once`, reason contains `already an outcome`; `it can be an outcome of two topics`; `an unknown topic is rejected`

- [ ] **Step 2: Run to verify they fail**: `node --test engine/test/references.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement** the five pieces, keyed by message ID, and register them.

- [ ] **Step 4: Run to verify they pass**: `node --test 'engine/test/*.test.mjs'`. Expected: PASS.

- [ ] **Step 5: Commit**: `feat(engine): polls, reactions, ratings, pins and outcomes`

### Task 6: Visibility

**Files:** Create `engine/visibility.mjs`, `engine/test/visibility.test.mjs`

**Interfaces:**
- Consumes: `rooms.membersAt`, `rooms.isMaximisedAt`, `rooms.pathTo`, `messages.list`.
- Produces: `visibility.canSee(state, viewerId, msgId)` (boolean), `visibility.forViewer(state, viewerId)` (`{ messages: [id], rooms: [id] }`), and `visibility.breakoutOf(state, table)` (`{ room, inside: [id], outside: [id] }` or null).

**Rule:** a viewer can see a message unless the message's room, or any room above it, was maximised when the message was said (at the message's `seq`) and the viewer wasn't a member of that room at that `seq`.

- [ ] **Step 1: Write the failing tests**

- `everyone sees main-table messages`
- `a running breakout is visible to everyone at that table`, public and private alike
- `a maximised room's messages are hidden from outsiders`
- `someone joining a maximised room doesn't see earlier messages`, and sees later ones
- `someone leaving keeps what they saw`, and doesn't see later ones
- `a breakout's messages from before it was maximised stay visible`
- `a room nested in a maximised room is hidden from people outside the outer room`
- `when a room ends, who can see its messages doesn't change`
- `every room's existence is visible, including private ones`: `forViewer(...).rooms`
- `breakoutOf reports who is in and out`

- [ ] **Step 2: Run to verify they fail**: `node --test engine/test/visibility.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement `visibility.mjs`.** It holds queries only, with no handlers.

- [ ] **Step 4: Run to verify they pass**: `node --test engine/test/visibility.test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit**: `feat(engine): visibility`

### Task 7: Commands, store and bus

**Files:** Create `engine/commands.mjs`, `engine/store.mjs`, `engine/index.mjs`, `engine/test/commands.test.mjs`, `engine/test/store.test.mjs`

**Interfaces:**
- Consumes: `apply`, every piece's API.
- Produces:
  - `commands.<name>(state, input, ctx)` returning `{ event }` or `{ error }`. `ctx` is `{ chat, newId, now }`. Names: `join, startBreakout, changeMembers, endRoom, maximise, closeRoom, updateRoom, addTopic, setTopic, say, vote, closePoll, react, rate, pin, unpin, addOutcome, setSetting, setMetadata`. Each input includes `author`.
  - `newId()`: unique across devices, built on `crypto.getRandomValues`, since `randomUUID` needs a secure context.
  - `createChat({ chat, bus, newId, now })` returning `{ state(), events(), send(event), subscribe(fn), ctx }`. `send` publishes to the bus. State only changes when the event comes back from the bus. `subscribe(fn)` calls `fn(event, before, after)`.
  - `createBus()` returning `{ publish(event), join(onEvent) }`. It delivers synchronously, in one order, to everyone.
  - `index.mjs` re-exports all of the above and every piece's query object.

- [ ] **Step 1: Write the failing tests**

- `a command returns an event that apply accepts`
- `a command that would be rejected returns the reason, and no event`: build by dry-running `apply`, so reasons have one source
- `say parses the text, fills room from roomFor, and carries delivery in meta`
- `say infers the effect when given 'auto'`
- `effects only work on text`: `say` of a poll with `effect: 'shout'` gives an error containing `works on text messages`
- `fonts and colours don't apply to polls or emoji-only messages`
- `room lifecycle, participant, topic and setting events use room null`, table-driven
- `events about a message use that message's room`, table-driven: vote, react, rate, pin, unpin, closePoll, addOutcome, `setMetadata` on a message target
- `two chats on one bus end deep-equal`
- `subscribers get the event, the state before and the state after`
- `an event that would be rejected still reaches every chat, and all record the same rejection`

- [ ] **Step 2: Run to verify they fail**: `node --test engine/test/commands.test.mjs engine/test/store.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement** `commands.mjs` around one private `build(state, kind, author, room, data, ctx)`, then `store.mjs` and `index.mjs`.

- [ ] **Step 4: Run to verify they pass**: `node --test 'engine/test/*.test.mjs'`. Expected: PASS.

- [ ] **Step 5: Commit**: `feat(engine): commands, store and in-memory bus`

### Task 8: The litmus test, boundaries and API reference

**Files:** Create `engine/test/litmus.test.mjs`, `engine/test/replicas.test.mjs`, `engine/test/boundaries.test.mjs`, `engine/README.md`

**Interfaces:**
- Consumes: the `index.mjs` public API only.

- [ ] **Step 1: Write the tests**

`litmus.test.mjs`: three chats on one bus. Ada and Bo use a `webglViewer`, and Cam uses an `htmlViewer`. These are small local functions, reading only public queries. `webglViewer` returns each visible message with `delivery`; `htmlViewer` returns text plus a `shouted` flag read from `delivery.effect`. A variant ignoring `delivery` must work too. The script: a main-table shout; Ada and Bo start a private breakout; they maximise it; Ada starts a nested breakout and maximises it with Bo; each talks at each level; then rooms close and end. Assert, at each step:

- `all three states are deep-equal`
- `each viewer sees exactly the expected messages`, listed literally by message
- `Cam sees the shout flagged, and the HTML viewer that ignores metadata still gets the text`
- `Cam sees that the rooms exist, including private ones`
- `a view-prefixed key webgl.x set by Ada is ignored by the HTML viewer and harmless to it`

`replicas.test.mjs`:
- `replicas agree on rejected events`
- `an unknown kind and key on one replica's list are harmless`
- `5,000 messages replay in under 2 seconds`

`boundaries.test.mjs`:
- `engine files import only relative engine files`: read `engine/*.mjs`, match import specifiers, assert each starts with `./`
- `engine files name no browser globals`: no `window`, `document`, `navigator`, `requestAnimationFrame`, `localStorage`, using word-boundary regexes outside comments
- `engine files say nothing of minuting`: no `minut` (case-insensitive) in `engine/*.mjs`
- `typical events fit in 64 KiB`: the largest `say` allowed by `body.mjs`, with full `delivery` meta

- [ ] **Step 2: Run them**: `node --test 'engine/test/*.test.mjs'`. Expected: PASS. A failure here is a real bug in Tasks 1-7, so fix it there.

- [ ] **Step 3: Write `engine/README.md`**: what the engine is, the event envelope, a table of kinds and their `data`, each piece's queries, a worked example from `createChat` to a query, and how to add a metadata key. Keep it under 150 lines, and link to the spec for rationale.

- [ ] **Step 4: Commit**: `test(engine): litmus test, replicas, boundaries; add API reference`

### Task 9: Pin today's WebGL behaviour

Written against today's `reduce`, before anything moves, and later run unchanged against the new code.

**Files:** Create `webgl/test/driver-legacy.mjs`, `webgl/test/behaviour.test.mjs`.

**Interfaces:**
- Produces: a driver, `{ model(), do(action, atSeconds) }`, where `do` returns `{ error }` or `{}` and `model()` returns the flat stage model. `driver-legacy.mjs` wraps `globalThis.ChatGL.reduce` after `import '../chatgl.js'`, catching errors into `{ error }`. Seat and message IDs in tests are always read back from `model()`, never hard-coded.

- [ ] **Step 1: Write `behaviour.test.mjs`**, parameterised on the driver, with these checks. Each asserts on `model()` fields and on `livesOf`, `levelView`, `seatLevel`, `roomTimeline`, `levelPath`, `currentTopic`, `currentTheme`, `isAnon`, `scoreAt`, and the error text.

- **Messages:** text, effect inference, link and poll kinds; directed at a seat; replying to a bubble; a reply to a faded bubble gives `that bubble has already faded`; `livesOf` gives the expected `dieAt` and `cause` for timer, next-speaker, both, replace and reply-keeps-alive
- **Fading:** a message leaves `model.messages` 8 s after it fades; `clear` fades everything and releases holds
- **Minuted:** minuting off → not in `history`; on → in `history` with topic, theme and room; `recordMsg` files it at the time it was said; refused if already in history; a private room's messages never count, even after the room goes public; `recordMsg` on a private message gives its current error
- **Pins:** a pin outlives its bubble (`pinArchive`, `pins`); pinning a fading bubble is refused; pinning twice is refused; unpin works after the bubble has gone
- **Holds:** hold stops fading; release lingers about 1.5 s; holding a fading bubble is refused
- **Polls:** voting moves your vote; closing fades it, even if pinned or held; voting after closing is refused
- **Ratings and shots:** `rate` scales `scoreAt`; `launch` upvote at a bubble adds a rating at landing time; fire and bomb shorten `livesOf`; snowball extends it; a shot at a person queues the right emote; hitting yourself is refused; a shot at someone at another table is refused
- **Rooms:** start, change members, end; ending cascades; maximise; nested maximise; leave closes inner rooms; `levelView` for main and for each room shows only the right seats and messages, and the breakout's dimming state; `seatLevel`; `levelPath`; `roomTimeline` events and depth
- **Anonymity:** room-wide and per-seat; `anon` is snapshotted on the message
- **Settings:** `settings` changes stacking and expiry; expiry is snapshotted per message; stacking applies live
- **Topics and themes:** add, set, no-op on same; outcomes with a poll's result frozen at that moment; a theme crossfade log entry on `setTheme`; `updateTheme` replaces; a photo table needs an image
- **Seats:** `addSeat` slides the ring (`seatsChange`); duplicate names are refused; 12 is the maximum; `moveSeat` is per level, and null recentres

- [ ] **Step 2: Run them against today's code**: `node --test 'webgl/test/*.test.mjs'`. Expected: PASS. If one fails, the test has misread today's behaviour, so fix the test.

- [ ] **Step 3: Commit**: `test(webgl): pin current chat behaviour through a driver`

### Task 10: Stage model, action translation and session

The page's vocabulary of actions stays. Each becomes events, and events fold into the same flat shape.

**Files:** Create `webgl/stage-model.mjs`, `webgl/actions.mjs`, `webgl/session.mjs`, `webgl/themes.mjs`, `webgl/test/driver-session.mjs`

**Interfaces:**
- Consumes: `engine/index.mjs`.
- Produces:
  - `createStageModel({ seed, epochMs })` returning today's `createModel` shape with no seats.
  - `stageReduce(stage, event, before, after)` returning the next stage model. `before` and `after` are engine states.
  - `translate(action, session)` returning `{ events }` or `{ error }`. `action` is today's action object, as listed in `Schemas.Actions`.
  - `createSession({ seed, epochMs, seats, newId? })` returning `{ dispatch(action | action[], atSeconds), model(), chat, participantIds() }`. `dispatch` returns `{ error }` or `{}`, and applies nothing on error, including earlier actions in a batch.
  - `driver-session.mjs` wrapping `createSession` in the Task 9 driver interface.

**Mapping:**

| Action | Events |
|---|---|
| `addSeat`, `addTopic`, `setTopic`, `say`, `vote`, `closePoll`, `react`, `rate`, `pin`, `unpin`, `addOutcome`, `breakout`, `maximise`, `leave`, `roomSettings` | The matching engine commands |
| `anon` | `setSetting` with `anonymous.room` or `anonymous.self` |
| `settings` | `setSetting` with the `messages.*` keys on the main table |
| `record` | `setSetting` with `webgl.minuted` on the main table |
| `recordMsg` | `setMetadata`, `webgl.minuted` on the message |
| `say`, when minuting is on and the room isn't private | Also `meta['webgl.minuted'] = true` |
| `hold`, `moveSeat`, `emote`, `clear`, `launch` | `setMetadata` moments: `webgl.hold`, `webgl.seatMove`, `webgl.emote`, `webgl.clear`, `webgl.shot` |
| `launch` up/down at a bubble | Also a `rate` event, with `at` set to the landing time |
| `addTheme`, `updateTheme`, `setTheme` | `setMetadata` on `chat` with `webgl.theme:<id>`, and `setSetting` with `webgl.theme` |

A continuous `moveSeat` with `instant: true` applies to the stage model only and sends no event; the final `instant: false` sends one.

**Stage time:** `stageSeconds = (event.at - epochMs) / 1000`. Do not clamp a timestamp stored on an individual record, because a shot's rating lands in the future. `lastAt` is the running maximum.

**Screen-dependent checks** go in `translate`, with today's text, reading `livesOf(stage)`: `that bubble has already faded`, `is already fading and cannot be pinned`, `is no longer on stage`, `will have gone before the shot lands`.

**Stage fold:** move the display branches of `reduce` (`webgl/chatgl.js:596-888`) into `stageReduce`, keyed on event kind, reading rooms, participants and message bodies from `after`. Assign `seats[n] = { id, index: n, name, color: SEAT_COLORS[n] }` in join order. Keep `prune`, `livesOf`, levels, `zoomLog` and `seatsChange` on the stage. Each message's `settings` snapshot comes from `settings.effective(after, { key, room, asOf })`, and its `seed` from `hash01(seed, count)`, where `count` is its 1-based send position, also stored as `sendIndex`. The renderer reads a number out of message IDs at `chatgl.js:1413` (`parseInt(m.id.slice(1), 10)`) to space anonymous bubbles, which new IDs would break: change it to `m.sendIndex`. Keep the `MAX_SEATS` check in `translate`, since the table's size is a WebGL limit.

- [ ] **Step 1: Run the Task 9 tests against the new driver**

Change `behaviour.test.mjs` to run the same suite once per driver. Run: `node --test 'webgl/test/*.test.mjs'`. Expected: FAIL on the session driver only, because `driver-session.mjs` has no implementation yet.

- [ ] **Step 2: Write the extra failing tests** in `webgl/test/session.test.mjs`:

- `a refused action applies nothing and returns the reason`: `{ error }`, `model()` and `chat.state()` unchanged
- `a batch with a refused action applies none of it`
- `an instant seat move sends no event; the final one sends one`
- `a second session given the same events gets the same stage model`, fed from the first session's `chat.events()`
- `ratings landing in the future don't move lastAt backwards on later events`
- `consecutive anonymous messages get consecutive sendIndex values, whatever their IDs look like`

- [ ] **Step 3: Implement** `themes.mjs` (move `ThemeDesign`, `ThemeFx` and `themeDesign`), `stage-model.mjs`, `actions.mjs`, `session.mjs`.

- [ ] **Step 4: Run until both drivers pass**: `node --test 'webgl/test/*.test.mjs'`. Expected: PASS on both drivers.

Any test passing on legacy and failing on the session driver means behaviour has changed, so fix the code rather than the test.

- [ ] **Step 5: Commit**: `feat(webgl): stage model, action translation and session on the engine`

### Task 11: Move the page onto the session

**Files:**
- Rename: `webgl/chatgl.js` → `webgl/chatgl.mjs`
- Create: `webgl/boot.mjs`, `webgl/test/smoke.mjs`
- Modify: `webgl/Main.dc.html` (head scripts; `freshModel`, `attach`, `apply` at about lines 1066-1165; `'s0'` literals), `webgl/test/driver-legacy.mjs` (delete), `webgl/test/behaviour.test.mjs`, `.github/workflows/pages.yml`, `README.md`

**Interfaces:**
- Consumes: `createSession`, `stageReduce`, `themes.mjs`, `engine/index.mjs`.
- Produces: `window.ChatGL` (renderer, stage queries), `window.ChatSession` (`createSession`) and `window.ChatEngine` (the engine's public API), published by `boot.mjs`.

- [ ] **Step 1: Write the smoke test first**

`webgl/test/smoke.mjs`, based on the CDP approach already proven in this repo's manual checks: serve the repo, open `webgl/Main.dc.html` in Playwright's cached Chromium with SwiftShader, and fail on any console error or uncaught exception. Then:

- type and send a message; assert the input cleared and no error is shown
- send `/poll Lunch? | A | B`, then open the Pinned, Topics, Themes and Chat tabs
- turn minuting on, send a message, and assert it appears in the Chat tab
- type text that the engine refuses, for example a poll with a shout effect selected; assert the reason shows **and the typed text stays in the box**
- resize the window and assert the canvas size follows

It isn't part of `make test`, as it needs a browser and a local port. Add `make smoke`. Local servers are blocked by the default sandbox, so running it needs `sandbox.network.allowLocalBinding: true` or an approved run outside the sandbox.

- [ ] **Step 2: Run it against today's page**: `make smoke`. Expected: PASS. This confirms the test works before the change.

- [ ] **Step 3: Load through a boot module**

`support.js` can mount the page before a `type="module"` script has run, so nothing else may race it. Replace the head's `support.js` and `chatgl.js` tags with one `<script type="module" src="./boot.mjs">`, which imports the engine, session and `chatgl.mjs`, publishes the three globals, then appends a `support.js` script element. `chatgl.mjs` keeps its IIFE, with `root` as `globalThis`. If `support.js` depends on `document.currentScript` or its position, the smoke test shows it, and the fallback is to make `attach` wait on a promise published by `boot.mjs`.

- [ ] **Step 4: Switch the page**

- `apply` calls `session.dispatch(list, this.stage.now())`, then `stage.setModel(session.model())`. On `{ error }`, it behaves exactly as today's `catch`.
- `freshModel` becomes `createSession` plus today's seed topics, themes and first message, dispatched as actions.
- Replace each `'s0'` (`Main.dc.html` about lines 1070, 1095, 1101, 1150, 1151) with `session.participantIds()[0]`. Confirm none remain with `grep -nE "'s[0-9]'|'m[0-9]+'" webgl/Main.dc.html`.
- Reset (`Main.dc.html` about line 1148) creates a new session.

- [ ] **Step 5: Delete what moved**

From `chatgl.mjs`: the action schemas, `createModel`, `reduce`, `parseMessage`, `inferEffect`, the theme schemas, the schema kit, and the unused studies code (`Schemas.Study`, `checkStudy`, `scriptModelAt`, `studies`, and `opts.script` in `createStage`). `chatgl.mjs` imports what it still needs, such as the theme check behind `stage.setPreview`, from `themes.mjs` and `../engine/schema.mjs`. Delete `driver-legacy.mjs`, and run `behaviour.test.mjs` on the session driver only. Update the header comment in `chatgl.mjs` to say it's the renderer.

- [ ] **Step 6: Publish the engine**

In `.github/workflows/pages.yml`: `cp -R index.html Main.dc.html support.js vendor webgl engine _site/`. Then in the root `README.md`, add a Contents line for `engine/`.

- [ ] **Step 7: Run everything**: `make test && make smoke`. Expected: all PASS.

- [ ] **Step 8: Commit**: `feat(webgl): run the page on the chat engine`

### Task 12: Read chat data through engine queries

The page's data reads stop going through the stage model's copies, so that the stage model holds only what the renderer needs.

**Files:** Modify `webgl/Main.dc.html`, `webgl/stage-model.mjs`, `webgl/test/session.test.mjs`

**Interfaces:**
- Consumes: `ChatEngine` queries, `session.chat.state()`.

- [ ] **Step 1: Write the failing test**

In `session.test.mjs`: `the stage model has no outcomes, topics, votes or pinArchive`, which asserts these keys are absent from `model()`, and `a pinned message's text is still readable after it has left the stage`, via `pins.list` and `messages.get`.

- [ ] **Step 2: Run to verify it fails**: `node --test webgl/test/session.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Replace the page's reads**

| Today | Becomes |
|---|---|
| `model.topics`, `currentTopic` | `topics.list`, `topics.current` |
| `model.outcomes` | `outcomes.ofTopic`, `messages.get` |
| `model.pins`, `pinArchive`, `isPinned` | `pins.list`, `pins.isPinned`, `messages.get` |
| `model.votes` | `polls.counts` |
| `model.settings` | `settings.effective` |
| `model.anonSeats`, `anonAll`, `isAnon` | `settings.effective` with `anonymous.*` |

`rooms`, `seats`, `history`, `messages`, `levels`, `themes` and everything `layout` reads stay on the stage model, because they're how WebGL shows them. Update `behaviour.test.mjs` assertions on removed keys to the engine queries, changing where the value is read and not what's expected. Keep the renderer's own reads of votes and reactions by giving it a narrow copy under a stage-only key if `layout` needs them, for example `stage.pollCounts`.

- [ ] **Step 4: Run everything**: `make test && make smoke`. Expected: all PASS.

- [ ] **Step 5: Commit**: `refactor(webgl): read chat data through engine queries`

---

## Self-Review Notes

Spec coverage: Goals 1-3 → Tasks 1-7. Metadata → Task 4. Display data and minuted → Task 10. Settings → Task 3. Visibility → Task 6. `room` rules → Task 7. Racing messages → Task 4. Replicas and litmus → Task 8. WebGL on the engine → Tasks 9-12. Pages publish → Task 11. The spec's illustrative `membersAt(state, roomId, at)` and `effective({ at })` use `seq` here, because list order is the only ordering.
