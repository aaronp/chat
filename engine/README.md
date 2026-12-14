# Chat engine

A pure, view-independent model of a chat: participants, breakout rooms that nest, topics, messages, polls, reactions,
ratings, pins, outcomes, settings and metadata. It has no UI, no timers and no browser globals. Rationale is in
[the design spec](../docs/superpowers/specs/2026-11-01-chat-engine-design.md).

State is a pure function of an ordered list of events: `replay(events)` or `apply(state, event)`. List order is the
only ordering, and `at` is information. A bad event never throws: `apply` records it in `state.log.rejected` and
carries on, so every replica given the same list agrees, rejections included.

Everything is imported from `engine/index.mjs`.

## Event envelope

`{ v: 1, id, chat, room, author, at, kind, data }`, as JSON, at most `MAX_EVENT_BYTES` (64 KiB).
`room` is a room ID or `null` for the main table: lifecycle, membership, participants, topics and settings use `null`;
a message uses the room it was said in; anything about a message uses that message's room. An event whose `kind` isn't known is kept in `state.log.unknown` and ignored;
metadata keys are never unknown, they are stored as given. Command input shapes are in `commands.mjs`.

## Kinds and their `data`

| Kind | `data` |
|---|---|
| `chat.created` | `{ title }`; the envelope's `chat` becomes the chat's ID |
| `participant.joined` | `{ id, name }` |
| `participant.left` | `{ id }` (only they may author it; joining again brings them back, keeping their name) |
| `room.started` | `{ id, parent, name, private, members }` |
| `room.membersChanged` | `{ room, members }` |
| `room.ended` / `room.maximised` / `room.closed` | `{ room }` |
| `room.updated` | `{ room, name, private }` (null keeps the current value) |
| `topic.added` / `topic.set` | `{ id, title }` / `{ topic }` (nullable) |
| `message.sent` | `{ id, body, target, meta }` |
| `poll.voted` / `poll.closed` | `{ message, option }` / `{ message }` |
| `reaction.added` | `{ message, emoji }` |
| `rating.set` | `{ message, dir }` (-1, 0 or 1) |
| `pin.added` / `pin.removed` | `{ message }` |
| `outcome.added` | `{ id, topic, message }` (`topic` null: no topic) |
| `setting.set` | `{ key, scope, value }`, scope `{ room }` or `{ participant }` |
| `metadata.set` | `{ target, key, value }` (null removes) |

`body` is `{ kind: 'text'|'emoji'|'link'|'poll', text, link, poll }`, as `parseBody(text)` returns. `target` is
`{ kind: 'participant'|'message', id }` or null. `meta` is `{ [key]: value }` or null. The exact schemas, with
descriptions, are in `events.mjs`.

## Queries

Each piece is a namespace, for example `rooms.get(state, id)`.

| Piece | Queries |
|---|---|
| `chatInfo` | `id(state)`, `title(state)` (null until `chat.created`) |
| `participants` | `get(state, id)`, `list(state)` |
| `rooms` | `get`, `tree`, `pathTo`, `tableOf(state, participant)`, `roomFor(state, participant)`, `activeBreakout(state, table)`, `membersAt(state, room, seq)`, `isMaximisedAt(state, room, seq)` |
| `topics` | `get`, `list`, `current`, `at(state, seq)` |
| `settings` | `effective(state, { key, room, viewer, asOf })` |
| `messages` | `get`, `list`, `inRoom(state, room)` |
| `metadata` | `get(state, target, key)`, `all(state, target)`, `target.message(id)` (also `participant`, `room`, `chat`) |
| `polls` | `counts(state, message)`, `isClosed` |
| `reactions` | `of(state, message)` |
| `ratings` | `of(state, message)`, `score` |
| `pins` | `list`, `isPinned` |
| `outcomes` | `get`, `ofTopic(state, topic)` (null: outcomes with no topic) |
| `visibility` | `canSee(state, viewer, message)`, `forViewer(state, viewer)`, `breakoutOf(state, table)` |

