# Terminal Chat CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `chat` command (npm: `@pritzlaff/chat-cli`, Node 22+) that creates or joins the web page's relay chats
from a terminal. It shows a scrolling log with a prompt underneath.

**Architecture:**
- `cli/chat.mjs` is a thin I/O shell, built on these existing parts:
  - `webgl/session.mjs` (`createSession`)
  - `transport/room.mjs` (`connectRoom`)
  - `webgl/entry.mjs` (`entryScreen`)
  - `transport/room-link.mjs` (`parseRoomLink`, `shareLink`, `randomPhrase`, `CODE_WARNING` and the defaults)
- The pure parts live in their own modules with unit tests:
  - `cli/args.mjs`: parsing the command line;
  - `cli/render.mjs`: turning an engine event into a line;
  - `cli/input.mjs`: turning a typed line into an action.

**Tech Stack:** Node 22 (`node:readline`, `node:fs`, global `WebSocket`), plain ES modules, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-14-terminal-chat-design.md`

## Global Constraints

**Commands and options**
- `chat new [room] [--code <c>] [--name <n>]`
- `chat join <link|room> [--code <c>] [--name <n>]`
- `chat say <link|room> <text|-> [--code <c>] [--name <n>]`
- Options on every command: `--server <ws url>`, `--db <name>` and `--page <url>`.
- A link's own `server` and `db` win over the `--server`/`--db` defaults.
- The defaults are `DEFAULT_SERVER`, `DEFAULT_DB`, and the page `https://aaronp.github.io/chat/webgl/Main.dc.html`.

**Identity**
- The key lives in `~/.config/chat/key`. Create it with `generatePrivateKey()` and file mode `0o600`.
- The participant ID is `privateKeySigner(key).address.toLowerCase()`.
- The name lives in `~/.config/chat/name`. Save it only when the user types it at the prompt, never from `--name`
  or from a link.

**The code**
- The code is never written to any file or log.
- `/link --code` prints `CODE_WARNING` (verbatim from `room-link.mjs`) on the line before the link.

**The interactive room**
- Header: `— <title> · <n> here: <names, with "(you)" after yours>`.
- Messages print as `Name: text`.
- Replies to a person print as `Name → Other: text`.
- Join notices print as `* Name joined`, leaves as `* Name left`, and topic changes as `* topic: <title>` or
  `* topic cleared`.
- Any other folded event prints as `* <author> <verb>`.
- Commands: `/who`, `/topic [title]`, `/link [--code] [--name <n>]`, `/help` and `/quit`. Ctrl-D and Ctrl-C also
  quit. Any other line says the text.
- Colours are on only when stdout is a TTY.

**What it sends**
- Only through `session.dispatch`/`apply` with the same actions the page uses (`say`, `addTopic`, `setTopic`, and
  `join`/`startChat` through the session). It never builds events by hand.

**Package**
- The root `package.json` has `"name": "@pritzlaff/chat-cli"`, `"type": "module"`, `"bin": { "chat": "cli/chat.mjs" }`,
  `"engines": { "node": ">=22" }`, and `files` that contain exactly what the CLI imports.
- `make publish` runs `npm publish --access public` under the user's npm login. The user runs it, not a task.

**Tests**
- `make test` stays server-free, and it includes `cli/test/*.test.mjs`.

## Review Focus

1. **A message arrives while the user is half-way through typing.**
   - The log line prints above the prompt, and the user's partial input is redrawn intact.
   - Task 2 does this with `readline`'s `clearLine`/`cursorTo` plus `rl.prompt(true)`. Check it by hand in a PTY,
     using `script -q /dev/null node cli/chat.mjs …`.
2. **`chat say room -` with piped stdin and no TTY.**
   - It needs no prompt and no colours. It posts each line, exits 0 after the last send, and exits non-zero with
     relay's error text when relay says busy or too large.
   - Test in Task 3's e2e.
