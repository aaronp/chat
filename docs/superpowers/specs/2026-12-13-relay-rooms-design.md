# Chat on relay rooms: design

## Intent

Run the chat on relay's anonymous **shared rooms**. This is the steel-thread integration between the chat and relay as
relay stands today. The chat currently talks to an older relay API: groups, topic policies and `set_auth_disabled`.
None of these exist any more, so relay chats don't work at all at the moment.

The flow to support:
- Someone opens the landing page.
- They type or generate a room name, optionally add a code, and pick a display name.
- They share a link. The link carries the room name but never the code.
- Anyone with the link joins straight away. If the room has a code, they must also know and type it.

Rooms are ephemeral on relay, so the page says how long messages last. People can save the chat on their own device
and download it.

Permissioned relay topics come later. So does a "resume" that restarts a forgotten room from a saved chat with a
"State of the World" message. This work only lays the storage that resume will use.

## Goals

- **A landing page** with these fields: room (typed, or Generate), code (optional), your name, and Start/Join. Joining
  shows a share link and a QR code.
- **A new transport.** `transport/room.mjs` implements the existing transport contract on
  `client.shared(phrase, { code, identity })`. The engine, the stage model and the WebGL view don't change.
- **Real identity.**
  - Each device has its own chat key, and that key's address is the participant ID.
  - The stream drops any event whose `author` isn't the key that signed it, so nobody can act as someone else.
  - Names remain display labels, chosen by the person.
- **A visible TTL.** The chat shows how long messages last, read from relay's limits.
- **Saved chats on the device.** A small IndexedDB-backed API can save, list, load, delete and download chats. In the
  chat there are **Save** and **Download** controls. The landing page lists saved chats, with **Download** and
  **Delete** for each.

## Non-goals

- Permissioned relay topics.
- The resume / State of the World flow. The saved-chats API is shaped so a later version can rehydrate from it, but
  nothing here posts a snapshot.
- Showing a per-message or per-room countdown computed from the replay ("TTL via replay"). A later feature.
- Viewing a saved chat on the page. Download is the way to read it for now.
- The traditional UI (`Main.dc.html`). It stays a demo.
- Reconnection, presence and leaving a chat. The limits listed in the 2026-11-01 relay steel-thread spec still apply.

## Anti-goals

This work fails, even if it runs, in any of these cases:
- The code appears in a link, a QR code, a saved chat or anything stored. Only the person's own typing supplies it.
- The phrase reaches any server. It goes after `#` in links. The relay client keeps it local.
- `engine/` or the stage model learns about rooms, phrases, codes or relay.
- Application tests need a relay server. The in-memory transport stays the default.
- An event signed by one key can change state as another participant.

## Constraints from relay

These are not changed by this work.
- A room is defined by `phrase + code`. Relay normalises the phrase (trimmed, NFC, lowercase) but keeps the code's
  case. A different code is a different room, and an empty room looks the same as a wrong code. Nothing can report
  "wrong code".
- Each post's payload is at most 4096 bytes after encryption and signing. That leaves about 3.7 KB of event JSON,
  far below the engine's own 64 KiB `MAX_EVENT_BYTES`. A larger event is refused with relay's
  `payload too large (n > 4096 bytes)`, which the page shows.
- Relay deletes each message `retentionSecs` after it is sent; the shared default is 3600. A room's start
  (`chat.created`, the early joins) goes first. People already in the room keep their state. Someone who joins after
  the start has expired sees "waiting for this chat to start". That is accepted for now. The TTL notice and Save are
  the mitigation, and resume is the later fix.
- One rate limit (60 posts a minute) and one storage limit (5 MiB) are shared by all rooms on a deployment.
- Rooms use their own connection, which doesn't log in (`connect({ uri, db })` with no signer).

## Approaches

1. **Swap the transport (chosen).** Add `transport/room.mjs` with the same `send`/`subscribe`/`close` shape. The
   engine, session and view stay untouched.
