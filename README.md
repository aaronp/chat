# Circle chat — live prototype — design reference

This is a design mockup created in a visual design tool, exported as a
standalone page. Treat it as a REFERENCE MOCKUP, not production code:
the markup and inline styles carry the design's precise values — colors,
font sizes, spacing, radii, shadows, layout — which an implementation
should replicate faithfully in its own components and styling system
rather than copy wholesale.

## Contents

- `index.html` — the dashboard: starts and joins relay chats, and links to the WebGL and traditional demos.
- `webgl/` — the WebGL UI, with its own README. It runs on `engine/`.
- `engine/` — the chat engine: events in, state out, no browser code. See its README.
- `Main.dc.html` — the traditional UI's artboard (a Design Component: an `<x-dc>`
  template + a small logic class). The values to replicate live in its
  inline `style="…"` attributes and the `<helmet><style>` block.
- `support.js`, `vendor/react*.js` — the runtime that renders the
  component in a browser; not part of the design.

## Viewing

`make dev` serves the folder and prints the URL (some browsers block the
scripts over file://). `make test` checks the address-bar helpers, the
engine and the chat's behaviour; `make smoke` drives the WebGL page in Chromium.

The address bar carries the UI state, so links can open a given view:
`?menu=display|room|topic|message`, `?history=closed`,
`?theme=campfire|daylight|ink|paper|night|blueprint|warm`. Opening a menu
is a history entry (Back closes it); the theme and drawer replace the
current entry.

## Running on relay

The chat can run on a relay server (`transport/relay.mjs`; the client is bundled in `vendor/relay-client.js`, rebuilt by
`make relay-bundle`). Locally, with `relay/` checked out:

    spacetime start --listen-addr 127.0.0.1:3010 --data-dir "$(mktemp -d)"   # a fresh local SpacetimeDB
    make relay-setup       # publishes the module to the local server only, auth off
    make relay-test        # the transport contract, then two browsers meeting over it

Start the server on a fresh `--data-dir` each time: the local server slows down a lot as groups and topics pile up, and
a run against a crowded one can hang. `relay-test` needs a browser and a local port, like `make smoke`.

## Publishing

`.github/workflows/pages.yml` publishes the folder to GitHub Pages on push
to `main`/`master`, with the dashboard as the index. One-time setup:
Settings → Pages → Source: "GitHub Actions".
