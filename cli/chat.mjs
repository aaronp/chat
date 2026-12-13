#!/usr/bin/env node
// Entry point for the `chat` command: the web page's room entry, then a scrolling log with a prompt underneath.
import { readFileSync, realpathSync } from 'node:fs';
import { clearLine, createInterface, cursorTo, moveCursor } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { apply, initialState, newId, topics } from '../engine/index.mjs';
import { connectRoom, privateKeySigner } from '../transport/room.mjs';
import { setLogLevel } from '../vendor/relay-client.js';
import { CODE_WARNING, DEFAULT_DB, DEFAULT_SERVER, randomPhrase, shareLink } from '../transport/room-link.mjs';
import { entryScreen } from '../webgl/entry.mjs';
import { createSession } from '../webgl/session.mjs';
import { MAX_SEATS } from '../webgl/stage-model.mjs';
import { parseArgs, resolveTarget } from './args.mjs';
import { CONFIG_DIR, loadKey, loadName, saveName } from './identity.mjs';
import { parseInput } from './input.mjs';
import { header, oneLine, renderEvent } from './render.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const PAGE = 'https://aaronp.github.io/chat/webgl/Main.dc.html';
const USAGE = `usage:
  chat new [room] [--code <c>] [--name <n>]
  chat join <link|room> [--code <c>] [--name <n>]
  chat say <link|room> <text|-> [--code <c>] [--name <n>]
options on every command: --server <ws url>  --db <name>  --page <url>`;
const HELP = `/who            who is here
/topic <title>  set the topic (/topic alone clears it)
/link           the share link (--code to include the code, --name <n> to join as n)
/help           this list
/quit           leave (or Ctrl-D, Ctrl-C)
anything else is said to the table; start a line with // to say a leading /`;
// The page's wording for the entry screens the terminal can't get past.
const STUCK = {
  unstarted: () => 'Nobody has started this chat yet. If you were given a code, check it: a different code is a different room.',
  waiting: () => 'Waiting for this chat to start.',
  full: (s) => `${oneLine(s.title)} is full`,
};
const NEEDS_NAME = 'this chat needs your name (--name)';

// The code prompt: readline does the line editing, but its output goes nowhere, so the code is never echoed.
function askHidden(stdin, stdout, question) {
  // Raw mode (no terminal echo) is on before the question shows, so nothing typed early is echoed either.
  const rl = createInterface({ input: stdin, output: new Writable({ write: (_c, _e, cb) => cb() }), terminal: true, historySize: 0 });
  stdout.write(question);
  return new Promise((resolve) => {
    let answer = null;
    rl.on('SIGINT', () => rl.close());
    rl.question('', (a) => { answer = a; rl.close(); });
    rl.on('close', () => { stdout.write('\n'); resolve(answer); });
  });
}