2. **Build the chat directly on `SharedTopic`**, bypassing the transport. Rejected: it duplicates the replay and
   ordering logic the transport contract already gives, and it breaks the layering the 2026-11-01 spec set up.
3. **Load the relay client from a CDN (esm.sh)**, rather than vendoring it. Rejected for now: it needs a published
   version and the network. The page stays a static folder with a vendored bundle, rebuilt from the parent relay
   checkout.

## Design

### Links

```
webgl/Main.dc.html#room=<phrase>[&code=1][&server=<ws url>&db=<name>]
```

- The phrase goes in the fragment, URL-encoded, so a static host never receives it.
- `code=1` means "this room has a code: ask for it". It never carries the code itself.
- `server` and `db` are optional and default to `wss://maincloud.spacetimedb.com` and `aaronp-relay`.
- The existing `?menu=…&history=…&theme=…` query parameters keep working alongside the fragment.
- A link with no `room` runs today's single-browser demo, so `make smoke` keeps working.
- `transport/room-link.mjs` replaces `relay-link.mjs`. It has no imports, so the page and the Node tests share it:
  - `parseRoomLink(hash) → { kind: 'none' } | { kind: 'room', link: { phrase, needsCode, server, db } } | { kind: 'invalid', reason }`
  - `buildRoomLink(pageUrl, { phrase, needsCode, server, db })`. It omits `server` and `db` when they are the
    defaults.
  - `randomPhrase()`: a readable generated name, e.g. `amber-otter-42`.

### Identity

- **The chat key** is generated once per device and kept in `localStorage` under `chat.key`. It is used only as the
  `identity` for rooms, never as a relay login key. The participant ID is that key's lowercase `0x` address.
- **The name** is kept in `localStorage` under `chat.name` and prefilled on the landing page and the prompt. It is a
  label only. The engine still enforces uniqueness within a chat and the 1–16 character limit.
- **Rejoining.** A person is "back in their seat" when the replayed state has a participant whose ID is their key
  address. This replaces the `sessionStorage` participant ID. As a result, two tabs in one browser are now the same
  person. To try two people on one machine, use two browser profiles or a private window.
- **Starting a chat.** Start sends `chat.created` authored by the starter's key address, and then the starter's
  `participant.joined`.

### Transport contract change: the sender

The contract gains an optional sender. `onPayload(payload, sender?)` takes a lowercase address when the transport
knows who signed the payload, and nothing otherwise.

- **`transport/room.mjs`** passes the inner message's verified `publicKey`.
- **The memory transport** can be connected with a sender (`hub.connect({ sender })`). It then passes that sender with
  each payload it sent, so the check below can be tested without relay.
- **`createChat` (the stream)** handles payloads that come with a sender:
  - If the payload decodes to an event whose `author` isn't that sender, it is not applied. It goes to `dropped()` with
    the reason `author does not match sender`.
  - A payload with no sender behaves as today.
- This is the only place the check lives. It is transport-agnostic ("a sender"), so the engine stays free of relay
  vocabulary.

### Room transport (`transport/room.mjs`)

`connectRoom({ phrase, code, server, db, identity }) → transport`:

- It connects without logging in and calls `client.shared(phrase, { code, identity })`. Derivation takes about 0.1 s,
  and the page shows "opening…" meanwhile.
- `send(payload)` decodes the bytes as UTF-8, with fatal decoding, and calls `room.send(text)`.
  - It rejects with relay's error text (size, rate, storage), or with `payload must be UTF-8 text` for bytes that
    aren't valid UTF-8.
  - Delivered payloads are the content as UTF-8 bytes.
- **Contract change** *(my call)*. The 2026-11-01 rule "payloads are opaque" narrows to "payloads are UTF-8 text, and
  opaque otherwise".
  - Why: the engine only ever sends UTF-8 JSON, and base64 would cost a third of the roughly 3.7 KB budget.
  - The contract test "payload bytes survive unchanged" keeps its invalid-UTF-8 case for the memory transport only.
  - The shared suite uses UTF-8 text, including non-Latin text and emoji.
