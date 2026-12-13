# Landing page tidy-up and invite links

A short design that amends `2026-12-13-relay-rooms-design.md` ("Links" and "Landing page").

## Why

The landing page is a developer form. The goal is one big obvious thing to do: name a room and go in. Sharing should be
a link that does the whole job. When the sender chooses, the link carries the code and the joiner's name, so opening it
puts the person straight into the room.

## Goals

**Landing page**
- No WebGL/Traditional choice. The page opens the WebGL chat, and the demo links go.
- One extra-large Room input, with two icon buttons next to it:
  - **↻** generates a new phrase.
  - **🔓/🔒** shows or hides the optional Code field. Open (🔓) is the default.
- **Create** asks for your name, prefilled from `chat.name`. Then it shows the share card:
  - the link, with a Copy button;
  - its QR code;
  - a **✎** button for the link's options;
  - **Enter room**.
- If the room already exists, Create joins it. Only a landing-page arrival may start an empty room, as now.
- A **⚙** in the top right opens a panel with:
  - **Advanced**: server and database;
  - **Saved chats**: list, Download, Delete.

**Link options (✎)**

Both options are off by default.
- **Include the code** (only shown when there is a code). Turning it on shows this warning: "Anyone with this link can
  read and post in this room. Only send it to people you trust, and not anywhere public."
- **Join as ___**: the invitee's name.

The link and the QR code update as the options change. The share card in the chat (People tab) gets the same ✎
options.

**Opening a link**
- **Room, code and name all present (or the room has no code):** join at once, as that name, with no prompts.
- **Code missing for a coded room:** prompt for it, as now.
- **Name missing:** prompt for it, as now, prefilled from `chat.name`.
- A name from a link is used for that room only. It is not saved to `chat.name`, because it is the invitee's name as
  the sender typed it.

## Link format

```
webgl/Main.dc.html#room=<phrase>[&code=<code> | &private=1][&name=<name>][&server=…&db=…]
```

- `private=1` means "this room needs a code" (today's `code=1`). `code=<value>` carries the code itself.
- A link never has both. Moving away from `code=1` removes the ambiguity of a code that is literally `1`. This is
  unreleased, so old links don't matter.

## Constraints and changes to the rooms design

- **The code stays out of everything except an opted-in link and its QR code.** It never goes into storage, saved
  chats, downloads or logs.
- **The chat page strips the link afterwards.** After reading `code` and `name` from the fragment, the chat page
  removes them from the address bar (`history.replaceState`). That keeps them out of the history entry and bookmarks,
  and stops a reload from re-joining as a name.
- **Name conflicts.** A shared link with a name is a personal invite. A second person opening it gets the usual
  "name taken" prompt to pick another.
- **The handover is unchanged.** The landing page still hands the code to the chat page through the one-shot
  `sessionStorage` handover, never through the link it navigates to. The link only carries the code when shared with
  "Include the code" on.

## Approaches

- **A (picked): options per link, both off by default, with a warning on the code.** It meets the request and keeps
  the safe default.
- **B: always include both.** Rejected. A link pasted into a group would leak the code, and every opener would collide
  on the name.
- **C: separate "invite" links stored server-side.** Rejected. Relay has nothing to store them in, and it is far more
  work.

## Left to the builder

- The look of the share card: modal or inline step.
- The icons. Use inline SVG and no icon library.
- Where Copy reports "Copied".