3. **A link with `private=1` and no `--code`.**
   - The code prompt must not echo the code. With no TTY, it fails with a message instead of hanging.
   - Test the non-TTY case in Task 2 with the session faked.
4. **The name is taken, or the room is full.**
   - It prints the engine's reason and prompts again (TTY), or exits non-zero (no TTY). It never loops.
   - Test in Task 2.
5. **Text with newlines or control characters from other participants.**
   - It is rendered on one line, with control characters shown escaped, so nobody can forge a line or move the
     cursor.
   - Test in Task 1 (`render`).

---

### Task 1: The pure parts and the package

**Files:**
- Create: `cli/args.mjs`, `cli/render.mjs`, `cli/input.mjs`, `cli/test/args.test.mjs`, `cli/test/render.test.mjs`,
  `cli/test/input.test.mjs`, `package.json`
- Modify: `Makefile` (`test` gains `'cli/test/*.test.mjs'`)

**Interfaces (produced):**
```js
parseArgs(argv) // → { cmd: 'new'|'join'|'say'|'help'|'version', target?: string, text?: string, code?: string, name?: string, server?: string, db?: string, page?: string } | { error: string }
resolveTarget(target, { server, db }) // → { phrase, needsCode, code, name, server, db } | { error }  (a link via parseRoomLink, else a bare phrase with the given/default server and db; a link's server/db win)
renderEvent(event, before, after, { self, color }) // → string | null   (null: nothing to print)
header(state, { self }) // → '— Lunch · 3 here: Ana, Ben, Aaron (you)'
oneLine(text) // newlines → ' ⏎ ', other C0/C1 controls → \\xNN
parseInput(line) // → { say: text } | { cmd: 'who'|'help'|'quit' } | { cmd: 'topic', title: string|null } | { cmd: 'link', code: boolean, name: string } | { error }
```

- [ ] **Step 1: Write failing tests.**
  - **`parseArgs`:**
    - each command;
    - `--code` and `--name` with their values;
    - an unknown flag is an error;
    - `say` with no text is an error;
    - `say room -` gives `text: '-'`.
  - **`resolveTarget`:**
    - a full invite link (code, name, server, db) round-trips;
    - a bare phrase takes the defaults;
    - `--server` loses to a link's server;
    - an empty phrase is an error.
  - **`renderEvent`:** build events with the real engine (`createChat` and the commands), as `webgl/test` does. Then
    check:
    - `Ana: hi`
    - a reply as `Ben → Ana: yo`
    - `* Cy joined`
    - `* topic: Lunch` and `* topic cleared`
    - own messages carry `(you)`
    - `oneLine('a\nb\u001b[2J')` gives `'a ⏎ b\\x1b[2J'`
  - **`parseInput`:**
    - `'hi'` gives `{say:'hi'}`;
    - `'/topic'` gives `{cmd:'topic', title:null}`;
    - `'/link --code --name Bo'`;
    - `'/nope'` is an error;
    - a line starting `//` says the text with the first `/` removed.
- [ ] **Step 2:** Run `node --test cli/test/`. Expected: FAIL.
- [ ] **Step 3: Implement.** Write `package.json` per the Global Constraints. The `files` are `cli/*.mjs`,
  `engine/*.mjs`, `transport/*.mjs`, and the `webgl` modules that `session.mjs` and `entry.mjs` import,
  transitively. List them by following the imports. Also include `vendor/relay-client.js`. `cli/chat.mjs` can be a
  stub that prints usage for now.
- [ ] **Step 4: Run `make test`.** Expected: PASS. Also run `npm pack --dry-run` and check that every file the CLI
  imports is listed. Do this by running `node cli/chat.mjs --help` from an unpacked tarball in `$TMPDIR`.
- [ ] **Step 5: Commit.** Message: `feat(cli): chat CLI's pure parts: args, event rendering, input commands; package.json`.

### Task 2: The interactive client