`visibility` is a display courtesy and makes no privacy claim. A maximised room's messages are visible only to those who
were its members when they were said; a plain breakout is visible to everyone at its table.

## Commands

`commands.say(state, input, ctx)` and the other commands (`join`, `startBreakout`, `changeMembers`, `endRoom`,
`maximise`, `closeRoom`, `updateRoom`, `addTopic`, `setTopic`, `setSetting`, `vote`, `closePoll`, `react`, `rate`, `pin`,
`unpin`, `addOutcome`, `setMetadata`) return `{ event }` or `{ error }`. The error is the reason `apply` would give.
`ctx` is `{ chat, newId, now }`; `newId` is exported too.

## Example

```js
import { createChat, newId, commands, messages, metadata, visibility } from './engine/index.mjs';
import { createMemoryHub } from './transport/memory.mjs';

const transport = createMemoryHub().connect();
const chat = createChat({ chat: 'lunch', transport, newId, now: Date.now });
const run = (name, input) => {
  const r = commands[name](chat.state(), input, chat.ctx);
  if (r.error) throw new Error(r.error);
  chat.send(r.event);
};

run('join', { author: 'p1', name: 'Ada' });
run('say', { author: 'p1', id: 'm1', text: 'LET US EAT', effect: 'auto' });

const state = chat.state();
visibility.forViewer(state, 'p1').messages;                       // ['m1']
messages.get(state, 'm1').body.text;                              // 'LET US EAT'
metadata.get(state, 'message:m1', 'delivery').effect;             // 'shout'
```

Each host holds a chat on a transport: `send(payload)`, `subscribe({ onPayload, onReady, onLost })` and `close()`, which
delivers every payload to everyone at an address in one order, history first. `createMemoryHub().connect()` is the
in-memory one. `chat.send(event)` sends the event as UTF-8 JSON and returns the transport's promise. The chat folds each
payload it receives: one that isn't JSON is kept in `chat.dropped()` and skipped, and anything else goes to `apply`.
`chat.state()` is the latest state, `chat.events()` the list so far, `chat.subscribe(fn)` calls `fn(event, before, after)`,
`chat.ready` resolves once the history has been folded, `chat.lost` resolves with the reason delivery stopped for good,
and `chat.close()` leaves.

## Transport contract

A connected transport is all the engine sees of the network. It names no address, server or relay: whoever connects
it (the dashboard, the page's start-up code, a test) chooses those.

```
send(payload: Uint8Array): Promise<void>                 // rejects with the transport's reason
subscribe({ onPayload, onReady, onLost }): () => void    // the whole history, then new payloads; returns stop
close(): void
```

- Everyone subscribed to an address gets every payload in the same order, history first, with no duplicates, and
  never a payload after a later one.
- `onReady` fires once, after the history at subscribe time has been delivered, even when there is none.
- Payloads are opaque: a transport never parses one.
- `onLost(reason)` fires once when delivery has stopped for good, and says why.
- Making an address exist (provisioning) belongs to each transport and isn't part of the contract.

The contract is a test suite, `transportContract` in `transport/test/contract.mjs`. `make test` runs it against the
in-memory transport (`transport/memory.mjs`, which also has a held mode for latency and concurrent sends);
`make relay-test` runs it against the room one (`transport/room.mjs`) with a local server.

## Adding a metadata key

No engine change is needed. Pick a name: a plain key (`delivery`) for meaning every view shares, or a view prefix
(`webgl.*`) for one view's display data. Send it with a message in `meta`, or on its own:

```js
run('setMetadata', { author: 'p1', target: 'message:m1', key: 'webgl.held', value: { x: 2 } });
metadata.get(chat.state(), 'message:m1', 'webgl.held');
```

Last write wins in list order, and null removes it. Views that don't know a key ignore it. A key with shared meaning
gets a schema beside the engine (see `DeliverySchema` in `delivery.mjs`) so views agree on its shape.

## Tests

`make test`, or `node --test 'engine/test/*.test.mjs'` (quote the glob; a directory argument fails on Node 23).
