# Relay Steel Thread Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two people in two browsers join one chat over relay through a link, see each other and exchange messages, with relay dropped in beneath a transport interface the chat doesn't know about.

**Architecture:** A transport (source and sink of opaque bytes) sits under `createChat`, which folds what it delivers through the existing `apply`. In-memory and relay transports share one contract test suite. The dashboard and the page's start-up code are the only places that know about relay.

**Tech Stack:** Plain `.mjs` with no build step, `node:test`, a Chromium smoke harness over CDP, `@pritzlaff/relay-client` bundled once with `bun`, SpacetimeDB running locally.

**Spec:** `docs/superpowers/specs/2026-11-01-relay-steel-thread-design.md`

## Global Constraints

- `engine/`, `webgl/session.mjs`, `webgl/actions.mjs` and `webgl/stage-model.mjs` never name relay or import from `transport/relay*`.
- `engine/*.mjs` import only relative engine files, name no browser globals, and never contain "minut".
- Application tests use only the in-memory transport. `make test` needs no server.
- Every `spacetime` command names the server explicitly with `-s local`. `relay/spacetime.json` defaults to maincloud, and this work must never publish to or change maincloud.
- `relay/` is a separate, git-ignored checkout. Don't commit to it or change it.
- Local server: `ws://127.0.0.1:3010`, database `aaronp-relay`, auth off.
- Relay names match `^[a-z0-9][a-z0-9_-]{0,63}$`, and payloads are at most 64 KiB.
- With no link parameters the page runs today's demo unchanged, and `make smoke` keeps passing.
- Payload encoding is UTF-8 JSON of one engine event.

## Review Focus

1. Someone picks a name already taken: the prompt returns with the reason, and nobody is seated (Task 3).
2. Someone refreshes after joining: same seat, no prompt, no second `participant.joined` (Tasks 3 and 7).
3. A partial or mangled pasted link: a clear message naming what's wrong, never a crash or a silent demo (Task 4).
4. Junk bytes on the topic from another app: skipped and recorded, and the chat carries on (Task 1).
5. A late joiner replaying events much older than their page's clock (negative stage time): the stage folds and renders them without error (Tasks 3 and 7).

## Rulings on the spec

- **No table behind the prompt.** The stage isn't created until the person is seated. The spec's "view-only table" only exists to stop actions before joining, and this guarantees it without making the renderer handle zero seats or no "me".
- **No seed data in a relay chat.** `SEED_TOPICS`, `SEED_THEMES` and the opening bubble are demo content.
- **Join-link parameters.** The WebGL page has no `menu`/`history`/`theme` query handling (only the root traditional page does), so there is nothing to preserve there. The spec's line about those parameters needs no code.
- **`.superpowers/` goes in `.gitignore`** in Task 1. Mockups there currently show as untracked.

---

### Task 1: Transport contract, memory transport, `createChat` on a transport

**Files:**
- Create: `transport/memory.mjs`, `transport/test/contract.mjs`, `transport/test/memory.test.mjs`
- Modify: `engine/store.mjs`, `engine/index.mjs`, `engine/README.md`, `webgl/session.mjs`, `Makefile`, `.gitignore`, `.github/workflows/pages.yml`
- Modify tests: `engine/test/store.test.mjs`, `engine/test/boundaries.test.mjs`, `engine/test/litmus.test.mjs`
- Commit also: `docs/superpowers/specs/2026-11-01-relay-steel-thread-design.md`, this plan

**Interfaces:**
- Produces, transport: `send(payload: Uint8Array): Promise<void>`; `subscribe({ onPayload, onReady, onLost }): () => void`; `close(): void`.
- Produces, `transport/memory.mjs`: `createMemoryHub({ held = false }): { connect(): transport, release(n = Infinity): void }`. Order is fixed at `send`. Not held: delivery is synchronous, and a send made during delivery waits until the current payload has reached everyone. Held: payloads wait for `release`.
- Produces, `transport/test/contract.mjs`: `transportContract(name, open)`, where `open(): Promise<{ connect(): Promise<transport> | transport, settle(): Promise<void> }>` gives a fresh address each call and `settle` waits for in-flight delivery.
- Produces, `engine/store.mjs`: `createChat({ chat = null, transport, newId, now })` returning `{ state(), events(), send(event): Promise<void>, subscribe(fn), ctx, dropped(), ready: Promise<void>, lost: Promise<string>, close() }`. Also `encodeEvent(event): Uint8Array` and `decodeEvent(payload): object | null`. `createBus` is removed.

