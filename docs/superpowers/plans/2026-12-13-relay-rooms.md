# Chat on Relay Rooms: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The chat runs on relay's anonymous rooms. It has a landing page (room, optional code, name), share links
that never carry the code, per-device signed identity, a visible TTL, and saved chats on the device.

**Architecture:**
- **Engine:** unchanged, apart from one rule in the stream: an event is applied only if its `author` matches the
  transport's sender.
- **Room transport:** `transport/room.mjs`, built on relay-client 2.0. It implements the existing transport contract.
- **Pure modules:** links, entry decisions and the saved-chats store are pure or injectable modules, tested in Node.
- **Pages:** `index.html` and `webgl/Main.dc.html` wire it all together.

**Tech Stack:**
- Plain ES modules, no build step.
- `node --test`.
- Vendored bundles in `vendor/`, built with `bun build` from the parent relay checkout (`..`): `relay-client.js` and
  `qrcode.js`.
- IndexedDB.

**Spec:** docs/superpowers/specs/2026-12-13-relay-rooms-design.md (with the relay side in
`../docs/superpowers/specs/2026-12-13-signed-envelopes-design.md`).

**Prerequisite:** relay-client 2.0. The relay plan `../docs/superpowers/plans/2026-12-13-signed-envelopes.md` must be
complete before Task 4.

## Global Constraints

**Links**
- The link form is `webgl/Main.dc.html#room=<phrase>[&code=1][&server=<ws url>&db=<name>]`.
- The phrase goes only in the fragment.
- `code=1` means "ask for a code". The code itself never appears in a link, QR, saved chat, `localStorage` or log.
- The defaults are `wss://maincloud.spacetimedb.com` and `aaronp-relay`, and they are left out of built links.

**Storage keys**
- The chat key is in `localStorage['chat.key']`. It is a 0x 64-hex key, generated once.
- The name is in `localStorage['chat.name']`.
- The landing page hands over to the chat page through `sessionStorage['chat.handover']`, holding
  `{ room: <link fragment>, code, fromLanding: true }`. The chat page removes it on read.

**Identity and the stream**
- The participant ID is the lowercase address of the chat key.
- Start sends `chat.created` (authored by that ID), then `participant.joined` with `author = id = that ID`.
- `onPayload(payload, sender?)`. When the transport gives a sender, `createChat` drops events whose `author !== sender`
  into `dropped()` with the reason `author does not match sender`.

**Room transport**
- Sends use `contentType: 'application/json'`.
- Payloads are opaque bytes. The full shared contract suite applies.
- The sender passed up is the message's verified `publicKey`.

**Entry screens**
- Only someone who arrived from the landing page is offered "Start this chat" in an empty room.
- A link opener in an empty room sees: "Nobody has started this chat yet. If you were given a code, check it: a
  different code is a different room."
- A room with events but no `chat.created` shows: "Waiting for this chat to start. Messages here last <TTL>, so its
  start may have expired."

**In the chat**
- TTL copy: "Messages vanish <duration> after they're sent. Save to keep a copy." For a retention of 0, the copy is
  "Messages are kept."

**Saved chats**
- Stored in IndexedDB database `circle-chat`, store `chats`, keyed by `key = "<room address>:<chat id or ''>"`.
- A record is `SavedChat` as in the spec. It holds no code field.

**Boundaries**
- `engine/` and the stage model contain no `room`, `phrase`, `code`, `relay` or `0x` vocabulary.
- `make test` needs no server.

## Review Focus

1. **A phrase with spaces, `&`, `#` or emoji.** It survives link building, the QR code, a reload and joining. Test in
   Task 1.
2. **Reloading the chat page after joining.** The person is seated again without a prompt, because the replayed state
   has their key address. The handover code is gone after a reload, so a coded room asks for the code again, then seats
   them. Test in Task 5 (entry) and Task 7 (e2e).
3. **A name that's already taken.** The prompt comes back with the engine's reason, and the person can retry. Test in
   Task 5.
4. **An event too large for a room** (about 3.4 KB; a long message or a poll). The page shows relay's
   `payload too large` text, and the state doesn't change. Test in Task 4 (transport contract run) and Task 7 (page
   shows the error).
