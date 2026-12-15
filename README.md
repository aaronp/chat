# Circle chat — live prototype — design reference

This is a design mockup created in a visual design tool, exported as a
standalone page. Treat it as a REFERENCE MOCKUP, not production code:
the markup and inline styles carry the design's precise values — colors,
font sizes, spacing, radii, shadows, layout — which an implementation
should replicate faithfully in its own components and styling system
rather than copy wholesale.

## Contents

- `index.html` — the landing page: type a room, optionally add a code and your name, get a share link and QR code,
  and enter the chat; saved chats and server settings sit behind the cog.
- `webgl/` — the WebGL UI, with its own README. It runs on `engine/`.
- `html/` — the HTML chat view for room links: a message list, composer, breakout banner and People panel, one column
  on phones. Safari and iPhone users, and any window narrower than 600px, land here from the WebGL page; `?view=html`
  or `?view=webgl` forces either. It
  uses the WebGL page's session, actions, list view (`webgl/list-view.mjs`) and room glue (`webgl/room-host.mjs`).
  `make html-smoke` drives it at phone size against the local relay (see "Running on relay").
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

The chat runs in relay rooms (`transport/room.mjs`). The relay client is bundled in `vendor/relay-client.js` and the QR
code library in `vendor/qrcode.js`. Locally, with the parent relay repo at `..`:

    cd .. && make dev      # the local relay: ws://127.0.0.1:3025, db aaronp-relay
    make relay-bundle      # rebuilds vendor/relay-client.js from the parent checkout
    make qr-bundle         # rebuilds vendor/qrcode.js
    make relay-test        # the transport contract, then two browsers meeting in a room

Rooms need no setup. The bundles are checked in, so rebuild them only after a client change. `relay-test` needs a
browser and a local port, like `make smoke`. The relay allows 60 posts a minute across the whole deployment: if a run
hits "shared topics are busy", wait a minute before running it again.

## Rooms

- **Links.** A room is `webgl/Main.dc.html#room=<phrase>[&code=<code> | &private=1][&name=<name>][&server=…&db=…]`.
  The phrase lives in the fragment, so a static host never sees it. The landing page makes a phrase for you or takes
  one you type.
- **Codes.** A room can have a code. A different code is a different room. By default a link doesn't carry the code:
  `private=1` only says that one is needed, and the chat page asks for it. The landing page hands the code to the chat
  page through `sessionStorage`, and the chat page removes it as it reads it. After a reload, the page asks again.
- **Invites.** The share card's ✎ options can put the code (with a warning: anyone with the link can read and post)
  and a "Join as" name into the link and its QR code. Both are off by default. Opening such a link joins at once, as
  that name; the name is for that room only and isn't saved. The chat page then removes `code` and `name` from the
  address bar. Otherwise the code never goes into `localStorage`, a saved chat, a download or a log.
- **TTL.** The relay deletes messages after its retention time. The chat shows that time ("Messages vanish 1 hour
  after they're sent"). A room whose start has expired shows "waiting".
- **Saving.** Save, in the People tab, keeps a copy of the chat's events on this device (IndexedDB), and the landing
  page lists it. Download saves the same record as a JSON file.
- **Identity.** Your key is made once per browser and kept in `localStorage`, so two tabs of one browser are one
  person. To try two people on one machine, use two browser profiles or a private window.

## Terminal

The same rooms from a terminal (Node 22+): `npx @pritzlaff/chat-cli join <link>`, or `npm i -g @pritzlaff/chat-cli` and
then `chat join <link>`.

    chat new [room] [--code <c>] [--name <n>]     start a chat (a new phrase if none given) and stay in it
    chat join <link|room> [--code <c>] [--name <n>]   join and talk; piped input is read a line at a time
    chat say <link|room> <text|-> [--code <c>] [--name <n>]   say one message and leave (`-` reads stdin)
    options on every command: --server <ws url>  --db <name>  --page <url>

In the room: `/who`, `/topic <title>` (alone clears it), `/link` (`--code` includes the code, `--name <n>` joins as n),
`/help`, `/quit` (or Ctrl-D, Ctrl-C). Anything else is said to the table; start a line with `//` to say a leading `/`.

The key and your name are kept in `~/.config/chat/` (`key`, `name`; mode 600). The code is never saved: give `--code`
or type it at the hidden prompt each time. `/link --code` puts the code in the link and warns, as the page does.
Without a TTY nothing is prompted, so pass `--code` and `--name` (or a full link).
A code given as `--code` or in a `code=` link lands in your shell history and in `ps`; where you can, use a `private=1` link
and type the code at the hidden prompt.

## Publishing

`.github/workflows/pages.yml` publishes the folder to GitHub Pages on push
to `main`/`master`, with the dashboard as the index. One-time setup:
Settings → Pages → Source: "GitHub Actions".
