# Landing Page and Invite Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tidy landing page (an XL room box, generate, a code toggle, a cog) and share links that can carry the code
and the joiner's name. Both are opt-in per link, and the code shows a warning.

**Architecture:**
- The link format and share options live in `transport/room-link.mjs`, as pure functions.
- The landing page (`index.html` and `dashboard.mjs`, plain DOM) and the chat page (`webgl/Main.dc.html`, People tab)
  both build links with these functions.
- The chat page reads `code` and `name` from the fragment, joins without prompting when it has everything, and strips
  both from the address bar.

**Tech Stack:** plain ES modules with no build step, `node --test`, the vendored `qrcode`, and inline SVG icons.

**Spec:** `docs/superpowers/specs/2026-12-14-landing-and-invite-links-design.md`. It amends
`docs/superpowers/specs/2026-12-13-relay-rooms-design.md`.

## Global Constraints

**Link format**
- `webgl/Main.dc.html#room=<phrase>[&code=<code> | &private=1][&name=<name>][&server=…&db=…]`.
- `private=1` means a code is needed. `code=<value>` carries the code.
- A link never has both `code` and `private`. `code=1` no longer has a special meaning.

**Share options**
- `includeCode` and `name` are both off or empty by default.
- The code-inclusion warning text, verbatim: "Anyone with this link can read and post in this room. Only send it to
  people you trust, and not anywhere public."

**The code**
- It never goes into storage (local, session beyond the one-shot handover, IndexedDB), saved chats, downloads or logs.
- It appears only in an opted-in link and that link's QR code.

**The name**
- A name from a link is used for that room only and is never written to `localStorage['chat.name']`.

**The address bar**
- After reading `code` and/or `name` from the fragment, the chat page calls `history.replaceState` with the fragment
  minus those two keys.

**Landing**
- Navigation still hands the code over through `sessionStorage['chat.handover']`, never through the URL it navigates
  to.
- Only a landing-page arrival may start an empty room.

**Look**
- Icons are inline SVG with `aria-label`s: Generate, "Add a code" / "Remove the code", Edit link options, Settings,
  Copy link.

**Tests**
- `make test` needs no server.
- `make smoke` and `make relay-test` need a browser. The machine is heavily loaded and browser start-up times out
  often. Re-run once, and report a timeout as a timeout, not as a pass.

## Review Focus

1. **A code or name containing `&`, `#`, `+`, `=`, spaces or emoji.** It must round-trip through `shareLink` and then
   `parseRoomLink`. Test in Task 1.
2. **The `private` and `code` combinations.**
   - Both present: `code` wins, so the person joins with no prompt.
   - `code=` empty: treated as absent, so a coded room prompts.

   Test in Task 1.
3. **Reloading after an instant join.** The stripped URL has no `code` and no `name`. A coded room prompts for the code
   again. The person is reseated by key without a name prompt. Test in Task 2's e2e.
4. **A link name that is already taken.** The name prompt appears with the engine's reason, prefilled from
   `chat.name`, not the link name. Test in Task 2.
5. **Turning "Include the code" on, then removing the code on the landing page.** The option disappears and the link
   drops the code. Test in Task 1 (pure) and Task 3 (by inspection).

---

### Task 1: Link format and share options (pure)

**Files:**
- Modify: `transport/room-link.mjs`
- Test: `transport/test/room-link.test.mjs`

**Interfaces (produced):**
```js
parseRoomLink(hash) // → { kind:'none' } | { kind:'invalid', reason } |
                    //   { kind:'room', link:{ phrase, needsCode, code, name, server, db } }
                    //   needsCode = private=1 OR a non-empty code; code/name are '' when absent
buildRoomLink(pageUrl, { phrase, needsCode, code, name, server, db }) // code (non-empty) → code=<code>, else needsCode → private=1; name (non-empty) → name=
shareLink(pageUrl, link, { includeCode = false, name = '' } = {}) // what Share/QR show: code only if includeCode && link.code
stripInvite(hash) // → the fragment (no '#') without code and name: for history.replaceState
export const CODE_WARNING = 'Anyone with this link can read and post in this room. Only send it to people you trust, and not anywhere public.';
prepareLanding(pageUrl, { phrase, code, name, server, db }) // unchanged signature; the returned link uses private=1 (never the code); handover unchanged
```

- [ ] **Step 1: Update the existing tests and add new ones.**
  - Existing tests that assert `code=1` now assert `private=1`.
  - **Round trip.** `{ phrase:'a', code:'k &#+= 🔑', name:'Bo Ng' }` gives back the same `code` and `name`, with
    `needsCode` true.
  - **Defaults.** `shareLink(base, link)` contains no `code=` and no `name=`. It does contain `private=1` when
    `link.needsCode`.
  - **Including the code.** `shareLink(base, {..., code:'k'}, { includeCode:true })` contains `code=k` and no
    `private`.
  - **No code to include.** `includeCode:true` with an empty code gives no `code=`.
  - **Name.** `shareLink(base, link, { name:'Bo' })` gives `name=Bo`.
  - **Both keys present.** `parseRoomLink('#room=a&private=1&code=k')` gives `code` `'k'` and `needsCode` true.
    `'#room=a&code='` gives `code` `''` and `needsCode` false.
  - **`stripInvite`.** `stripInvite('#room=a&code=k&name=Bo&db=x')` returns `'room=a&db=x'`.
  - **`prepareLanding`.** Its link never contains the code.
