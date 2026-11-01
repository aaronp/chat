# Relay steel thread design

## Intent

Get real people into one chat over `relay`, end to end, using the engine as it stands. One person creates a chat and
sends a link. Someone else opens the link, gives a name and sits down. Each sees the other, and what either does
reaches both.

The point is the architecture as much as the feature: chat state is a fold of events over a stream, and relay is a
transport dropped in beneath that stream. Relay's groups and topics must not affect the chat.

## Goals

- Clear layers: transport, stream, domain model, display. Each depends only on the one below it.
- A source and sink interface with two implementations, in-memory and relay. Application tests use only the in-memory one.
- A functional dashboard: create a chat, or join one from a link or from a group and topic.
- A join link that carries everything needed to find the chat. There is no database beyond relay.
- The first event on a chat gives its title, and the relay address says nothing about the chat.

## Non-goals

- **Auth.** Developed in parallel. This work runs with relay's auth switched off, and the name prompt is what auth replaces.
- **Encryption or per-room privacy.** Everything still goes to everyone in the chat.
- **Dashboard look and feel.** Plain and working is enough.
- **The traditional UI.** It keeps its demo link and does not run on relay.
- **Splitting state into separate domains.** A likely later step, and nothing here should block it (see Later).
- **Automatic reconnection, presence, leaving a chat.** See Known limits.

## Anti-goals

This work fails even if it runs when:

- `group`, `topic` or anything relay-specific appears in `engine/`, in the fold, or in the stage model.
- Application tests need a relay server.
- A chat's title or other content appears in a relay group or topic name that the app generated.

## Layers

| Layer | Knows about | Where |
|---|---|---|
| Display | Engine state, how to draw it, who "I" am | `webgl/`, `index.html` |
| Domain | `apply(S, A) => S'` | `engine/` |
| Stream | Encoding events, folding what a source delivers | `engine/store.mjs` (`createChat`) |
| Transport | Bytes, order, addresses | `transport/memory.mjs`, `transport/relay.mjs` (new) |

### Transport contract

A connected transport exposes a sink and a source:

```
send(payload: Uint8Array): Promise<void>      // rejects with the transport's reason
subscribe({ onPayload, onReady, onLost }): () => void   // the whole history, then new payloads; returns stop
close(): void
```

- Everyone subscribed to an address receives every payload in the same order, history first, with no duplicates.
- A payload is never delivered after a later one. Order is fixed once delivered, because the fold can't take anything back.
- `onReady` fires once, after the history at subscribe time has been delivered, including when there is none. This is how the page tells an empty topic from one still loading.
- Payloads are opaque. A transport never parses one.
- `onLost` fires when delivery has stopped for good and says why.
- Provisioning, meaning anything that makes an address exist, is specific to each transport and is not part of this contract.

The same contract test suite runs against both implementations. It runs on the relay one only through the gated target in Testing.

The in-memory transport delivers synchronously by default, so existing tests stay simple. It also has a held mode,
where a test releases deliveries by hand, so tests can reproduce latency and concurrent sends. It replaces `createBus`.

### Relay transport

- Wraps `@pritzlaff/relay-client`: `send` maps to `client.send`, and `subscribe` to `client.watch`.
- Must deliver in ascending relay message ID. `client.watch` does not visibly sort the existing messages on subscribe, so the transport has to guarantee this itself, and a contract test covers it. One way that needs no relay change: `pull` the history sorted, fire `onReady`, then use each `watch` insert only as a signal to `pull` after the last delivered ID, one pull at a time. It costs one snapshot per message, which is fine at chat size.
- `connect()` is called without a token.
- The module also exports what isn't part of the contract: link building and parsing, `provision({ group, topic })`, and `listChats(group)`, which returns each topic's ID and first payload (or none).
- `provision` creates the group and topic with empty policy lists and no lifetime. An existing group is reused. An existing topic is an error.
- Relay's identity for the sender is not passed upward for now. The auth work will need it to check an event's `author`.

`index.html` and the page's start-up code are the only places that import this module. They build a transport and pass
it in. `session.mjs`, `createChat` and everything below them only ever receive a connected transport.

