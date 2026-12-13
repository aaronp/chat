// run() end to end on the in-memory hub, without a terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { run } from '../chat.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';
import { createSession } from '../../webgl/session.mjs';
import { generatePrivateKey, privateKeySigner } from '../../transport/room.mjs';
import { messages } from '../../engine/index.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'chat-cli-'));

// One hub per room phrase+code, as relay derives one room address from them.
function fakeRelay() {
  const hubs = new Map();
  const hub = (phrase, code = '') => {
    const k = `${phrase}\n${code}`;
    if (!hubs.has(k)) hubs.set(k, createMemoryHub());
    return hubs.get(k);
  };
  const connect = async ({ phrase, code, identity }) => hub(phrase, code).connect({ sender: identity.address.toLowerCase() });
  // Someone else (a browser, say) starts the room.
  async function started(phrase, name = 'Ana', code = '') {
    const id = privateKeySigner(generatePrivateKey()).address.toLowerCase();
    const s = createSession({ seed: 7, epochMs: Date.now(), transport: hub(phrase, code).connect({ sender: id }), chatId: 'c1' });
    await s.ready;
    assert.deepEqual(await s.startChat(phrase, id, name), { id });
    return s;
  }
  // Someone else joins as name, once the room has started.
  async function joins(phrase, name, code = '') {
    const id = privateKeySigner(generatePrivateKey()).address.toLowerCase();
    const s = createSession({ seed: 7, epochMs: Date.now(), transport: hub(phrase, code).connect({ sender: id }) });
    await s.ready;
    assert.deepEqual(await s.join(name, id), { id });
  }
  return { connect, started, joins };
}

async function runChat(argv, { stdin = '', connect, configDir = tmp(), tty = null } = {}) {
  const out = new PassThrough(), err = new PassThrough();
  if (tty) out.isTTY = true;
  let o = '', e = ''; out.on('data', (d) => { o += d; }); err.on('data', (d) => { e += d; });
  const code = await run(argv, { stdin: tty ?? Readable.from([stdin]), stdout: out, stderr: err, env: {}, connect, configDir });
  return { code, out: o, err: e, configDir };
}

const said = (s) => messages.list(s.chat.state()).map((m) => m.body.text);

test('without a terminal, a private link with no code exits 2', async () => {
  const r = await runChat(['join', 'https://p/#room=abc&private=1'], { connect: fakeRelay().connect });
  assert.equal(r.code, 2);
  assert.match(r.err, /this room needs its code \(--code\)/);
});

test('without a terminal, a taken name exits 1 with the engine\'s reason', async () => {
  const relay = fakeRelay();
  await relay.started('lunch', 'Tess');
  const r = await runChat(['join', 'lunch', '--name', 'Tess'], { connect: relay.connect });
  assert.equal(r.code, 1);
  assert.match(r.err, /there is already someone called Tess/);
});

test('without a terminal and with no name, join exits 1 and does not hang', async () => {
  const relay = fakeRelay();
  await relay.started('lunch');
  const r = await runChat(['join', 'lunch'], { connect: relay.connect });
  assert.equal(r.code, 1);
  assert.match(r.err, /--name/);
});

test('join of a room nobody started prints the page\'s wording and exits 1', async () => {
  const r = await runChat(['join', 'empty-room', '--name', 'Bo'], { connect: fakeRelay().connect });
  assert.equal(r.code, 1);
  assert.match(r.err, /Nobody has started this chat yet/);
});

test('say posts each stdin line in order and exits 0; the name from --name is not saved', async () => {
  const relay = fakeRelay();
  const ana = await relay.started('lunch');
  const r = await runChat(['say', 'lunch', '-', '--name', 'Bo'], { stdin: 'one\ntwo\n\nthree\n', connect: relay.connect });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(said(ana), ['one', 'two', 'three']);
  assert.deepEqual(readdirSync(r.configDir), ['key']);
});

test('say exits non-zero with relay\'s text when a send is refused', async () => {
  const relay = fakeRelay();
  await relay.started('lunch');
  const connect = async (o) => {
    const t = await relay.connect(o); let n = 0;
    // The join goes through; the message is refused, as relay does when busy.
    return { ...t, send: (p) => (++n > 1 ? Promise.reject(new Error('relay is busy, try again in a minute')) : t.send(p)) };
  };
  const r = await runChat(['say', 'lunch', 'hello', '--name', 'Bo'], { connect });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /relay is busy/);
});