- [ ] **Step 2: Run `node --test transport/test/room-link.test.mjs`.** Expected: FAIL.
- [ ] **Step 3: Implement it.** Update the header comment to describe the new format.
- [ ] **Step 4: Run `make test`.** Expected: PASS. Fix any other test that relied on `code=1`.
- [ ] **Step 5: Commit.** Message: `feat: invite links can carry the code and a name (opt-in), private=1 replaces code=1`

### Task 2: The chat page uses invite links, and Share gets options

**Files:**
- Modify: `webgl/Main.dc.html` (`enterRoom`, `openRoom` entry, the People tab share card, the vals), `webgl/boot.mjs`
  (publish `shareLink`, `stripInvite`, `CODE_WARNING` on `ChatRoom`), `webgl/test/relay-e2e.mjs`, `README.md` (Rooms
  section).

**Interfaces:**
- **Consumes:** Task 1.
- **Produces:**
  - **Entry.** The code used is the handover code, otherwise the link's code. The name is the link's name: when present,
    `entryScreen` gets it as `savedName`, so it joins without a prompt. A refused join falls back to the name prompt,
    prefilled from `chat.name`.
  - **Address bar.** After reading the link, if it had `code` or `name`, call
    `history.replaceState(null, '', location.pathname + location.search + '#' + stripInvite(location.hash))`.
  - **Share card.**
    - A ✎ button reveals two controls: an "Include the code" checkbox, shown only when this session opened the room
      with a code, and a "Join as" text field.
    - When the checkbox is on, `CODE_WARNING` is shown in a `role=note` element.
    - The link and the QR code are rebuilt from `shareLink` whenever an option changes.
    - The code for the option is kept in memory on `this.relay` only.

- [ ] **Step 1: Extend `webgl/test/relay-e2e.mjs`.**
  - Update the existing share-link assertion to expect `private=1`.
  - Add: page A turns on "Include the code", sets "Join as" to `Cy`, and checks that the warning shows.
  - Add: a fresh isolated page C opens that link and is seated as `Cy` without any prompt. Its address bar has no
    `code=` and no `name=`.
  - Add: C reloads, is asked for the code, types it, and is seated again without a name prompt.
- [ ] **Step 2: Implement it.**
- [ ] **Step 3: Verify.**
  - `make test`.
  - `make smoke`.
  - `make relay-test` against the parent `make dev` (`ws://127.0.0.1:3025`), outside the sandbox.

  The relay's rate budget is 60 posts a minute across the whole deployment. If it reports "busy", wait a minute and run
  once more.
- [ ] **Step 4: Commit.** Message: `feat(webgl): invite links join instantly; Share can include the code (with a warning) and a name`

### Task 3: Landing page redesign

**Files:**
- Modify: `index.html`, `dashboard.mjs`

**Interfaces:**
- **Consumes:** Task 1 (`randomPhrase`, `prepareLanding`, `shareLink`, `parseRoomLink`, `CODE_WARNING`,
  `DEFAULT_*`), `store/saved.mjs`, `webgl/identity.mjs` (`loadName`, `saveName`), and `vendor/qrcode.js`
  (`toDataURL`).
- **Produces the page in the spec.** Remove the demo links and the WebGL/Traditional choice.

  **Step 1, room.**
  - An XL Room input (`#room-phrase`, about 40px type, full width up to about 720px), prefilled with `randomPhrase()`.
  - Icon buttons for Generate (↻) and the code toggle (🔓/🔒).
  - The code toggle shows or hides `#room-code`. Hiding it clears the code.
  - The existing hint under the code: "Anyone with the link can read this room. Add a code to keep it private (share
    it separately)."
  - A **Create** button.

  **Step 2, name.** Pressing Create shows a name step: `#room-name`, prefilled from `chat.name`, and a Continue button.
  It validates through `prepareLanding`, and errors go in `#room-error`.

  **Step 3, share.** After the name step, show:
  - the link from `shareLink(chatPage, parsed link from prepareLanding, opts)`;
  - Copy, using `navigator.clipboard.writeText` and then showing "Copied";
  - the QR code;
  - ✎ options: "Include the code" (only when there is a code; shows `CODE_WARNING`) and "Join as".
  - **Enter room**, which saves the name, writes the handover and navigates to `prepareLanding`'s link (never the
    share link).

  Back returns to step 1.

  **⚙ (top right).** Toggles a panel with Advanced (server and db inputs, as today) and Saved chats (the existing
  list, Download and Delete).

- [ ] **Step 1: Implement it.** Keep `dashboard.mjs` to plain DOM, with no framework. Keep the IndexedDB failure
  handling as it is now.
- [ ] **Step 2: Verify.**
  - `make test`.
  - A scripted check, if the browser starts: use `webgl/test/browser.mjs` from a scratch script (not committed). Open
    `index.html`, then Create, then a name, then Continue. Check that the share link has no `code=`, that turning on
    "Include the code" adds it and shows the warning, and that Enter room lands on the chat page.

  If the browser won't start, say so.
- [ ] **Step 3: Commit.** Message: `feat: landing page — XL room, generate, code toggle, name step, share card with options, settings cog`