- `subscribe` delivers the history in ascending message ID, then `onReady`, then new messages in ID order, with no
  duplicates. It keeps the existing "pull the history, then treat watch as a signal, deliver only IDs above the last
  delivered" approach unless `SharedTopic.watch` alone meets the contract. The contract test decides.
  - Pulls happen one at a time, and a signal that arrives mid-pull queues one more.
  - An empty room is ready straight away.
- `onLost` fires when the connection closes or the watch fails.
- It also exports `roomLimits({ server, db }) → { retentionSecs, maxPayload }`, from `client.limits().shared`, for
  the TTL notice.
- `transport/relay.mjs` (groups and topics) and its tests are deleted. The engine and the view never imported it
  directly.

### Landing page (`index.html`, `dashboard.mjs`)

```
Circle chat
┌ Start or join a room ───────────────────────────┐
│ Room  [amber-otter-42        ] [Generate]        │
│ Code  [            ] (optional — share it separately) │
│ Your name [Iris    ]                             │
│ [Start / Join]                                   │
└──────────────────────────────────────────────────┘
┌ Saved chats ────────────────────────────────────┐
│ Lunch plans · amber-otter-42 · saved 12 Dec 22:31 [Download] [Delete] │
└──────────────────────────────────────────────────┘
WebGL (Demo) · Traditional (Demo)
```

- **Start / Join** saves the name and goes to the room link. It passes the code in `sessionStorage`, keyed by the room
  link, so the chat page can open the room without asking again. The code is removed from `sessionStorage` as soon as
  the chat page reads it.
- Start versus join is decided on the chat page after replay:
  - If the room has no `chat.created` **and the person came from the landing page**, they are offered **Start this
    chat** with a title field, prefilled with the room phrase. The `sessionStorage` handover records where they came
    from.
  - Someone who opened a shared link never starts a chat. A wrong code leads to an empty room, and they must not
    create a second chat there by mistake. *(My call.)*
  - Otherwise they join.

  This replaces the separate Start and Join forms.
- The server and db fields move behind a small "Advanced" disclosure, with the defaults above.
- The demo links stay, labelled as demos.

### Entering a chat (WebGL page)

1. Parse the fragment. If it says `code=1` and no code was handed over from the landing page, show a code prompt:
   "This room needs its code." The code is used for this page load only and is never stored.
2. Show "opening…", connect, and replay until `onReady`. If that fails, show the reason and a link back.
3. Then:
   - **No `chat.created`, empty room, came from the landing page:** offer **Start this chat** (title, then name).
   - **No `chat.created`, empty room, opened a link:** "Nobody has started this chat yet. If you were given a code,
     check it: a different code is a different room." Keep listening.
   - **No `chat.created`, room has events:** "Waiting for this chat to start. Messages here last <TTL>, so its start
     may have expired." Keep listening.
4. If the state already has a participant with my key address, I'm seated and no prompt appears.
5. If the table is full, say so, as today.
6. Otherwise, prompt for a name (prefilled from `chat.name`) and send `participant.joined` with my key address as both
   `author` and `id`. If it's rejected (for example, the name is taken), the prompt returns with the reason.

The view-only behaviour behind the prompt and the lost-connection banner stay as they are.

### In the chat

- **TTL notice**, near the room name: "Messages vanish <1 hour> after they're sent. Save to keep a copy." The duration
  comes from `roomLimits`, formatted in plain units. A retention of 0 shows "Messages are kept."
- **Share**: Copy link and a QR code of the room link, with `code=1` when the room has a code and never the code itself.
  The QR code comes from the `qrcode` package, bundled once into `vendor/qrcode.js` by a make target, the same way as
  the relay client. *(My call.)*
- **Save** stores the chat in the saved-chats store. It replaces any earlier save of the same chat (same room and same
  chat ID). A different chat started later in the same room is kept alongside. *(My call.)*