test('new starts an empty room titled with its phrase, prints the share link, says piped lines and exits 0', async () => {
  const relay = fakeRelay();
  const r = await runChat(['new', 'picnic', '--name', 'Tess', '--code', 's3cret', '--page', 'https://p/chat.html'], { stdin: 'hi all\n/topic Food\n/who\n/link --code\n', connect: relay.connect });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /https:\/\/p\/chat\.html#room=picnic&private=1/);
  assert.match(r.out, /— picnic · 1 here: Tess \(you\)/);
  assert.match(r.out, /Tess \(you\): hi all/);
  assert.match(r.out, /\* topic: Food/);
  assert.match(r.out, /Anyone with this link can read and post/);
  assert.match(r.out, /#room=picnic&code=s3cret/);
  // The code is never written to a file.
  for (const f of readdirSync(r.configDir)) assert.doesNotMatch(readFileSync(join(r.configDir, f), 'utf8'), /s3cret/);
  // Someone joining later sees the message.
  const late = await runChat(['say', 'picnic', 'me too', '--name', 'Bo', '--code', 's3cret'], { connect: relay.connect });
  assert.equal(late.code, 0, late.err);
});

test('a bad command at the prompt prints its error and carries on', async () => {
  const r = await runChat(['new', 'x1', '--name', 'Tess'], { stdin: '/nope\nstill here\n', connect: fakeRelay().connect });
  assert.equal(r.code, 0);
  assert.match(r.err, /unknown command \/nope/);
  assert.match(r.out, /Tess \(you\): still here/);
});

test('a whitespace-only --code is no code', async () => {
  const r = await runChat(['join', 'https://p/#room=abc&private=1', '--code', '  '], { connect: fakeRelay().connect });
  assert.equal(r.code, 2);
  assert.match(r.err, /this room needs its code/);
});

// A fake terminal: Ctrl-C is the byte \x03, which readline turns into SIGINT.
const fakeTty = () => Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return this; } });
// A connect whose first send (the join) presses Ctrl-C before it goes out.
const ctrlCOnJoin = (relay, tty, meanwhile = () => {}) => async (o) => {
  const t = await relay.connect(o); let first = true;
  return { ...t, send(p) { if (first) { first = false; tty.write('\x03'); meanwhile(); } return new Promise((r) => setTimeout(r, 10)).then(() => t.send(p)); } };
};

test('Ctrl-C during the auto-join round trip exits 0 once the join is in, without entering', async () => {
  const relay = fakeRelay(); const tty = fakeTty();
  await relay.started('lunch');
  const r = await runChat(['join', 'lunch', '--name', 'Bo'], { tty, connect: ctrlCOnJoin(relay, tty) });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /here:/);
});

test('Ctrl-C while a refused join would bring the prompt exits 0, and nothing is asked', async () => {
  const relay = fakeRelay(); const tty = fakeTty();
  await relay.started('lunch');
  // Someone takes the name while the join is on its way, so it is refused when it folds.
  const r = await runChat(['join', 'lunch', '--name', 'Tess'], { tty, connect: ctrlCOnJoin(relay, tty, () => relay.joins('lunch', 'Tess')) });
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /Your name/);
});

test('say - on a terminal: Ctrl-C during the join exits 0 and posts nothing', async () => {
  const relay = fakeRelay(); const tty = fakeTty();
  const ana = await relay.started('lunch');
  const r = await runChat(['say', 'lunch', '-', '--name', 'Bo'], { tty, connect: ctrlCOnJoin(relay, tty) });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(said(ana), []);
});

test('say - on a terminal posts what was typed, even during the join, until Ctrl-D', async () => {
  const relay = fakeRelay(); const tty = fakeTty();
  const ana = await relay.started('lunch');
  const connect = async (o) => {
    const t = await relay.connect(o); let first = true;
    return { ...t, send(p) { if (first) { first = false; tty.write('early\rlate\r\x04'); } return t.send(p); } };
  };
  const r = await runChat(['say', 'lunch', '-', '--name', 'Bo'], { tty, connect });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(said(ana), ['early', 'late']);
});