5. **Corrupt `chat.key` in localStorage.** A new key is generated rather than the page failing. Test in Task 5.

---

### Task 1: Room links

**Files:**
- Create: `transport/room-link.mjs` and `transport/test/room-link.test.mjs`

**Interfaces (produced):**
```js
export const DEFAULT_SERVER = 'wss://maincloud.spacetimedb.com';
export const DEFAULT_DB = 'aaronp-relay';
export function parseRoomLink(hash) // → { kind:'none' } | { kind:'room', link:{ phrase, needsCode, server, db } } | { kind:'invalid', reason }
export function buildRoomLink(pageUrl, { phrase, needsCode, server, db }) // string; fragment only; defaults omitted
export function randomPhrase()     // '<adjective>-<animal>-<2 digits>', e.g. 'amber-otter-42'
```
The module has no imports.

- [ ] **Step 1: Write the failing tests.**
  - **Round trip.** `parseRoomLink(new URL(buildRoomLink('https://x/chat/webgl/Main.dc.html?theme=ink', L)).hash)`
    round-trips each of these to the same `link`:
    - `L = { phrase: 'Lunch & #plans 🍜', needsCode: true, server: 'ws://127.0.0.1:3025', db: 'relay-dev' }`;
    - `L` with the default server and db.
  - **The query survives.** The built URL keeps `?theme=ink`.
  - **Defaults are left out.** With the defaults, the built URL contains no `server=` or `db=`.
  - **Codes never leak.** The built URL never contains `code=` with any value other than `1`. Building from an object
    that has an extra `code: 'secret'` property doesn't include `secret`.
  - **Parsing:**
    - `parseRoomLink('')` and `parseRoomLink('#theme=x')` give `{ kind: 'none' }`.
    - `parseRoomLink('#room=')` gives `invalid`.
    - `parseRoomLink('#room=a&server=http://x')` gives `invalid` with the reason `server must be a ws:// or wss://
      address`.
  - **Generated phrases.** `randomPhrase()` matches `/^[a-z]+-[a-z]+-\d{2}$/`.
- [ ] **Step 2: Run `node --test transport/test/room-link.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement it.** Use `URLSearchParams` on the fragment.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: room links (phrase in the fragment, never the code)`

---

### Task 2: The stream checks authors against the transport's sender

**Files:**
- Modify: `engine/store.mjs`, `transport/memory.mjs`, `transport/test/contract.mjs`
- Tests: `engine/test/store.test.mjs`, `transport/test/memory.test.mjs`, `engine/test/boundaries.test.mjs`

**Interfaces:**
- **Produces:**
  - `onPayload(payload, sender?)` in the contract.
  - `createMemoryHub().connect({ sender } = {})`: the payloads it sends are delivered with that sender.
  - `createChat` drops events whose `author !== sender` when a sender is given.

- [ ] **Step 1: Write the failing tests.**
  - **`store.test.mjs`:** set up a hub with `a = hub.connect({ sender: 'pa' })` and a chat on
    `hub.connect({ sender: 'pb' })`.
    - An event authored `pa` and sent through `a` is applied.
    - An event authored `pb` but sent through `a` is not applied. `dropped()` has one entry with the reason
      `author does not match sender`.
    - A plain `hub.connect()` with no sender applies events as before.
  - **`memory.test.mjs`:** a subscriber's `onPayload` receives `(payload, 'pa')` for sends through a sender-bound
    connection, and `(payload, undefined)` otherwise.
  - **`contract.mjs`:** add one contract test. When `connect()` returns a transport that advertises `sender` (an
    optional `sender` property), every delivered payload comes with that sender.
  - **`boundaries.test.mjs`:** `engine/` has no `phrase`, `relay`, `room.mjs` or `0x` strings. Use the existing
    pattern in the file.
- [ ] **Step 2: Run `make test`.** Expected: the new tests fail.
- [ ] **Step 3: Implement it.** `dropped()` entries may become `{ payload, reason }` objects, provided the existing
  tests still pass. Update them if they inspect `dropped()`.
- [ ] **Step 4: Run `make test`.** Expected: all pass.
- [ ] **Step 5: Commit.** `feat(engine): drop events whose author isn't the transport's sender`

---

### Task 3: Saved chats (IndexedDB)