The chat repo has no build step and relay is a separate, git-ignored checkout, so the client is bundled once, with
`spacetimedb` included, and committed under `vendor/`. A `make` target rebuilds it from the checkout.

### Stream

`createChat` takes a transport instead of a bus. It sends each event as UTF-8 JSON and folds each payload it
receives. A payload that doesn't parse as JSON is kept in a list on the chat and skipped; anything that parses goes
to `apply`, which already records bad events. State only changes when an event comes back from the source.

### Domain

One new piece:

- `chat.created { title }`, stored in a new `chat` slice as `{ id, title }`, where `id` comes from the event's `chat` field. The first one sets them. Any later one is rejected.
- The `chat` field holds a random chat ID, generated at creation and separate from the transport address. A joiner reads it from the replayed state and uses it on their own events, so `createChat`'s `ctx.chat` reads from the state when there is a chat ID there. The demo, which has no `chat.created`, keeps passing a fixed ID.
- Events aren't checked against the chat ID in this work. One topic carries one chat, and a check adds nothing until auth exists.

Title changes are not part of this work.

## Topic convention

- One relay topic carries one chat. Every payload is one engine event as UTF-8 JSON, already versioned by `v`.
- The first event on a topic is `chat.created`.
- Group and topic IDs are random by default and hold no chat content. If someone types their own, that is their choice.
- "Topic" on the dashboard means relay's topic and "group" means relay's group. Inside the chat, "topic" keeps meaning a discussion subject. Dashboard labels should make clear which is which.

## Links

```
webgl/Main.dc.html?server=<ws url>&db=<name>&group=<id>&topic=<id>
```

- All four are always present, so a link doesn't depend on the opener's defaults.
- Only the relay transport module builds and parses these parameters. The page hands them over without interpreting them.
- With none of them, the page runs today's single-browser demo with its fake seats, so `make smoke` keeps working.
- With some but not all of them, the page shows what is missing.
- A join link must keep working with the existing `menu`, `history` and `theme` parameters.

## Dashboard

`index.html`, plain and on one page:

- **Start a chat:** title, your name, group and topic (both prefilled with random IDs, editable), server and database. Create provisions, sends `chat.created`, saves the name in `sessionStorage` so the same tab skips the prompt, and enters the WebGL chat.
- **Join a chat:** paste a link, or enter group and topic. Goes to the join link.
- **See a group's chats:** enter a group to list its topics by title, read from each topic's first event. Selecting one joins it. A topic with no readable `chat.created` is listed by its ID.
- **Links to the demos:** the existing WebGL and traditional links stay, labelled as demos.

The view choice is not offered yet, because WebGL is the only view that can run on relay.

## Entering a chat

1. The page connects and replays the history until `onReady`. If the topic doesn't exist or the server can't be reached, it shows the reason and a link back to the dashboard.
2. If the state has no `chat.created`, the page says it's waiting for this chat to start and keeps listening. It never sends one itself; only Start a chat does. Payloads and events before `chat.created` fold as usual.
3. It looks up the participant ID saved for this address in `sessionStorage`. If that participant is in the replayed state, this person is back in their seat and no prompt appears.
4. If the table is already full (`MAX_SEATS`, 8), the page says so and nobody joins.
5. Otherwise it prompts for a name showing the chat's title (or uses the name saved by Start a chat), then sends `participant.joined` with a new random ID.
6. The ID is saved once that event has folded and been accepted. If it's rejected, for example because someone already has that name, the prompt returns with the reason.

The table behind the prompt is view-only: this person has no participant yet, so the page sends no actions until they've joined.

`sessionStorage` is deliberate: a refresh keeps the seat, and two tabs in one browser count as two people, which makes
trying this on one machine easy.

The seat cap is checked only at step 4. Two people racing for the last seat can both get in and make nine, which the
stage model already handles. The engine itself has no cap, so every replica still agrees.

## Display changes