- [ ] **Step 1: Write the contract suite and run it against the memory transport**

Contract tests, each from a fresh `open()`:
- `every subscriber gets the same payloads in send order`
- `a late subscriber gets the history first, then new payloads, then nothing twice`
- `onReady fires once, after the history`
- `onReady fires on an empty address`
- `payload bytes survive unchanged`, including bytes that aren't valid UTF-8
- `stop ends delivery`

Memory-only: `held payloads arrive only after release, in send order`.

- [ ] **Step 2: Run it to see it fail**

Run: `node --test transport/test/memory.test.mjs`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `transport/memory.mjs`, and switch `make test` to include `'transport/test/*.test.mjs'`**

- [ ] **Step 4: Update the store tests and add stream tests**

Convert `createBus` uses to `createMemoryHub().connect()`. The existing test `send does not change state until the bus delivers` becomes a held hub. Add:

```js
test('a payload that is not JSON is dropped and the chat carries on', async () => {
  const hub = createMemoryHub();
  const other = hub.connect();
  const chat = createChat({ chat: 'c', transport: hub.connect(), newId: () => 'e1', now: () => 1 });
  await other.send(Uint8Array.of(0xff, 0xfe));
  assert.equal(chat.dropped().length, 1);
  send(chat, 'join', { author: 'p1', name: 'Ada' });
  assert.equal(participants.list(chat.state()).length, 1);
});
test('JSON that is not an event is recorded as rejected, the same on every replica', ...);
test('held delivery: two concurrent sends end in the same state everywhere, rejection included', ...); // two joins with one name
test('a late chat replays the history to a deep-equal state', ...);
test('ready resolves after history; lost resolves with the reason from onLost', ...);
```

- [ ] **Step 5: Implement `createChat` on a transport**

`decodeEvent` uses `new TextDecoder('utf-8', { fatal: true })` and returns null on any failure. `send` encodes and returns the transport's promise. Remove `createBus` from `engine/store.mjs` and `engine/index.mjs`. `webgl/session.mjs` imports the memory hub and connects to a new one, so the page behaves as before. Update `engine/README.md`.

Add `transport` to the `cp` line in `pages.yml`, and `.superpowers/` to `.gitignore`.

- [ ] **Step 6: Run everything**

Run: `make test`
Expected: all pass, about 305 plus the new tests.

- [ ] **Step 7: Commit**

`git add` the files above, then `git commit -m "feat: chat runs on a transport, with an in-memory implementation"`.

---

### Task 2: `chat.created`

**Files:**
- Create: `engine/chatinfo.mjs`
- Modify: `engine/events.mjs`, `engine/chat.mjs`, `engine/commands.mjs`, `engine/index.mjs`, `engine/store.mjs`, `engine/README.md`
- Test: `engine/test/chatinfo.test.mjs`

**Interfaces:**
- Produces: `chatInfo.initial = { id: null, title: null }`, under the piece key `chat`; `chatInfo.id(state)`, `chatInfo.title(state)`.
- Produces: `commands.createdChat(state, { author, title }, ctx)`, building a `chat.created` event with `room: null`.
- Produces: `chat.ctx.chat` is a getter: `chatInfo.id(state) ?? chat`.

- [ ] **Step 1: Write the failing tests**

