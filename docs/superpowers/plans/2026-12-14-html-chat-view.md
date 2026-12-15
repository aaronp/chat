# HTML Chat View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A responsive, WebGL-free chat page for relay rooms (phones, Safari) on the same engine, session and actions as the WebGL page, plus two small changes to the WebGL page: expiry offers only two choices, and "minuted" becomes "disappearing messages".

**Architecture:** The relay lifecycle glue moves out of `webgl/Main.dc.html` into `webgl/room-host.mjs` (no DOM). A pure projection, `webgl/list-view.mjs`, turns the stage model into the HTML message list. `html/Main.dc.html` is a Design Component on the shared modules. `webgl/boot.mjs` redirects room links to it when WebGL can't run (`webgl/view-route.mjs` decides).

**Tech Stack:** Design Components (`<x-dc>` + logic class) on `webgl/support.js` and the vendored React, ES modules (`.mjs`, no build), `node --test`, and the CDP browser harness (`webgl/test/browser.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-14-html-chat-view-design.md`

## Global Constraints
- No new chat behaviour: rules stay in `engine/`, `webgl/session.mjs`, `webgl/actions.mjs` and `webgl/stage-model.mjs`. The HTML page only dispatches existing actions.
- The engine's protocol doesn't change. `engine/settings.mjs` keeps `'both'` in `messages.expiry`, so old events still replay the same everywhere.
- The setting key `webgl.minuted` and the `record` action keep their names. Only the wording people see changes.
- The room code never goes into `localStorage`, a saved chat, a download or a log.
- HTML page: `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`, inputs at 16px, tap targets at least 44px, safe-area bottom padding, one column under 600px.
- Every file the deployed pages load must be in `.github/workflows/pages.yml`'s `cp -R` list (`site.test.mjs` checks this).
- `make test` stays green after every task.

## Review Focus
- A room whose history already contains `expiry: 'both'` must replay the same lives as before (Task 1 test `legacy both still replays`).
- `private=1` link, reload on the HTML page: it asks for the code again and never finds it in storage (Task 3 test `code is asked again after reload and never stored`).
- A per-message action on a bubble that died between render and tap shows the engine's refusal text and doesn't throw (Task 6 smoke: react on an expired message shows an alert).
- A Safari user opening the demo (no `#room`) stays on the WebGL page (Task 5 test `no room never redirects`).
- Disappearing messages turned off, then on: messages said while off stay in the list, later ones fade (Task 4 test `kept while off, fading after`).

---

### Task 1: Expiry offers two choices

**Files:**
- Modify: `webgl/actions.mjs:34` (`Schemas.Settings.expiry` enum → `['timer', 'next-speaker']`, and its description)
- Modify: `webgl/Main.dc.html:2417` (drop the `['both', 'Both']` option)
- Modify: `webgl/test/behaviour.test.mjs:166-172`, `webgl/test/session.test.mjs:164-166`
- Leave unchanged: `engine/settings.mjs:13`, `webgl/stage-model.mjs:133-134`

- [ ] **Step 1: Write the failing tests.**
  - In `session.test.mjs`, test `settings refuses expiry both`: `s.dispatch({ type: 'settings', settings: { expiry: 'both' } }, 0)` returns `{ error }` whose text names `expiry`.
  - Change the existing line 164 test to use `expiry: 'next-speaker'`.
  - In `behaviour.test.mjs`, replace `both: whichever comes first wins` with `legacy both still replays`. It sends a raw engine event, `commands.setSetting(state, { author, key: 'messages.expiry', scope: { room: null }, value: 'both' }, ctx)`, through the session's chat, then asserts the same two `close(...)`/`cause` results the old test had.
- [ ] **Step 2: Run them.** `node --test webgl/test/session.test.mjs webgl/test/behaviour.test.mjs`. Expected: `settings refuses expiry both` FAILS (dispatch succeeds). `legacy both still replays` passes, since the engine still accepts the value.
- [ ] **Step 3: Implement.** Narrow the enum in `actions.mjs` and drop the WebGL option.
- [ ] **Step 4: Run it.** `make test`. Expected: all pass.
- [ ] **Step 5: Commit.** `fix(webgl): expiry is timer or next speaker; 'both' only replays from old rooms`

### Task 2: "Minuted" becomes "Disappearing messages" (WebGL page wording)

**Files:**
- Modify: `webgl/Main.dc.html` (lines 791, 863 area, 2052, 2058, 2243, 2263, 2377, 2543, 2652-2653: every people-facing "minute" string)
- Create: `webgl/test/wording.test.mjs`

- [ ] **Step 1: Write the failing test.** `wording.test.mjs`, test `no people-facing "minuted" wording`: read `webgl/Main.dc.html`, remove every `webgl.minuted`, and assert that no `/\bminut(ed|ing|es)\b/i` match is left inside a quoted string or template text. Also assert that `'Disappearing messages'` appears.
- [ ] **Step 2: Run it.** `node --test webgl/test/wording.test.mjs`. Expected: FAIL, listing the matches.
- [ ] **Step 3: Implement.** Disappearing **on** = not minuted.
  - Status text: `Disappearing messages on` / `Disappearing messages off`.
  - Toggle label: "Turn off disappearing messages: what's said is kept in the chat history" / "Turn on disappearing messages: new messages fade and aren't kept".
  - Empty history: "Nothing kept yet".
  - Confirm modals: "Disappearing messages are on. Pinning keeps …" and so on.
  - Private hint: "Private: this room's chat always disappears."
  - Public hint: "Public: while disappearing messages are off, this room's chat is kept in the history as its own column."
- [ ] **Step 4: Run it.** `make test`. Expected: all pass.
- [ ] **Step 5: Commit.** `feat(webgl): "minuted" is now "disappearing messages" (off = kept)`

### Task 3: Shared room glue, `webgl/room-host.mjs`

**Files:**
- Create: `webgl/room-host.mjs`, `webgl/test/room-host.test.mjs`
- Modify: `webgl/Main.dc.html` (`enterRoom`, `openRoom`, `onRelayChange`, `showEntry`, `entryStep`, `takeSeat`, `share`, `savedChat`, and the relay part of `relayVals`, at lines 1304-1413 and 2287-2350, now call the host)
- Modify: `package.json` `files` (add `webgl/room-host.mjs` only if the CLI imports it; it doesn't today, so leave it)

**Interfaces:**
- Produces: `createRoomHost({ route, storage: { local, session }, location: { hash, pathname, search, href }, replaceHash(hash), room: ChatRoom-shaped { connectRoom, roomLimits, shareLink, stripInvite, privateKeySigner, generatePrivateKey, savedKey, toDataURL }, identity: ChatIdentity-shaped { takeHandover, loadChatKey, loadName }, entry: { entryScreen }, createSession, newChatId, maxSeats })` → `host`.
- `host.state()` → `{ phase: 'failed' | 'code' | 'loading' | 'entry' | 'seated' | 'lost', entry: entryScreen result or null, reason: string | null, joining: boolean, entryError: string | null, error: string | null, self: string | null, limits, share: { link, qr, includeCode, name } | null }`.
- `host.subscribe(fn)` → unsubscribe. `fn()` is called on every state change and on every session `changed`.
- `host.session` → the `createSession` result, or null before connecting.
- `host.open()` (does what `enterRoom` does now), `host.submitCode(code)`, `host.start(name)`, `host.join(name)`, `host.setShare({ includeCode?, name? })`, `host.savedChat()`, `host.close()`.
- `host.clearError()` clears `error`.

- [ ] **Step 1: Write the failing tests.** `room-host.test.mjs`, using `createMemoryHub` for `connectRoom`, fake storages (`Map`-backed `getItem/setItem/removeItem`) and the real `entry.mjs`, `room-link.mjs` and `identity.mjs`. Tests:
  - `invalid link fails with the link reason`: the phase is `'failed'` and the reason starts "This chat link doesn’t work".
  - `private link without a code asks for one`, then `submitCode('c')` moves to `'loading'` and then `'entry'`.
  - `code is asked again after reload and never stored`: after a full run, no storage value contains the code. A second host on the same storages starts in `'code'`.
  - `invite code and name are stripped from the hash`: `replaceHash` is called with no `code=`/`name=`, and with a link name the host auto-joins as that name (phase `'seated'`).
  - `empty room from the landing page with a saved name auto-starts`: phase `'seated'`, and the chat title is the phrase.
  - `lost before ready fails, after ready is lost`.
  - `share link has private=1 and no code unless includeCode`.
  - `savedChat never contains the code`.
- [ ] **Step 2: Run them.** `node --test webgl/test/room-host.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `room-host.mjs`.** Move the bodies from the methods listed above, replacing `this.setState` with internal state plus notify, and `window.*`/`location`/`history`/`sessionStorage` with the injected arguments. Keep every comment about the code's lifetime.
- [ ] **Step 4: Run them.** `node --test webgl/test/room-host.test.mjs`. Expected: PASS.
- [ ] **Step 5: Switch the WebGL page to the host.**
  - `webgl/boot.mjs` publishes `createRoomHost` on `globalThis.ChatRoom`.
  - `enterRoom` builds the host and subscribes. The subscription maps `host.state()` to the existing `entry`, `joining`, `entryError`, `error`, `lost`, `qr`, `shareCode` and `shareName` state keys, so the template is unchanged.
  - When the phase first becomes `'seated'`, call `startStage(self)`. `onRelayChange` keeps its model and stage update.
- [ ] **Step 6: Run the guards.**
  - `make test`. Expected: all pass.
  - `make smoke`. Expected: `PASS` (needs a local port; run outside the sandbox if it's refused).
  - `make relay-test` with `cd .. && make dev` running. Expected: PASS.
- [ ] **Step 7: Commit.** `refactor(webgl): room lifecycle in room-host.mjs, shared by both pages`

### Task 4: The list projection, `webgl/list-view.mjs`

**Files:**
- Create: `webgl/list-view.mjs`, `webgl/test/list-view.test.mjs`

**Interfaces:**
- Consumes: `levelView`, `levelRoom`, `livesOf`, `levelOfRoom`, `openRooms`, `isAnon`, `SEAT_COLORS` from `stage-model.mjs`.
- Produces: `listView(model, { level, self, now })` → `{ items: Item[], breakout: { room, name, private, members } | null, crumbs: [{ name, room }] }`.
  - `Item` = `{ id, seat, name, color, at, text, kind, poll, room, roomName, mine, live, kept }`.
  - `live` = `livesOf(model).get(id).dieAt > now` and still in `model.messages`.
  - `kept` = it's in `model.history`.
  - The items are the live stage messages at `level`, plus history entries whose room belongs to `level` (`levelOfRoom`), deduplicated by id and sorted by `at`.
  - `now` is stage seconds.
  - An anonymous message gets `name: 'Someone'` and no seat colour, as on the stage.

- [ ] **Step 1: Write the failing tests** with `createSession` (as in `session.test.mjs`):
  - `kept while off, fading after`: `record on:true`, Ada says "a" and "b", `record on:false`, Ada says "c". At `now` = 60 the items are `["a","b"]`, with `live:false, kept:true`. At `now` just after "c", the items are `a, b, c` and only `c` is `live`.
  - `disappearing on: a dead bubble leaves the list`: with no record, after `dieAt`, the items are `[]`.
  - `breakout messages carry the room name` and `breakout` is set while one runs.
  - `a maximised room's members see its level; crumbs are Everyone › name`. Someone outside doesn't see its messages at `main`.
  - `private room messages are never kept`.
- [ ] **Step 2: Run them.** `node --test webgl/test/list-view.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `listView`.** It's pure, and memoised by `(model, level)` like `livesOf`.
- [ ] **Step 4: Run them.** `make test`. Expected: all pass.
- [ ] **Step 5: Commit.** `feat(webgl): listView, the stage at one level as a message list`

### Task 5: Which page opens

**Files:**
- Create: `webgl/view-route.mjs`, `webgl/test/view-route.test.mjs`
- Modify: `webgl/boot.mjs` (decide before the renderer loads), `webgl/Main.dc.html` (add a "List view" link next to the share or people controls when in a room)

**Interfaces:**
- Produces: `chooseView({ search, hash, userAgent, hasWebGL })` → `'html' | 'webgl'`.
- Produces: `htmlUrl(href)` → the same URL with the path's `webgl/Main.dc.html` replaced by `html/Main.dc.html`, keeping the query and fragment.

- [ ] **Step 1: Write the failing tests.**
  - `no room never redirects`, even with Safari and no WebGL.
  - `?view=html` → `'html'`. `?view=webgl` → `'webgl'`, even on Safari.
  - A Safari user agent (`Version/18.6 Safari/605.1.15`, with no `Chrome/`, `Chromium/`, `CriOS/`, `FxiOS/` or `Edg/`) → `'html'`.
  - iPhone Chrome (`CriOS/`) → `'html'`, because every iOS browser is WebKit, matched by `iPhone|iPad|iPod`.
  - `hasWebGL: false` → `'html'`.
  - Desktop Chrome → `'webgl'`.
  - `htmlUrl` keeps `?view=html#room=x&private=1`.
- [ ] **Step 2: Run them.** `node --test webgl/test/view-route.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In `boot.mjs`, before the `Promise.all`: if `chooseView(...) === 'html'`, call `location.replace(htmlUrl(location.href))` and return. `hasWebGL` is `!!document.createElement('canvas').getContext('webgl2')`, guarded in a try.
  - The "List view" link goes to `htmlUrl` with `view=html` added.
- [ ] **Step 4: Run it.** `make test`. Expected: all pass.
- [ ] **Step 5: Commit.** `feat(webgl): room links open the HTML view on Safari, iOS or without WebGL; ?view= forces either`

### Task 6: The HTML page

**Files:**
- Create: `html/Main.dc.html`, `html/boot.mjs`, `html/test/smoke.mjs`
- Modify: `Makefile` (`html-smoke` target, beside `smoke`), `.github/workflows/pages.yml` (add `html` to `cp -R`), `site.test.mjs` (add `'html/Main.dc.html'` to the pages it walks), `README.md` and `webgl/README.md` (Contents, and the Safari note now points at the HTML view)

**Interfaces:**
- Consumes: `createRoomHost` (Task 3), `listView` (Task 4), `createSession`, `translate` via `session.dispatch`, `levelPath`/`seatLevel` from `stage-model.mjs`, `htmlUrl`/`chooseView` (Task 5, for the "Table view" link: shown when `hasWebGL` and not iOS).

- [ ] **Step 1: Write the failing smoke** in `html/test/smoke.mjs`, on `webgl/test/browser.mjs`, at 390×760 with `mobile: true`. Two people need a shared room and the memory transport can't span tabs, so it runs on the parent's local relay (`cd .. && make dev`), as `relay-e2e.mjs` does, with a fresh random phrase each run. Its Makefile target, `html-smoke`, carries the same "needs a local relay, a browser and a local port" note as `relay-test`.
  - Ada opens a room link, starts the chat and says "hi". The list shows "hi" on the right.
  - Bo (an isolated tab) joins and sees "hi" with Ada's name. Bo replies. Ada sees it on the left.
  - Ada ticks Bo in People and taps "Start breakout". The banner shows both names. Ada taps Maximise. The breadcrumb reads "Everyone › <room>". Ada taps "Everyone": the crumb is gone and the banner shows "End breakout".
  - Ada waits past the bubble lifetime: "hi" is gone. Ada turns off disappearing messages and says "kept". After its lifetime "kept" is still there.
  - Ada opens ⋯ on a message whose bubble has died: there is no action menu. On a live one, ⋯ → 👍 shows the reaction.
  - Assertions: `document.documentElement.scrollWidth <= 390`, the composer's bottom is in the viewport, every `button` is at least 44px tall, and there are no page errors (`checkErrors`).
- [ ] **Step 2: Run it.** With `cd .. && make dev` running: `make html-smoke`. Expected: FAIL (no page).
- [ ] **Step 3: Implement the page.** Its layout, header, banner, list, composer (**+** for a poll or link, `effect: 'auto'`), People sheet (tick boxes → `breakout`; share and QR; Save; Download; the Disappearing messages toggle → `record`) and arrival cards are as in the spec's Design section.
  - Wording matches the WebGL page.
  - Dark palette and `UI_SANS` from the WebGL page.
  - Wider than 600px: People is a side panel.
  - Auto-scroll sticks to the bottom unless the reader has scrolled up.
  - Re-render on `host.subscribe` and on a 250ms tick while any item is `live`, so bubbles leave on time.
- [ ] **Step 4: Run it.** `make html-smoke`, then `make test`. Expected: PASS, all pass.
- [ ] **Step 5: Commit.** `feat(html): responsive HTML chat view for relay rooms`

### Task 7: The HTML page on a real relay

**Files:**
- Modify: `webgl/test/relay-e2e.mjs` (after the WebGL run, a second pass where the joiners open the link with `?view=html`), `Makefile` `relay-test` (unchanged command)

- [ ] **Step 1: Write the failing pass.** Ada starts on the WebGL page, as now. Bo opens the join link with `?view=html` and lands on `html/Main.dc.html` (assert `location.pathname`). Bo says "from html", and Ada's WebGL page shows the bubble (the existing assertion helper). Ada says "to html", and Bo's list shows it.
- [ ] **Step 2: Run it.** `cd .. && make dev`, then `make relay-test`. Expected: FAIL on the new pass.
- [ ] **Step 3: Fix whatever the real relay shows.** Expected to be nothing, if Tasks 3 and 6 hold.
- [ ] **Step 4: Run it.** `make relay-test`. Expected: PASS. If it hits "shared topics are busy", wait a minute.
- [ ] **Step 5: Commit.** `test: the HTML view talks to the WebGL view over a real relay`