export async function run(argv, { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, connect = connectRoom, configDir = CONFIG_DIR } = {}) {
  const a = parseArgs(argv);
  if (a.error) { stderr.write(`chat: ${a.error}\n${USAGE}\n`); return 2; }
  if (a.cmd === 'help') { stdout.write(USAGE + '\n'); return 0; }
  if (a.cmd === 'version') { stdout.write(VERSION + '\n'); return 0; }

  const tty = !!stdin.isTTY && !!stdout.isTTY;
  const color = !!stdout.isTTY && !env.NO_COLOR;
  const red = (s) => (stderr.isTTY && !env.NO_COLOR ? `\u001b[31m${s}\u001b[0m` : s); // errors go to stderr
  let rl = null, lines = null, prompting = false;
  // Lines as an iterator. For `say -` on a TTY it is made before entry, so lines typed during the join are kept
  // (rl.question's answers go to its callback, not here); otherwise anything typed before the room's prompt is dropped.
  const input = () => { rl ??= createInterface({ input: stdin }); lines ??= rl[Symbol.asyncIterator](); return { [Symbol.asyncIterator]: () => lines }; };
  // Prints above the prompt and redraws what was being typed.
  const log = (line, to = stdout) => {
    if (prompting) { clearLine(stdout, 0); cursorTo(stdout, 0); }
    to.write(line + '\n');
    if (prompting) rl.prompt(true);
  };
  const logError = (msg) => log(red(`chat: ${oneLine(msg)}`), stderr); // reasons can quote names and titles
  const fail = (msg, code = 1) => { logError(msg); return code; };

  const link = a.target === undefined
    ? { phrase: randomPhrase(), needsCode: false, code: '', name: '', server: a.server ?? DEFAULT_SERVER, db: a.db ?? DEFAULT_DB }
    : resolveTarget(a.target, a);
  if (link.error) return fail(link.error, 2);
  // As the page's need(): a whitespace-only code is no code.
  let code = (a.code ?? link.code).trim();
  const room = { phrase: link.phrase, needsCode: link.needsCode || !!code, server: link.server, db: link.db };
  // A link's name is for this room only, cut to the engine's 16 characters as the page does. Neither it nor --name is saved.
  const given = (a.name ?? link.name.slice(0, 16).replace(/[\uD800-\uDBFF]$/, '')).trim();
  const identity = privateKeySigner(loadKey(configDir));
  const self = identity.address.toLowerCase();
  const page = a.page ?? PAGE;

  if (room.needsCode && !code) {
    if (!tty) return fail('this room needs its code (--code)', 2);
    const typed = await askHidden(stdin, stdout, 'This room needs its code. Code: ');
    if (typed === null) return 0;
    code = typed.trim();
    if (!code) return fail('this room needs its code (--code)', 2);
  }
  if (a.cmd === 'new') stdout.write(`Share: ${shareLink(page, { ...room, code })}\n`);

  // Ctrl-C before a TTY's readline takes it over (connecting, replaying), or anywhere without a TTY: leave quietly.
  let transport;
  const interrupted = () => { transport?.close(); process.exit(0); };
  process.once('SIGINT', interrupted);
  try { transport = await connect({ ...room, code: code || undefined, identity }); } catch (e) { process.off('SIGINT', interrupted); return fail(`could not open this chat: ${e.message}`); }
  // Every send, so `say` can await its own and quitting can wait for what is still going out.
  const inflight = new Set();
  const settle = () => Promise.allSettled([...inflight]);
  const session = createSession({
    seed: 7, epochMs: Date.now(), chatId: newId(),
    transport: { ...transport, send(p) { const s = transport.send(p); inflight.add(s); s.then(() => inflight.delete(s), () => inflight.delete(s)); return s; } },
  });
  const t0 = performance.now();
  const at = () => (performance.now() - t0) / 1000;
  const errors = []; let showErrors = false;
  let lostReason = null, onLost;
  const lost = new Promise((resolve) => { onLost = resolve; }).then((r) => { lostReason = `connection lost: ${r}`; return { error: lostReason }; });
  session.listen({ error: (reason) => { errors.push(reason); if (showErrors) logError(reason); }, lost: (r) => onLost(r) });
  const done = async (code) => { process.off('SIGINT', interrupted); await settle(); session.chat.close(); rl?.close(); return code; };

  if ((await Promise.race([session.ready.then(() => ({})), lost])).error) return done(fail(lostReason));

  // The page's entry flow (Main.dc.html showEntry/entryStep). The given or saved name joins by itself, once; a refusal
  // brings the prompt, which a terminal answers and a pipe can't.
  // Ctrl-C closes the TTY's readline and stops entry wherever it is: the run exits 0. Ctrl-D only ends the input, so
  // `say -` still posts what was typed before it; with no input left, nothing is asked and the room isn't entered.
  let closed = false, aborted = false, onAbort;
  const aborting = new Promise((resolve) => { onAbort = resolve; });
  if (tty) {
    rl = createInterface({ input: stdin, output: stdout, terminal: true });
    rl.on('SIGINT', () => { aborted = true; onAbort({}); rl.close(); });
    rl.on('close', () => { closed = true; });
    if (a.cmd === 'say') input(); // `say -` keeps what is typed during the join; the room doesn't replay it
  }
  const ask = (q) => new Promise((resolve) => {
    const gone = () => resolve(null);
    rl.once('close', gone);
    rl.question(q, (ans) => { rl.off('close', gone); resolve(ans); });
  });
  let tried = false, lastError = null;
  for (;;) {
    const chat = session.chat;
    const scr = entryScreen(chat.state(), {
      ready: true, self, maxSeats: MAX_SEATS, fromLanding: a.cmd === 'new',
      empty: chat.events().length === 0 && chat.dropped().length === 0,
      savedName: tried ? null : given || loadName(configDir),
    });
    if (scr.screen === 'seated') break;
    let pending, typed = null;
    if (scr.screen === 'auto-join') { tried = true; pending = session.join(scr.name, self); }
    else if (scr.screen === 'auto-start') { tried = true; pending = session.startChat(room.phrase, self, scr.name); }
    else if (scr.screen === 'start' || scr.screen === 'prompt') {
      if (!tty) return done(fail(lastError ?? NEEDS_NAME));
      if (closed) return done(0);
      if (lastError) logError(lastError);
      if (scr.screen === 'prompt') stdout.write(`You’re joining ${oneLine(scr.title)}\n`);
      typed = await ask('Your name: ');
      if (typed === null || closed) return done(0);
      typed = typed.trim();
      if (!typed) { lastError = null; continue; }
      pending = scr.screen === 'start' ? session.startChat(room.phrase, self, typed) : session.join(typed, self);
    } else return done(fail(STUCK[scr.screen](scr)));
    const out = await Promise.race([pending, lost, aborting]);
    if (aborted) return done(0);
    if (lostReason) return done(fail(lostReason));
    lastError = out.error ?? null;
    if (lastError === null && typed) saveName(configDir, typed); // only a typed name is kept
  }
  session.setSelf(self);
  const say = (text) => session.dispatch({ type: 'say', seat: self, text, effect: 'auto', target: null, look: null, volume: 0.5 }, at());

  if (a.cmd === 'say') {
    for await (const line of a.text === '-' ? input() : [a.text]) {
      if (!line.trim()) continue;
      errors.length = 0;
      const r = say(line);
      if (r.error !== undefined) return done(fail(r.error));
      await settle();
      if (errors.length) return done(fail(errors[0]));
      if (lostReason) return done(fail(lostReason));
    }
    return done(0);
  }

  if (closed) return done(0); // Ctrl-D during entry: there is nothing to read, so don't enter
  // Seated: the header, what was said before, then each event as it folds in. One bad event is skipped, never fatal.
  const render = (event, before, after) => { try { return renderEvent(event, before, after, { self, color }); } catch { return null; } };
  let state = initialState();
  stdout.write(header(session.chat.state(), { self }) + '\n');
  for (const event of session.chat.events()) {
    const after = apply(state, event);
    const line = render(event, state, after);
    if (line !== null) stdout.write(line + '\n');
    state = after;
  }
  session.chat.subscribe((event, before, after) => {
    const line = render(event, before, after);
    if (line !== null) log(line);
  });
  showErrors = true;
  const each = input();
  let exit = 0;
  lost.then(() => { logError(lostReason); exit = 1; rl.close(); });
  if (tty) { rl.setPrompt('> '); prompting = true; rl.prompt(); }

  for await (const line of each) {
    if (tty) { moveCursor(stdout, 0, -1); clearLine(stdout, 0); } // the line comes back as a message
    const x = parseInput(line);
    let r = {};
    if (x.error === 'empty') { /* nothing */ } else if (x.error !== undefined) r = x;
    else if (x.say !== undefined) r = say(x.say);
    else if (x.cmd === 'quit') break;
    else if (x.cmd === 'help') log(HELP);
    else if (x.cmd === 'who') log(header(session.chat.state(), { self }));
    else if (x.cmd === 'link') {
      if (x.code && !code) r = { error: 'this room has no code' };
      else {
        if (x.code) log(CODE_WARNING);
        log(shareLink(page, { ...room, code }, { includeCode: x.code, name: x.name }));
      }
    } else if (x.cmd === 'topic') {
      const t = topicAction(session.chat.state(), x.title);
      if (t !== null) r = session.dispatch(t, at());
    }
    if (r.error !== undefined) logError(r.error);
    if (tty) rl.prompt();
  }
  if (prompting) { clearLine(stdout, 0); cursorTo(stdout, 0); prompting = false; } // leave no stray prompt behind
  return done(exit);
}

// As the page's commitTopic: the current title does nothing, an existing one is switched to, a new one is added and set
// in one dispatch; none clears it (if there is one to clear). null = nothing to do.
export function topicAction(state, title) {
  const cur = topics.current(state);
  if (title === null) return cur === null ? null : { type: 'setTopic', topic: null };
  if (cur !== null && cur.title === title) return null;
  const same = topics.list(state).find((t) => t.title === title);
  if (same) return { type: 'setTopic', topic: same.id };
  const id = newId();
  return [{ type: 'addTopic', title, id }, { type: 'setTopic', topic: id }];
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setLogLevel('warn'); // the relay client's connection chatter would land in the log
  const exit = (code) => process.stdout.write('', () => process.exit(code));
  run(process.argv.slice(2)).then(exit, (e) => { process.stderr.write(`chat: ${e?.message ?? e}\n`); exit(1); });
}