- `the first chat.created sets id and title` (`id` from the envelope's `chat`, title trimmed)
- `a second chat.created is rejected: "this chat has already been created"`
- `a blank title is rejected: "a chat needs a title"`, and over 100 characters: `"a chat title can be at most 100 characters"`
- `a joiner with no chat ID of its own uses the replayed one on its events`
- `events may precede chat.created and fold as usual`

- [ ] **Step 2: Run to see them fail**

Run: `node --test engine/test/chatinfo.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement, following `engine/topics.mjs` for the piece's shape, and add the kind to the README table**

- [ ] **Step 4: Run and commit**

Run: `make test`. Expected: all pass.
`git commit -m "feat(engine): chat.created gives a chat its ID and title"`.

---

### Task 3: Session with its own participant, and the entry flow

**Files:**
- Create: `webgl/entry.mjs`
- Modify: `webgl/session.mjs`, `webgl/actions.mjs:351-352`
- Test: `webgl/test/entry.test.mjs`, `webgl/test/session.test.mjs`

**Interfaces:**
- Consumes: Task 1's hub and `createChat`, Task 2's `chatInfo`.
- Produces, `createSession` new options: `transport` (default: a fresh memory hub's connection), `chatId = 'table'` (null for a chat whose ID comes from history).
- Produces, on the session: `self()`, `setSelf(id)`, `join(name): Promise<{ id } | { error }>`, `listen({ changed, error, lost }): () => void`, `ready`.
- `join` makes a new ID, sends `commands.join`, resolves when that event has folded (`{ error: reason }` if rejected), and on success calls `setSelf`.
- `listen.changed()` fires after every folded event. `listen.error(message)` fires on a failed send, or when an event by `self()` is rejected on arrival. `listen.lost(reason)` fires when delivery stops.
- `translate`'s session argument gains `self`: `host = self ?? (first seat ?? 'stage')`.
- Produces, `webgl/entry.mjs`: `entryScreen(state, { ready, savedId, savedName, maxSeats })`, pure, returning one of `{ screen: 'loading' }`, `{ screen: 'waiting' }`, `{ screen: 'seated', self }`, `{ screen: 'full', title }`, `{ screen: 'auto-join', name, title }`, `{ screen: 'prompt', title }`. Checked in that order. `waiting` means ready but no chat title. `seated` means `savedId` is a participant. `full` means `participants.list(state).length >= maxSeats`.
- Produces, `entry.mjs`: `participantKey(address)`, `nameKey(address)` for `sessionStorage`.

- [ ] **Step 1: Write the failing tests**

`entry.test.mjs`, using a memory hub and real sessions:
- `loading until ready; waiting when ready with no chat.created; then prompt once it arrives`
- `a new person gets the prompt with the title`
- `a returning person with a saved ID is seated with no new event`
- `a saved ID that isn't in the chat gets the prompt`
- `a full table at MAX_SEATS shows full`
- `a saved name from Start a chat joins without a prompt, unless the table is full`
- `a taken name: join resolves { error: "there is already someone called Ada" }, self stays null`

`session.test.mjs`:
- `two sessions on one hub see each other's seats and messages`
- `a late session replays to a deep-equal stage model when given the same epoch and seed`
- `events far older than the epoch fold without error` (`at` a day before `epochMs`, then a `say`)
- `on a held hub, dispatch doesn't change the model until release, and listen.changed then fires`
- `an action with a self is sent as self, not seat 0` (`settings` action; assert the event's `author`)
- `a refused own event reaches listen.error; someone else's refused event doesn't`
- `a failed send reaches listen.error`

- [ ] **Step 2: Run to see them fail**

Run: `node --test webgl/test/entry.test.mjs webgl/test/session.test.mjs`. Expected: FAIL.

- [ ] **Step 3: Implement. Replace the comment at `actions.mjs:351` with one that matches the new behaviour.**

- [ ] **Step 4: Run and commit**

Run: `make test`. Expected: all pass.
`git commit -m "feat(webgl): a session knows who it is, and the entry flow decides what to show"`.

---

### Task 4: Relay link, bundle and transport

**Files:**
- Create: `transport/relay-link.mjs`, `transport/relay.mjs`, `vendor/relay-client.js` (generated), `transport/test/relay-link.test.mjs`, `transport/test/relay-contract.mjs`
- Modify: `Makefile`, `README.md`

**Interfaces:**
- Consumes: `transportContract`.
- Produces, `transport/relay-link.mjs` (no imports, safe in Node and in the demo):
  - `parseLink(search): { kind: 'none' } | { kind: 'relay', link: { server, db, group, topic } } | { kind: 'invalid', reason }`
  - `parseJoinInput(text, defaults): same union` accepts a full URL, a bare query string, or `group.topic`.
  - `buildLink(pageUrl, link): string`
  - `addressKey(link): string`, `randomRelayId(prefix): string`, `DEFAULT_SERVER = 'ws://127.0.0.1:3010'`, `DEFAULT_DB = 'aaronp-relay'`.
- Produces, `transport/relay.mjs`: `connectRelay(link): Promise<transport>`; `provision(link): Promise<void>`; `listChats({ server, db, group }): Promise<Array<{ topic, firstPayload: Uint8Array | null }>>`.

- [ ] **Step 1: Write the failing link tests**

- `no chat parameters is none, even with other parameters`
- `some but not all is invalid, and names what's missing`: `?group=a&topic=b` gives a reason containing `server` and `db`.
- `a group that relay would refuse is invalid`: `?…&group=Bad%20Name` gives a reason containing `group`.
- `a server that isn't ws:// or wss:// is invalid`
- `buildLink then parseLink round-trips`, including a server with a port and encoded characters.
- `parseJoinInput takes a full URL with surrounding spaces, a query string, and group.topic`
- `parseJoinInput on junk is invalid, not a throw`
- `randomRelayId matches relay's name rule`

Run: `node --test transport/test/relay-link.test.mjs`. Expected: FAIL. Implement. Expected: PASS.

- [ ] **Step 2: Add the make targets and build the bundle**

```make
relay-bundle:   # rebuilds vendor/relay-client.js from the relay checkout
	cd relay && bun install && bun build client/src/index.ts --target browser --format esm --outfile ../vendor/relay-client.js

relay-setup:    # local only; assumes `make -C relay dev` is running
	spacetime publish -s local aaronp-relay --module-path relay/module -y
	spacetime call -s local aaronp-relay set_auth_disabled true

relay-test:
	node --test transport/test/relay-contract.mjs
	node webgl/test/relay-e2e.mjs
```

The `spacetimedb` package must be included in the bundle, not left external. Verify: `node -e "import('./vendor/relay-client.js').then(m => console.log(typeof m.connect))"` prints `function`. If `relay-e2e.mjs` doesn't exist yet, run only the first line of `relay-test`.

- [ ] **Step 3: Write `relay-contract.mjs`: `transportContract` with a random group and topic per `open()`, provisioned first**

Also pin: `provision reuses an existing group`; `provision on an existing topic rejects, naming it`; `subscribing to a missing topic reports through onLost, naming it`; `connecting to a closed port rejects`; `listChats returns each topic's first payload, and null for an empty one`.

`settle()` polls until a test-visible condition is met or times out; no fixed sleeps.

Run with the server up, after `make relay-setup`: `node --test transport/test/relay-contract.mjs`. Expected: FAIL.

- [ ] **Step 4: Implement `transport/relay.mjs`**

`send` is `client.send(address, payload)`. `onLost` fires from `client.closed` and from failures. For ordering, use the approach in the spec: `pull` the history sorted, deliver it, fire `onReady`, then treat each `watch` insert only as a signal to `pull({ afterId: lastDelivered })`, with one pull running at a time and a further pull queued if a signal arrives meanwhile. Mark the per-message snapshot cost with a `ponytail:` comment.

`provision` treats exactly relay's `group "<name>" already exists` error as success. Everything else rejects.

If the sandbox blocks the local port, the run needs `sandbox.network.allowLocalBinding: true` or an approved run outside it.

- [ ] **Step 5: Run the contract, then everything**

Run: `node --test transport/test/relay-contract.mjs && make test`. Expected: all pass.

- [ ] **Step 6: Commit**

`git commit -m "feat(transport): relay transport passes the same contract as the in-memory one"`. Include `vendor/relay-client.js`. Add a short "Running on relay" section to `README.md` with `make -C relay dev`, `make relay-setup` and `make relay-test`.

---

### Task 5: Dashboard

**Files:**
- Create: `dashboard.mjs`
- Modify: `index.html`, `.github/workflows/pages.yml` (add `dashboard.mjs` to the `cp` line)

**Interfaces:**
- Consumes: `transport/relay-link.mjs`, `transport/relay.mjs`, `createChat`, `commands.createdChat`, `decodeEvent`, `newId`, `nameKey`.

Plain and functional. Native `<form>`s with labels. No styling beyond what the page already has.

- [ ] **Step 1: Keep the demo links, labelled "Demo", and load `dashboard.mjs` as a module**

A failed relay bundle must leave the demo links working, so `dashboard.mjs` imports `transport/relay.mjs` dynamically and shows the failure in the forms' error area.

- [ ] **Step 2: Start a chat**

Fields: chat title, your name, relay group and relay topic (prefilled with `randomRelayId('g')` and `randomRelayId('c')`), server, database (prefilled with the defaults). On submit:
1. `provision(link)`
2. `connectRelay(link)`, then `createChat({ chat: newId(), transport, newId, now: Date.now })`
3. `commands.createdChat` with a fresh `newId()` author and the title. On `{ error }`, stop and show it.
4. Await the send, then `close()`
5. Save the name under `nameKey(addressKey(link))`, then go to `buildLink`.

Any failure shows the reason in the form and keeps what was typed.

- [ ] **Step 3: Join a chat**

One text input for a link or `group.topic`, using `parseJoinInput`. Invalid shows the reason. Valid navigates to `buildLink`.

- [ ] **Step 4: See a group's chats**

A group input (server and database shared with the Join section). `listChats`, then a list of links labelled with the title from `decodeEvent(firstPayload)` when it's a `chat.created`, otherwise the topic ID.

- [ ] **Step 5: Check it runs, then commit**

Run: `make test`, and load `index.html` through `make dev`. Tested end to end in Task 7.
`git commit -m "feat: dashboard creates and joins relay chats"`.

---

### Task 6: The page on a relay chat

**Files:**
- Modify: `webgl/boot.mjs`, `webgl/Main.dc.html`, `webgl/README.md`

**Interfaces:**
- Consumes: `parseLink`, `addressKey`, `buildLink`, `connectRelay`, session and `entryScreen` from earlier tasks.
- Produces, globals set in `boot.mjs`: `ChatRoute` (the `parseLink` result), `ChatEntry` (`entry.mjs`'s exports), and, only when the route is `relay`, `ChatRelay` (`{ connectRelay, buildLink }`). `transport/relay.mjs` is imported dynamically only in that case, so the demo never loads the bundle.

The behaviour here is pinned by the browser test in Task 7. Smoke guards the demo.

- [ ] **Step 1: Route on `ChatRoute`**

- `none`: exactly today's path.
- `invalid`: a full-page message with the reason and a link to the dashboard (`../index.html`).
- `relay`: in `attach`, keep the canvas element and don't create the stage yet. Run the steps below.

If `ChatRelay` failed to load, show that on the same full-page message.

- [ ] **Step 2: Connect and enter**

`connectRelay(link)` failure shows the reason. Otherwise `createSession({ seed: 7, epochMs: Date.now(), transport, chatId: null })`, with no seats and no seed. Render from `entryScreen` after every `listen.changed` and when `ready` resolves:

| Screen | Page shows |
|---|---|
| `loading` | "Connecting…" |
| `waiting` | "Waiting for this chat to start…" |
| `full` | "<title> is full", dashboard link |
| `auto-join` | Calls `session.join(name)` once, then as for `prompt` on error |
| `prompt` | "You're joining <title>", name input (`maxLength` 16), Join button, the error if any |
| `seated` | `setSelf`, save the ID, create the stage once on the kept canvas with `speaker` = self |

A successful `join` saves the ID under `participantKey(addressKey(link))` and clears the saved name. The saved name is also cleared when `join` returns an error.

- [ ] **Step 3: Redraw on arrival**

`listen.changed`: `this.model = session.model(); stage.setModel(model);` then bump `rev`, as `apply` does. `listen.error`: set `error`. `listen.lost`: a banner with the reason and a Reload button that calls `location.reload()`.

`apply`'s success path stays as it is, since the model may not have changed yet.

- [ ] **Step 4: Hide what doesn't belong**

Add a `relayChat` render value. When true: the speaker button doesn't open the switch-participant menu, and the "Add someone" form isn't shown. The seat-count `props` watcher (which calls `freshSession`) returns early.

- [ ] **Step 5: Join link control**

In a relay chat, the drawer's People tab shows a read-only input with `buildLink(location.href without query, link)` and a Copy button. Clipboard access can fail outside a secure context, so failure leaves the input selected. Also show the chat's title there.

- [ ] **Step 6: Run and commit**

Run: `make test && make smoke`. Expected: all pass, and the demo is unchanged. `make smoke` needs a local port and must run alone. If it fails only at the first draw check ("sending drew nothing"), rerun once: that check is a known timing flake.
`git commit -m "feat(webgl): the page runs on a relay chat from a join link"`.

---

### Task 7: End-to-end proof and the boundary test

**Files:**
- Create: `webgl/test/browser.mjs`, `webgl/test/relay-e2e.mjs`
- Modify: `webgl/test/smoke.mjs`, `engine/test/boundaries.test.mjs`, `engine/README.md`, `webgl/README.md`

**Interfaces:**
- Produces, `webgl/test/browser.mjs`: the harness moved out of `smoke.mjs` (browser start, static server, CDP calls, error collection), plus a way to open a second page in the same browser. `smoke.mjs` uses it with no change in behaviour.

- [ ] **Step 1: Add the boundary test**

```js
test('the chat layers name no transport', () => {
  // engine/*.mjs plus webgl/session.mjs, actions.mjs, stage-model.mjs, comments stripped
  for (const [f, src] of layerFiles) assert.doesNotMatch(stripComments(src), /relay|spacetime/i, f);
});
```

Run: `node --test engine/test/boundaries.test.mjs`. Expected: PASS.

- [ ] **Step 2: Extract the harness, then confirm smoke still passes**

Run: `make smoke`. Expected: exit 0.

- [ ] **Step 3: Write `relay-e2e.mjs`, which fails if any page reports an error**

Each person gets their own page, so `sessionStorage` is separate. Steps, with a random group and topic:
1. Page A opens `index.html`, fills Start a chat (title "Friday plans", name "Ada"), and submits. It lands in the chat with a stage and no name prompt.
2. Read the join link from A's People tab.
3. Page B opens the link, sees "You're joining Friday plans", and submits the name "Ada": the prompt returns with `there is already someone called Ada`.
4. B submits "Bo". Both pages read two seats, Ada and Bo, through the page's model.
5. A sends "hello from A", B sends "hello from B". Each appears in the other's Chat tab.
6. B reloads: no prompt, still two seats, and A's message is still in history.
7. Page C opens the link after those messages and joins as "Cam": three seats on all three pages, and C's history holds both messages even though they predate its clock.
8. Reading `?group=<g>&topic=missing` with the same server and database shows a reason naming the topic.
9. Reading the link with `db` removed shows a reason naming `db`.
10. On the dashboard, the group's chat list shows "Friday plans".
11. Take a screenshot of A's and B's tables to `SMOKE_SHOTS`.

- [ ] **Step 4: Run it with the server up**

Run: `make relay-test`
Expected: contract passes and every e2e step reports ok. Fix any failure at its root, not by adding waits.

- [ ] **Step 5: Update the READMEs**

`engine/README.md`: the transport contract and where it lives. `webgl/README.md`: demo versus relay chat, and the known limits from the spec.

- [ ] **Step 6: Final checks and commit**

Run: `make test && make smoke && make relay-test`. Expected: all pass.
`git commit -m "test: two browsers meet over a local relay"`.