- **Download** saves a JSON file of the same record.

### Saved chats (`store/saved.mjs`, IndexedDB)

The database is `circle-chat`, with an object store `chats` keyed by `key`.

```
type SavedChat = {
  key: string;            // `<room topic address>:<chat id from chat.created>`, or `<address>:` before there is one.
                          // One save per chat, so a later chat in the same room never overwrites an earlier one.
  title: string | null;   // from chat.created, if seen
  phrase: string;         // the room phrase, so a later resume can find the room; NEVER the code
  needsCode: boolean;
  server: string; db: string;
  savedAt: number;        // ms
  self: string | null;    // my participant id (key address) in this chat
  events: object[];       // the decoded events, in stream order
};
saveChat(chat: SavedChat): Promise<void>
listChats(): Promise<Omit<SavedChat, 'events'>[]>   // newest first
loadChat(key: string): Promise<SavedChat | null>
deleteChat(key: string): Promise<void>
downloadChat(chat: SavedChat): void                 // a Blob of JSON, file name from title or phrase + date
```

- The module takes the IndexedDB factory as a parameter (`createSavedChats(indexedDB)`), so Node tests can pass an
  in-memory fake. No new dependency.
- What gets saved is the events the stream folded, which is enough to rebuild the state with `apply`. A later resume
  can turn a `SavedChat` into a State of the World snapshot.

### Vendored client and make targets

- `make relay-bundle` builds `vendor/relay-client.js` from the parent checkout (`..`), not `relay/` inside this repo.
- `make relay-setup` is removed. A local relay is the parent repo's `make dev` (127.0.0.1:3025, `aaronp-relay`), and
  rooms need no setup.
- `make relay-test` runs the contract against `transport/room.mjs` on that local server, then runs the two-browser
  test.
- The README's "Running on relay" section is updated to match.

## Testing

**`make test`** (no server):
- `room-link`: build/parse round-trip, Unicode phrases, `code=1`, defaults omitted, an invalid server, and no `room`
  meaning `none`. The code must never appear in a built link.
- The stream's sender check:
  - With a memory hub connected with sender A, an event authored by A applies.
  - An event authored by B but sent as A goes to `dropped()`.
  - A payload with no sender behaves as before.
- Entry decisions (`entryScreen` updated):
  - a code is needed and none was given;
  - an empty room, which leads to start;
  - events but no `chat.created`, which leads to waiting;
  - seated by key address;
  - full;
  - the name prompt.
- Saved chats against a fake IndexedDB:
  - save then load;
  - a second save of the same chat overwrites, while a different chat in the same room is kept alongside;
  - list is newest first and has no events;
  - delete;
  - no field ever holds the code.
- The existing engine and session tests stay green, plus a boundary test that `engine/` has no `room`, `phrase`,
  `code` or relay vocabulary.

**`make relay-test`** (gated, needs the parent's `make dev` and a browser):
- The transport contract against `transport/room.mjs`, with a fresh random phrase per run.
- Two browsers:
  - one starts a chat from the landing page with a code;
  - the other opens the copied link, is asked for the code, types it and gives a name;
  - each sees the other;
  - a message from each reaches the other.
- A wrong code, entered by someone who opened a link, shows the "nobody has started this chat yet — check the code"
  screen and offers no Start.

## Known limits

- Joining after the room's start has expired shows "waiting". Resume (later) fixes this.
- Two tabs in one browser are one person, because the key is per device.
- The rate and storage budgets are shared with every other room on the deployment.
- The phrase stays in browser history through the link fragment, the same as relay's own room links.

## Left to the builder

- Internal names and file layout inside `transport/` and `store/`.
- The word list for `randomPhrase`.
- Landing page markup and style, kept in the existing visual language.
- Where the TTL notice, Save, Download and Share sit in the WebGL page's existing chrome.
- The fake IndexedDB used in tests.