**Files:**
- Modify: `cli/chat.mjs`
- Create: `cli/identity.mjs` (key and name files) and `cli/test/identity.test.mjs`

**Interfaces:**
- **Consumes:** Task 1.
- **Produces:**
  - `loadKey(dir)`, which creates the key on first use with mode 600, and `loadName(dir)` / `saveName(dir, n)`,
    where `dir` defaults to `~/.config/chat`.
  - `run(argv, { stdin, stdout, stderr, env })`, which returns an exit code. It is injectable for tests.

- [ ] **Step 1: Write failing tests.**
  - **Identity:** the key file is created with mode 600 and reused on the next call. `saveName` and then
    `loadName` round-trip. Use a temp dir.
  - **`run` with a fake `connectRoom`:**
    - a non-TTY `join` of a `private=1` link with no `--code` exits 2 and prints `this room needs its code (--code)`;
    - a non-TTY `join` with a taken name exits 1 and prints the engine's reason.

    For the fake, use the in-memory hub's `connect()`, as `webgl/test/session.test.mjs` does.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement `run`.** Follow the page's `enterRoom` / `showEntry` flow, with
  `entryScreen(..., { fromLanding: cmd === 'new' })`:
  - **seated:** go straight in.
  - **`auto-start`:** call `session.startChat(phrase, self, name)`.
  - **`auto-join`:** call `session.join(name, self)`.
  - **prompt:** ask for a name. In a TTY, ask again on refusal. Without a TTY, exit 1.
  - **unstarted / waiting:** print the page's wording and exit 1. Don't wait forever.

  Once seated:
  - Print the header, then each folded event through `renderEvent`. Print it above the prompt, and redraw the
    partial input.
  - Run each input line through `parseInput` and then `session.dispatch`. Print dispatch errors in red.
  - `chat new` prints the share link before entering.
  - `say` posts and exits. With `-`, it posts each stdin line in order, awaiting each send.
  - For the code prompt, use `readline` with muted output: echo `*` and never the characters.
- [ ] **Step 4:** Run `make test`.
- [ ] **Step 5: Manual check in a PTY** against the local relay. Use
  `script -q /dev/null node cli/chat.mjs new --server ws://127.0.0.1:3025 --name Tess`. Type a line, then
  `/who`, `/topic Hi`, `/link` and `/quit`. Record the output in the report.
- [ ] **Step 6: Commit.** Message: `feat(cli): chat new/join/say: a scrolling log with a prompt, on the web page's rooms`.

### Task 3: The end-to-end test, docs and publish

**Files:**
- Modify: `webgl/test/relay-e2e.mjs`, or create `cli/test/cli-e2e.mjs` and run it from `make relay-test`;
  `Makefile` (`relay-test` and `publish`); `README.md` (a new "Terminal" section).

- [ ] **Step 1: Add the e2e step** on the local relay (`ws://127.0.0.1:3025`).
  1. Browser A starts a coded room from the landing page, as the existing e2e does.
  2. `chat join "<A's link with --code>" --name Term` runs as a child process with piped stdio and
     `HOME=<tmp>`, which makes it non-TTY.
  3. A sees the seat `Term` and the message from `chat say … "hello from the terminal"`.
  4. A says `hi terminal`, and the joined child's stdout contains `Ana: hi terminal`.
  5. Then `/quit` is written to the child's stdin, and the child exits 0.
- [ ] **Step 2: Add `make publish`.** It runs `npm publish --access public`, with a one-line comment that it needs
  `npm login`. Add a README "Terminal" section covering install (`npx @pritzlaff/chat-cli …` and `npm i -g`),
  the commands and the in-room commands.
- [ ] **Step 3: Verify.** Run `make test` and `make relay-test`. The relay's rate budget is 60 posts a minute: if
  it says busy, wait a minute and run once more. Report browser timeouts as timeouts.
- [ ] **Step 4: Commit.** Message: `test(cli): the terminal client joins a browser's room on the local relay; README and make publish`.