**Files:**
- Create: `store/saved.mjs`, `store/test/saved.test.mjs`
- Modify: `Makefile`, so that `test` includes `'store/test/*.test.mjs'`

**Interfaces (produced):**
```js
export function createSavedChats(indexedDB) // → { saveChat, listChats, loadChat, deleteChat }
//   saveChat(chat: SavedChat): Promise<void>   (put by chat.key)
//   listChats(): Promise<Omit<SavedChat,'events'>[]>  newest savedAt first
//   loadChat(key): Promise<SavedChat|null>;  deleteChat(key): Promise<void>
export function savedKey(roomAddress, chatId)  // `${roomAddress}:${chatId ?? ''}`
export function downloadChat(chat, doc = document) // JSON Blob, file name `<title or phrase>-<YYYY-MM-DD>.json` (unsafe chars → '-')
// SavedChat = { key, title, phrase, needsCode, server, db, savedAt, self, events }
```

- [ ] **Step 1: Write the failing tests** against a small in-memory fake of `indexedDB`, written in the test file.
  It needs `open`, `onupgradeneeded`, `transaction`, `objectStore`, `put`, `get`, `getAll` and `delete`, with request
  `onsuccess`/`onerror`.
  - Save then load returns an equal record.
  - A second save with the same key overwrites it.
  - `savedKey(addr, 'c1')` and `savedKey(addr, 'c2')` are both kept.
  - `listChats` is newest first and its entries have no `events`.
  - `deleteChat` removes the record.
  - `saveChat({ ...rec, code: 'x' })` stores no `code` property. The store copies only the `SavedChat` fields.
  - `downloadChat` with a fake `doc` (`createElement('a')` with a `click` spy, and `URL.createObjectURL` stubbed)
    uses the file name `Lunch-plans-2026-12-13.json` for the title `Lunch plans` saved on that date.
- [ ] **Step 2: Run `node --test store/test/saved.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run `make test`.** Expected: all pass.
- [ ] **Step 5: Commit.** `feat: saved chats store on IndexedDB`

---

### Task 4: Room transport and vendored bundles

**Files:**
- Create: `transport/room.mjs`
- Modify: `vendor/relay-client.js` (rebuilt), `Makefile`, `transport/test/relay-contract.mjs`. That file is rewritten
  for rooms and keeps its name, so `make test` still skips it.
- Create: `vendor/qrcode.js`, built by a new `make qr-bundle`
- Modify: `.gitignore`, only if the build leaves files behind

**Interfaces:**
- **Consumes:** relay-client 2.0. Specifically:
  - `connect({ uri, db })`;
  - `client.shared(phrase, { code, identity })` → `{ address, send(body, { contentType }), pull(), watch(onMessage,
    onError) }`;
  - `Message { id, publicKey, bytes, ... }`;
  - `client.limits()`;
  - `privateKeySigner`, `generatePrivateKey`.
- **Produces:**
```js
export async function connectRoom({ phrase, code, server, db, identity }) // → transport { address, send, subscribe, close, sender }
//   sender: identity's lowercase address (own sends); delivered payloads carry each message's publicKey
export async function roomLimits({ server, db }) // → { retentionSecs, maxPayload }  (client.limits().shared)
export { privateKeySigner, generatePrivateKey }  // re-exported for the pages
```
- **Make targets:**
  - `relay-bundle`:

    ```
    cd .. && bun install && bun build client/src/index.ts --target browser --format esm --outfile chat/vendor/relay-client.js
    ```

  - `qr-bundle`: bundle the `qrcode` package's browser build to `vendor/qrcode.js` as ESM, exporting `toDataURL`.
    Install it in a temp dir or with `bunx`, so the chat gets no `package.json`.
  - `relay-test`: runs `node --test transport/test/relay-contract.mjs`, then `node webgl/test/relay-e2e.mjs`, against
    the parent's `make dev` server (`ws://127.0.0.1:3025`, `aaronp-relay`).
  - Remove `relay-setup`.

- [ ] **Step 1: Rebuild `vendor/relay-client.js`** from the 2.0 client (`make relay-bundle`). Build `vendor/qrcode.js`
  (`make qr-bundle`).