- `session.mjs` can run on a transport, with the session's own participant known to it.
- `host` in `translate` becomes the session's own participant in a relay chat, so nobody acts as seat 0 (see the comment at `webgl/actions.mjs:351`).
- The "Switch participant" control and the page's "add someone" control are hidden in a relay chat. You only act as yourself.
- The page redraws when an event arrives, not only after its own dispatch.
- Dispatch still validates against the local state and reports refusals immediately. A send failure shows as an error.
- A multi-event action is sent one event at a time and other people's events can land between them. Each event still folds consistently.
- A **Copy join link** control appears in a relay chat.
- If the connection is lost, the page says so and offers Reload, which replays the history.

## Behaviour under concurrency

- The stream's order is the truth. An action that was valid when sent can be rejected on arrival because someone else's event got there first. Every replica rejects it the same way, and the sender sees that as an error.
- A person's own event appears only once it comes back from the source, so there is a brief delay after sending. No optimistic display in this work.
- `at` is the sender's clock and is information only. Clock differences can shift animation timing between people but can't change state.

## Testing

- **`make test` (no server, as now):**
  - The transport contract against the in-memory transport.
  - Two and three sessions on one in-memory transport: joining, seeing each other, a late joiner replaying history to the same state.
  - Held delivery: concurrent sends produce the same state everywhere, including rejections.
  - Link building and parsing, entering a chat (new person, returning person, full table, missing topic), and bad payloads.
  - A boundary test that `engine/` and the stage model contain no relay vocabulary, alongside the existing `engine/test/boundaries.test.mjs`.
- **`make relay-test` (new, gated like `make smoke`):** needs `spacetime` and a local server on `ws://127.0.0.1:3010` with auth off.
  - The transport contract against the relay transport.
  - A browser test: one page creates a chat through the dashboard, a second page opens the copied link and gives a name, each sees the other's seat, and a message sent from each appears on the other.

## Known limits

- **Anyone can act as anyone.** With auth off nothing ties an event's `author` to the sender.
- **Seats don't empty.** There is no leaving or presence, so someone who closes a tab stays seated and rejoining from a new tab takes a new seat.
- **A dropped connection needs a reload.** The relay client doesn't reconnect after a lost connection, and a reload replays everything.
- **Listing chats gets slower with size.** It reads each topic's first event, and the client's paging is client-side.
- **Topics hold full history forever.** Each joiner replays it all.
- **A public link needs a public server.** Testing is local. Running on maincloud means turning auth off there, which the relay README advises against. That switch is the owner's decision and isn't made by this work.

## Notes for the auth work

- Empty policy lists mean owner-only once auth is on, so provisioning will need real read and write policies.
- A link chooses the server. Before tokens exist, that is harmless; afterwards, a crafted link could send someone's token to a hostile server, because the browser client puts the token in the socket URL. The server will need an allowlist.
- The transport will need to pass the relay sender up, and the stream should refuse events whose `author` doesn't match.
- The name prompt in "Entering a chat" step 3 is the piece to replace.

## Later

Splitting one state `S` into separately folded domains (settings, messages, topics, participants, display). `S` is
already a record of slices, but two things need settling first: handlers receive the whole state as a third argument,
so cross-domain reads must become explicit, and the proposed nested `Topics` shape matches the engine's `rooms` while
its `topics` are a flat list of discussion subjects.

## Left to the builder

- Internal names, file layout inside `transport/`, the exact bundling command, and dashboard markup.
- How the relay transport enforces order, as long as the contract test passes.
- The random ID format, within relay's `^[a-z0-9][a-z0-9_-]{0,63}$`.

## Calls made without the owner

- Local server for testing, no change to maincloud. The server question was raised twice without an answer.
- `sessionStorage` for identity.
- Links always carry server and database.
- A reload instead of automatic reconnection.
- `onReady` in the transport contract, so the page knows when history has finished.
- A chat with no `chat.created` shows a waiting message rather than an error.
- A rejected join re-prompts, and the seat cap is checked only before joining.
- `chat.created` as a new domain event, not `metadata.set` on the chat, because the title is chat data, not display data.
- The demo stays available when a link has no chat parameters.
