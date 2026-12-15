# Playground — speak as anyone — design reference

This is a design mockup created in a visual design tool, exported as a
standalone page. Treat it as a REFERENCE MOCKUP, not production code:
the markup and inline styles carry the design's precise values — colors,
font sizes, spacing, radii, shadows, layout — which an implementation
should replicate faithfully in its own components and styling system
rather than copy wholesale.

## Contents

- `Main.dc.html` — the artboard (a Design Component: an `<x-dc>`
  template + a small logic class). The values to replicate live in its
  inline `style="…"` attributes and the `<helmet><style>` block.
- `chatgl.mjs` — the renderer; `boot.mjs` loads it with `session.mjs`, `stage-model.mjs`,
  `actions.mjs`, `themes.mjs` and `../engine/`
- `room-host.mjs` (a room chat's lifecycle), `list-view.mjs` (the stage at one level as a message list) and
  `view-route.mjs` (which page a room link opens) — shared with the HTML view in `../html/`
- `support.js`, `vendor/react*.js` — the runtime that renders the
  component in a browser; not part of the design.

## Viewing

Serve the folder (e.g. `python3 -m http.server`) and open `Main.dc.html`;
some browsers block the scripts over file://.

## Demo and room chat

With no room in the fragment, the page runs the single-browser demo with its fake seats, and you can speak as any of
them. With a room link (`#room=…`, made by the landing page at `../index.html`), it runs in that relay room. If the
link says `private=1` and the landing page didn't hand the code over, it asks for the code first. An invite link's
`code=` and `name=` join at once (the name for this room only), and the page then strips them from the address bar. Then it connects,
replays the room and decides what to show (`entry.mjs`): Start (only when you came from the landing page and the room
is empty), "Nobody has started this chat yet", "waiting", full, or a name prompt. You're back in your seat with no
prompt when the room has a participant with your key's address. You act only as yourself, so switching participant
and "Add someone" are gone. The People tab has the TTL notice, the share link and its QR code (✎: include the code, join as), Save and Download.
`boot.mjs` loads `../transport/room.mjs` only for a room link. A broken link, or a room that can't be opened, says why
and links back to the landing page.

**Safari gets the HTML view.** In Safari 18.6, drawing the first bubble in a relay chat often loses the WebGL
context (the demo usually survives), and after a few losses Safari turns WebGL off for every page until it is quit
and reopened. So a room link opened in Safari, on any iPhone or iPad browser, without WebGL, or in a window narrower
than 600px (resizing a room page down counts too, one way: widening again stays on the list) goes to
`../html/Main.dc.html`, the same chat as a message list (`view-route.mjs`; `?view=webgl` keeps this page, `?view=html`
forces the list). The HTML view links back here ("Table view") where WebGL works, and this page links there ("List view").

Known limits of a room chat:

- **Seats don't empty.** Exit chat records that you left (`participant.left`; both pages and the CLI show "left"), but
  the seat, colour and name stay, and opening the room again, or saying or doing anything (from any tab or device),
  shows "rejoined" first. Closing a tab records nothing. The same
  browser gets the same seat back, because the seat belongs to its key. Joins, exits and the disappearing-messages
  switch show as notes in the list and in Chat history; they never fade.
- **A dropped connection needs a reload.** The page says the connection was lost and offers Reload,
  which replays everything.
- **Messages expire.** After the relay's retention time a room's start may be gone, and a newcomer sees "waiting".
  Save keeps a copy on the device.
- **Budgets are shared.** The rate and storage limits cover every room on the deployment.

## Tests

`make test` covers the session, entry screens and behaviour with the in-memory transport. `make smoke`
drives the demo in Chromium (`test/smoke.mjs`). `make relay-test` (see the top-level README for the
local server) adds `test/relay-e2e.mjs`: one page starts a chat from the dashboard, others open its join
link, and each sees the others' seats and messages. Both browser tests share `test/browser.mjs`, as does the HTML
view's `make html-smoke` (`../html/test/smoke.mjs`).
