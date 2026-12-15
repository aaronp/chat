# HTML chat view (responsive, for phones and Safari)

## Why
The room chat is the WebGL page (`webgl/Main.dc.html`). It doesn't work on iPhones: Safari loses the WebGL context
in relay chats and then turns WebGL off (see `webgl/README.md`), and every iPhone browser uses Safari's engine. The
page also has no viewport meta, so phones render it zoomed out. `webgl/README.md` already names "an HTML chat view"
as the fix. We want that view: plain HTML, responsive, and good on a phone, with the behaviour the chat already has,
nested breakout rooms included.

## Goals
- A new page, `html/Main.dc.html`, that runs a relay room from the same room links. It covers the same people,
  messages and rooms as the WebGL page, through the same engine, session and actions.
- Responsive: one column on phones (under 600px), and the message list with a People panel beside it on wider
  screens.
- Breakouts work as they do today: start one with chosen people, change its members, end it, maximise it into its own
  table, and leave a maximised table. Maximised tables nest, and a breadcrumb shows the path
  ("Everyone › Planning › Venues").
- Arrival works as it does today: the code prompt for `private=1`, invite `code=`/`name=`, the landing-page handover,
  and the `entry.mjs` screens (start, auto-start, unstarted, waiting, full, name prompt, seated).
- Messages fade as bubbles do on the stage, unless **disappearing messages** is off: then what's said is kept in
  the list. Turning it back on applies only to messages said from then on.
- A minimal interface: message list, composer bar (whose **+** adds a poll, link and so on), breakout banner,
  breadcrumb, and a People sheet.
- Safari and iPhone users opening a room link get this page automatically. Anyone can force either page.
- Bubble expiry becomes a two-way choice, timer or next speaker. "Both" is removed (decided with the user).

## Non-goals
- No new chat behaviour. Rules stay in `engine/`, `webgl/session.mjs`, `webgl/actions.mjs` and
  `webgl/stage-model.mjs`. The HTML page dispatches the same actions the WebGL page does.
- No demo mode. Without `#room=…` the page links to the landing page.
- No Pinned, Topics, Themes or Chat-history panels in the HTML view. Their actions stay available on the WebGL page.
- No WebGL-only stage effects as controls: seat dragging (`moveSeat`), holding bubbles (`hold`), throwing things
  (`launch`), emotes, captions, `clear`, themes (`addTheme`/`updateTheme`/`setTheme`), recording (`record`/`recordMsg`),
  or the message-style wheel and looks. The HTML page sends plain text (`effect: 'auto'`, the default look). Messages
  sent with an effect or look by WebGL users show as their text.
- The landing page, link format, CLI and WebGL page stay unchanged, apart from the glue moved out of the WebGL page
  (below), its redirect, the "Disappearing messages" wording and the two-choice expiry.

## Anti-goals
- Breaking or degrading the WebGL page.
- Two copies of the room glue (connect, entry, share) that drift apart.
- An HTML view that shows something the WebGL page hides, such as messages from a maximised room you weren't in.
  Visibility comes from the engine (`visibility.forViewer`) or from the stage model's level view, never from new code.

## Constraints
- Same runtime as the WebGL page: a Design Component (`<x-dc>` template plus a logic class) on `support.js` and the
  vendored React. Same module style (`.mjs`, no build step). It must be served from a static host (GitHub Pages).
- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`. Inputs use 16px text
  (so iOS doesn't zoom), tap targets are 44px, and the bottom has safe-area padding.
- The room code never goes into `localStorage`, a saved chat, a download or a log (as today).

## Approaches
- **A. A new Design Component page on the shared modules (picked).** `html/Main.dc.html` drives `createSession`,
  `translate` actions and the level model. The room glue the WebGL page holds in its class moves to a shared module
  that both pages use. This keeps one source for the rules and the glue, follows the repo's pattern so the existing
  browser test harness can drive it, and needs no WebGL at all. The cost is one careful extraction from a large page.
- B. A plain-JavaScript page with no React. Lighter, but a third UI style in the repo, and the glue gets redone anyway.
  Rejected.
- C. An "HTML mode" inside the WebGL page that swaps the canvas for a list. It reuses the most glue, but it ties the
  Safari fix to the 228KB WebGL page and its renderer set-up, and puts the working page at risk. Rejected.

## Design

### Shared room glue: `webgl/room-host.mjs` (new)
This moves the relay lifecycle out of the WebGL page class (`enterRoom`, `openRoom`, `onRelayChange`, `showEntry`,
`entryStep`, `takeSeat`, `share`, `savedChat`, and the relay part of `relayVals`) into a module with no DOM and no
React. Each page renders from its state and calls its methods:
- inputs: the parsed room link, storage (local and session), identity helpers, the transport factory and the clock
- state: `{ phase: 'code' | 'connecting' | 'entry' | 'seated' | 'lost' | 'error', entry, self, limits, error }`, plus
  `subscribe(fn)`
- methods: `submitCode`, `start(name)`, `join(name)`, `share({ includeCode, name })` (link and QR data URL), `save()`,
  `download()`, `reload()`
- It strips invite parameters from the address bar and reads the handover, as the WebGL page does today.

The WebGL page is refactored to use it, with no behaviour change. Its existing tests (`make test`, `make smoke`,
`make relay-test`) are the guard.

### Page: `html/Main.dc.html` (+ `html/boot.mjs`)
- `boot.mjs` loads the engine, session, actions, stage model, `room-host.mjs`, the room transport and QR, the same way
  `webgl/boot.mjs` does, then mounts `../webgl/support.js`.
- **Header:** the breadcrumb when you're inside a maximised table (`levelPath`). Tapping an earlier crumb does what
  the WebGL crumb does: it `leave`s that room. Next to it are the chat title and current topic, and a People button
  (phones) that opens the People panel as a sheet.
- **Messages** (decided with the user): the list is the stage's messages at your level, so it holds exactly what
  the WebGL stage shows there (`levelView(model, myLevel).messages`). Each one leaves the list when its bubble dies
  (`livesOf`), with a short fade. Kept messages (below) stay after that.
  - Oldest first, auto-scrolled. Your own are on the right. Each one shows the author's name and seat colour, the
    time, and a chip with the room name when it was said in the running breakout. Polls show options and counts, with
    vote and close.
  - Reply, react, rate and pin are in a per-message menu (long-press or ⋯). They follow the existing rules in
    `actions.mjs`: offered only while the message is live on stage, and any refusal is shown as text.
- **Disappearing messages** (decided with the user): this is the existing minuting setting (`webgl.minuted`, the
  `record` action), renamed for people. Disappearing messages **on** = not minuted (the default today). **Off** =
  minuted. The key and the action keep their names, for existing rooms and the CLI.
  - The HTML view has a toggle (header ⋯ or the People sheet), and the WebGL page's labels change from
    "Minuted / Not minuted / Start minuting" to "Disappearing messages off / on" wording.
  - Messages said while it's off are filed in `stage.history` at send time, as today. The HTML list shows those history
    entries for your level after their bubbles die, read-only and in order with the live ones. Turning it back on
    stops filing new messages; already kept ones stay.
  - Private rooms are never filed, as today, so their messages always disappear.
- **Breakout banner** (when a breakout runs at your level): name (editable), Public/Private, members, Maximise, and
  End breakout ("Back to everyone" at the main table), as the WebGL `rt-pop` group does.
- **Composer:** **+**, a text field and Send, pinned to the bottom. **+** opens the composer extras the WebGL
  composer has that aren't stage effects: a poll (options as in `startPoll`) and attaching a link (`attachLink`).
  Messages are sent with `effect: 'auto'` and the default look.
- **People panel:** everyone at your level, with tick boxes. "Start breakout with…" or "Change members" dispatches
  `breakout`, so a list stands in for the canvas marquee. It also holds the TTL notice, share link and QR (✎ include
  code / join as), Save, Download, and the Disappearing messages toggle.
- **Arrival screens:** from `room-host` state, one centred card per screen, matching the WebGL wording.
- **Lost connection:** the same message and Reload.

### Which page opens
- `webgl/boot.mjs` checks before it loads the renderer, and only for room links (the no-room demo stays on the WebGL
  page, which mostly works in Safari). With `?view=html`, or without `?view=webgl` when the browser
  is WebKit Safari or WebGL isn't available, it `location.replace`s to `../html/Main.dc.html`, keeping the query and
  fragment (the code handover in `sessionStorage` survives, since the origin is the same).
- Phone-width Chrome or Firefox keeps the WebGL page unless `?view=html` is given. The HTML page links to the WebGL
  page ("Table view", which adds `?view=webgl`) when WebGL works, and the WebGL page gets a matching "List view" link.
- Links, the landing page and the CLI keep pointing at `webgl/Main.dc.html`. The redirect does the rest.

### Expiry: two choices (decided with the user)
"Both" (fade on the timer or at the next speaker, whichever comes first) looked broken because it usually behaves like
"timer". It's removed as a choice: `actions.mjs` and the WebGL settings offer `timer` and `next-speaker`. The engine's
`messages.expiry` type and the `livesOf` rule keep `both`, so rooms that already recorded it replay the same on every
client.

### Tests
- `room-host.mjs`: unit tests with the in-memory transport, covering each phase, the code prompt, the handover,
  invite stripping and share links. Where they fit, these move from the WebGL tests.
- HTML page: a browser test on `webgl/test/browser.mjs` against the local relay, run as `make html-smoke`. One person starts a room, a second
  joins by link at 390px, they exchange messages, start a breakout, maximise it, check the breadcrumb, and leave.
  Then a relay variant under `make relay-test`.
- Redirect: a test of the decision function (`?view=`, a Safari user agent, no WebGL, no room → no redirect).
- Kept messages: a session test where disappearing is turned off, two messages are said, it's turned back on, and a
  third is said. After all the bubbles die, the HTML list projection holds the first two and not the third.

## Left to the builder
- Visual details: colours and type follow the WebGL page's dark palette and `UI_SANS`, and the ⋯ menu layouts.
- How long-press is detected, and the auto-scroll rules (stick to the bottom unless the reader scrolled up).
- How `room-host.mjs` exposes the share QR (a data URL via the existing `toDataURL`).
