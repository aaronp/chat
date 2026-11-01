import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLink, parseJoinInput, buildLink, addressKey, randomRelayId, DEFAULT_SERVER, DEFAULT_DB } from '../relay-link.mjs';

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const link = { server: 'ws://127.0.0.1:3010', db: 'aaronp-relay', group: 'g1', topic: 't1' };

test('no chat parameters is none, even with other parameters', () => {
  assert.deepEqual(parseLink(''), { kind: 'none' });
  assert.deepEqual(parseLink('?menu=room&theme=ink'), { kind: 'none' });
});

test("some but not all is invalid, and names what's missing", () => {
  const r = parseLink('?group=a&topic=b');
  assert.equal(r.kind, 'invalid');
  assert.match(r.reason, /server/);
  assert.match(r.reason, /db/);
});

test('a group that relay would refuse is invalid', () => {
  const r = parseLink('?server=ws://x:1&db=d&group=Bad%20Name&topic=t');
  assert.equal(r.kind, 'invalid');
  assert.match(r.reason, /group/);
});

test("a server that isn't ws:// or wss:// is invalid", () => {
  const r = parseLink('?server=http://x:1&db=d&group=g&topic=t');
  assert.equal(r.kind, 'invalid');
  assert.match(r.reason, /server/);
});

test('buildLink then parseLink round-trips', () => {
  for (const l of [link, { ...link, server: 'wss://relay.example.com:8443/x?a=b&c=d', db: 'my db' }]) {
    const url = buildLink('https://h.example/webgl/Main.dc.html?menu=room', l);
    assert.match(url, /menu=room/);
    assert.deepEqual(parseLink(new URL(url).search), { kind: 'relay', link: l });
  }
});

test('parseJoinInput takes a full URL with surrounding spaces, a query string, and group.topic', () => {
  const want = { kind: 'relay', link };
  assert.deepEqual(parseJoinInput(`  ${buildLink('http://h/p', link)}  `, link), want);
  assert.deepEqual(parseJoinInput(new URL(buildLink('http://h/p', link)).search, {}), want);
  assert.deepEqual(parseJoinInput('g1.t1', { server: link.server, db: link.db }), want);
});

test('parseJoinInput on junk is invalid, not a throw', () => {
  for (const junk of ['', '   ', 'nonsense', 'a.b.c', 'http://[', '?group=a', 'Bad.Name'])
    assert.equal(parseJoinInput(junk, link).kind, 'invalid', junk);
});

test('addressKey is group.topic and defaults exist', () => {
  assert.equal(addressKey(link), 'g1.t1');
  assert.equal(DEFAULT_SERVER, 'ws://127.0.0.1:3010');
  assert.equal(DEFAULT_DB, 'aaronp-relay');
});

test("randomRelayId matches relay's name rule", () => {
  for (let i = 0; i < 200; i++) assert.match(randomRelayId('chat'), NAME);
  assert.notEqual(randomRelayId('x'), randomRelayId('x'));
});