- [ ] **Step 2: Rewrite `transport/test/relay-contract.mjs`.** It runs `transportContract('room', …)`, where each
  `open()` uses a fresh `randomPhrase()` and its own identities.
  - Keep the existing settle and wait-until-ready helpers.
  - Add a test: `send` of a 5000-byte payload rejects with `/payload too large/`, and nothing is delivered
    (Review Focus 4).
- [ ] **Step 3: Implement `connectRoom`.**
  - Keep the existing pull-then-signal ordering from `transport/relay.mjs`: pull the history sorted, `onReady`, then
    treat each `watch` delivery as a signal to deliver messages with ids above the last one delivered. Switch to
    `watch` alone only if the contract passes with it.
  - Keep the `CONNECT_TIMEOUT_MS` guard and the `onLost` behaviour.
- [ ] **Step 4: Run the gated contract** against a local relay (`cd .. && make dev`, then `make relay-test` up to the
  contract part). Run it outside the sandbox. Expected: PASS. Also run `make test`, which must pass without a server.
- [ ] **Step 5: Commit.** `feat: room transport on relay-client 2.0; vendor relay client and qrcode`

---

### Task 5: Identity and entry decisions

**Files:**
- Create: `webgl/identity.mjs`
- Modify: `webgl/entry.mjs`, `webgl/session.mjs`, `webgl/test/entry.test.mjs`, `webgl/test/session.test.mjs`

**Interfaces:**
- **Produces:**
```js
// webgl/identity.mjs (storage injected for tests; key helpers injected so Node tests need no bundle)
export function loadChatKey(storage, { generate, isValid }) // returns the key; regenerates and saves if missing or invalid
export function loadName(storage) / saveName(storage, name)
export function takeHandover(session, fragment) // → { code, fromLanding } | null; removes it; only if its room matches
// webgl/entry.mjs
export function entryScreen(state, { ready, self, empty, fromLanding, savedName, maxSeats })
//   → { screen: 'loading' | 'start' | 'unstarted' | 'waiting' | 'seated' | 'full' | 'auto-join' | 'prompt', title?, self? }
// webgl/session.mjs
join(name, id)  // id is now required: the participant id (key address)
startChat(title, id) // sends chat.created (author id), then joins as id; resolves { id } | { error }
```
The `participantKey` and `nameKey` sessionStorage helpers are removed.

- [ ] **Step 1: Write the failing tests.**
  - **`entryScreen`:**
    - not ready gives `loading`;
    - empty and `fromLanding` gives `start`;
    - empty and not `fromLanding` gives `unstarted`;
    - events but no title gives `waiting`;
    - `self` is a participant gives `seated`;
    - full gives `full`;
    - a saved name gives `auto-join`;
    - otherwise `prompt`.
  - **Session:**
    - `join('Iris', '0xabc…')` produces `participant.joined` with `author` and `id` both `0xabc…`.
    - A second join with a taken name resolves `{ error }` with the engine's reason (Review Focus 3).
    - `startChat('Lunch', id)` on an empty memory hub leads to the title `Lunch` and `id` seated.
  - **Identity:**
    - `loadChatKey` with an empty fake storage generates and saves a key.
    - With the value `'garbage'` it regenerates (Review Focus 5).
    - `takeHandover` returns and deletes a matching handover, and ignores one for another room.
- [ ] **Step 2: Run `make test`.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run `make test`.** Expected: all pass.
- [ ] **Step 5: Commit.** `feat(webgl): key-based identity and room entry decisions`

---

### Task 6: Landing page

**Files:**
- Modify: `index.html`, `dashboard.mjs`

**Interfaces:**
- **Consumes:**
  - Task 1: `buildRoomLink`, `randomPhrase`, `DEFAULT_*`.
  - Task 3: `createSavedChats(indexedDB)`, `downloadChat`.
  - Task 5: `loadName`, `saveName`.
- **Produces:** the page described in the spec:
  - **Room field.** Prefilled with `randomPhrase()`, with a Generate button.
  - **Code field.** Optional, with the hint "share it separately".
  - **Your name.** Prefilled from `chat.name`.
  - **Advanced disclosure.** Server and db fields.
  - **Start / Join.** It saves the name, writes the `chat.handover` with the code and `fromLanding: true`, and goes to
    `buildRoomLink(webgl page, { phrase, needsCode: !!code, server, db })`.
  - **Saved chats list.** Title, phrase and saved time for each, with Download and Delete.
  - **Demo links.** Kept, labelled as demos.
  - The old Start, Join and List forms are removed.

