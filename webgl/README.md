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
- `support.js`, `vendor/react*.js` — the runtime that renders the
  component in a browser; not part of the design.

## Viewing

Serve the folder (e.g. `python3 -m http.server`) and open `Main.dc.html`;
some browsers block the scripts over file://.

## Demo and relay chat

With no query, the page runs the single-browser demo with its fake seats, and you can speak as any of
them. With a join link (`?server=…&db=…&group=…&topic=…`, made by the dashboard at `../index.html`) it
runs on that relay chat: it connects, replays the chat, and asks your name (or reuses the one Start a
chat saved, or the seat this tab already has). You act only as yourself, so switching participant and
"Add someone" are gone; the People tab has the join link instead. Your seat is kept in `sessionStorage`,
so a reload keeps it and a second tab is a second person. `boot.mjs` loads `../transport/relay.mjs`
only for a join link. A link with a part missing, or to a topic that doesn't exist, says why and links
back to the dashboard.

**Safari isn't supported yet.** In Safari 18.6, drawing the first bubble in a relay chat often loses the WebGL
context (the demo usually survives), and after a few losses Safari turns WebGL off for every page until it is quit
and reopened. The stage now waits out a lost context and warms its shaders up on the first frame, which made losses
rarer but didn't end them. Use Chrome or Firefox for now; an HTML chat view is the planned answer.

Known limits of a relay chat:

- **Anyone can act as anyone.** Relay's auth is off, so nothing ties an event's author to its sender.
- **Seats don't empty.** There is no leaving or presence: closing a tab leaves the seat taken, and
  rejoining from a new tab takes a new one.
- **A dropped connection needs a reload.** The page says the connection was lost and offers Reload,
  which replays everything.
- **Reloading mid-join can leave a ghost seat.** The join may still land, taking a seat and the name
  with nobody holding its ID.
- **"Duplicate tab" copies sessionStorage**, so the duplicate acts as the same participant.
- **Listing a group's chats gets slower with size.** It reads each topic's first event.
- **Topics keep their full history.** Each joiner replays all of it.
- **A public link needs a public server.** Testing is local; running on maincloud would mean turning
  its auth off, which isn't done here.

## Tests

`make test` covers the session, entry screens and behaviour with the in-memory transport. `make smoke`
drives the demo in Chromium (`test/smoke.mjs`). `make relay-test` (see the top-level README for the
local server) adds `test/relay-e2e.mjs`: one page starts a chat from the dashboard, others open its join
link, and each sees the others' seats and messages. Both browser tests share `test/browser.mjs`.
