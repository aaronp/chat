# Terminal chat (`chat` CLI) — design

## Intent

Someone at a terminal should be able to create or join the same relay chats that the web page uses, and sit at the
table alongside the browser users. Two reasons:

- it is a quick way in that needs no browser (for example over SSH);
- it shows what can be built on relay rooms. Relay's docs link to it.

## Goals

- **A `chat` command for Node 22+**, published to npm as `@pritzlaff/chat-cli`. You can run
  `npx @pritzlaff/chat-cli join …` or `npm i -g @pritzlaff/chat-cli`.
- **`chat new [room] [--code <c>] [--name <n>]`**
  - It creates a room. With no room name it generates one with `randomPhrase()`.
  - It prints the share link, then enters the room.
  - If the room is already started, it joins it, the same as the landing page's Enter room.
- **`chat join <link | room> [--code <c>] [--name <n>]`**
  - It accepts a full link (with the same parsing as the web page: `room`, `code`, `private`, `name`, `server` and
    `db`) or a bare room phrase.
  - It prompts for a missing code (`private=1`) or a missing name.
  - With everything given, it joins straight away.
- **`chat say <link | room> <text> [--code] [--name]`**
  - It joins if needed, posts one message, and exits. This is the scripting entry point.
  - With `-` as the text, it reads stdin and posts each line.
- **Options on every command:** `--server` and `--db`. The defaults are the web page's defaults
  (`DEFAULT_SERVER` / `DEFAULT_DB`). A link's own `server` and `db` win over the defaults.
- **The interactive room** is a scrolling log with a prompt underneath.
  - On entry it shows a header line, for example `— Lunch · 3 here: Ana, Ben, Aaron (you)`.
  - Messages print as they fold in: `Name: text`. A reply prints as `Ben → Ana: text`. Your own messages are
    marked `(you)`.
  - One-line notices print for joins, leaves and the topic being set or cleared. Other table events (pins, polls,
    reactions) print as a short notice, for example `Ana pinned a message`.
  - Commands:
    - `/who` lists the people.
    - `/topic <title>` sets the topic, and `/topic` alone clears it.
    - `/link` prints the share link.
    - `/link --code` prints the share link with the code, after printing `CODE_WARNING`.
    - `/link --name <n>` prints a share link that joins as that name.
    - `/help` lists the commands.
    - `/quit` (or Ctrl-D, or Ctrl-C) leaves.
  - Any other line is said to the table.
- **Identity**
  - The device key is in `~/.config/chat/key`, created on first use with mode 600. The participant ID is its
    lowercase address, as on the web page.
  - Your name is in `~/.config/chat/name`, saved when you type one at the prompt.
  - A name taken from a link or from `--name` is never saved, as on the web page.
- **The share links it prints** point at the web page, `https://aaronp.github.io/chat/webgl/Main.dc.html`, so a
  browser user can open them. `--page <url>` overrides the page.

## Non-goals

- No full-screen terminal UI. No seats, drag and drop, sounds or themes. The terminal shows the results of table
  actions but does not perform them, apart from saying things and setting the topic.
- No saved chats or downloads in the terminal.
- The relay CLI (`relay`) stays generic and does not learn the chat's event format.

## Anti-goals

- The code is never written to disk or to logs. It may appear only in a `/link --code` line, and only after the
  warning.
- The terminal client must not write events the web page can't fold. It sends only through the existing engine
  commands, the same ones the page uses.

## Approaches

1. **A scrolling log with a prompt, on the existing engine and transport (picked).** It reuses `createSession`,
   `connectRoom`, `entryScreen`, the link functions and `randomPhrase`, so it joins exactly the same rooms. It works
   over SSH and when piped.
2. **A full-screen layout like irssi.** It needs a terminal UI library, and much more code. It also behaves worse
   when piped. Rejected by the user.
3. **Adding chat commands to the relay CLI.** That would tie a generic transport tool to one app's event format.
   Rejected.

## Decided

- The code lives in `cli/`, with `cli/chat.mjs` as the entry point.
  - The pure parts get unit tests: argument parsing, the line renderer (event to text) and the command parser.
  - The I/O wiring stays thin: `readline`, the files under `~/.config`, and the transport.
- There is a root `package.json` with `"type": "module"`, `"bin": { "chat": "cli/chat.mjs" }`, and `files` listing
  `cli`, `engine`, `transport`, the `webgl` modules the CLI imports, and `vendor/relay-client.js`.
- Publishing uses `npm publish` under the user's npm login, as relay does, through a `make publish` target. The
  user runs it.
- `make relay-test` gains a step on the local relay. In it, the terminal client joins a room that a browser
  started, and a message goes each way.

## Left to the builder

- Colours, if any. Keep them off when stdout is not a TTY.
- How the incoming log and the prompt share the terminal, for example by redrawing the prompt line under new
  output.
- The exact notice wording for table events other than messages, joins, leaves and topics.
