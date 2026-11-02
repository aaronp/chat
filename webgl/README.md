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

With no query, the page runs the single-browser demo with its fake seats. With a join link
(`?server=…&db=…&group=…&topic=…`, made by the dashboard at `../index.html`) it runs on that relay
chat: it connects, asks your name (or reuses the one Start a chat saved, or the seat this tab
already has), and you act only as yourself. `boot.mjs` loads `../transport/relay.mjs` only then.