- [ ] **Step 1: Implement it.** Relay modules load on demand, as now, so the demo links keep working if a bundle fails.
- [ ] **Step 2: Verify with `make test` and a quick check with `make dev`.**
  - Generate changes the room.
  - Start navigates to `…/webgl/Main.dc.html#room=…`, with no code in the URL.
  - The saved list renders. Seed one record through the console, or through a scratch script with the store.

  Say which check you ran.
- [ ] **Step 3: Commit.** `feat: landing page for rooms (typed or generated, optional code, name, saved chats)`

---

### Task 7: The chat page on rooms, end-to-end test, cleanup, README

**Files:**
- Modify: `webgl/boot.mjs`, `webgl/Main.dc.html`, `webgl/test/relay-e2e.mjs`, `README.md`
- Delete: `transport/relay.mjs`, `transport/relay-link.mjs`, `transport/test/relay-link.test.mjs`

**Interfaces:**
- **Consumes:** Tasks 1–5.
- **Produces:**
  - **Boot.** `boot.mjs` sets `ChatRoute = parseRoomLink(location.hash)` and, for a room route, loads `room.mjs` and
    `identity.mjs`. It publishes:

    ```
    ChatRoom = { connectRoom, roomLimits, buildRoomLink, privateKeySigner, generatePrivateKey, createSavedChats, downloadChat, savedKey, toDataURL }
    ```

  - **`Main.dc.html`:** `enterRelay` becomes `enterRoom`, in this order:
    1. `takeHandover`.
    2. If the link has `code=1` and no handover code was taken, show the code prompt ("This room needs its code.").
    3. Show "opening…" while `connectRoom` runs.
    4. `createSession` on the transport.
    5. `entryScreen`, with `self` set to the key address and `empty` meaning `chat.events()` and `dropped()` are both
       empty.
    6. Show the screens. Copy is in Global Constraints, and `start` shows a title field prefilled with the phrase.
    7. Join or start through `session.join(name, self)` or `session.startChat(title, self)`.
  - **In the chat:**
    - the TTL notice, from `roomLimits`;
    - Share, with the link and a QR code (`toDataURL`), where the link carries `code=1` when a code was used;
    - Save, which puts a `SavedChat` built from `chat.events()` keyed by `savedKey(transport.address,
      chatInfo.id(state))`;
    - Download.

    `relayVals` is adapted to all of this.
  - A send failure shows relay's text in the existing error slot (Review Focus 4).
  - **README.** "Running on relay" covers the parent `make dev`, then `make relay-bundle` and `make qr-bundle`, then
    `make relay-test`. It also gets a short "Rooms" section covering links, codes, TTL and saving.

- [ ] **Step 1: Rewrite `webgl/test/relay-e2e.mjs`** (two browsers, against the parent's local relay):
  - **Coded start and join.**
    - Page A opens `index.html`, types a room, the code `k3y` and the name `Ana`, and presses Start. It gets the
      start screen and starts the chat titled `Lunch`.
    - Page A copies the share link, which has `code=1` and no `k3y`.
    - Page B opens the link, is asked for the code, types `k3y`, and joins as `Ben`.
    - Each sees the other's seat, and a message sent from each appears on the other.
  - **Reload.** Page B reloads. It is asked for the code again, types it, and is seated without a name prompt
    (Review Focus 2).
  - **Wrong code.** Page C opens the link and types `nope`. It sees the "Nobody has started this chat yet… check it"
    text and no Start control.
  - **Save.** Page A presses Save. The landing page then lists `Lunch`.
- [ ] **Step 2: Implement the page wiring, delete the old relay transport files, and update the README.**
- [ ] **Step 3: Verify.**
  - `make test` passes, with no server.
  - `make smoke` passes, so the demo still runs.
  - `make relay-test` passes against the parent's `make dev`. Run it outside the sandbox. It needs a browser and a
    local port.
  - Stop anything you start, by PID.
- [ ] **Step 4: Commit.** `feat(webgl): chat on relay rooms — code prompt, start/join, TTL, share QR, save`
