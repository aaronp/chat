import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseView, htmlUrl, webglUrl, webglWorks } from '../view-route.mjs';

const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15';
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IOS_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1';
const room = '#room=x&private=1';

test('no room never redirects', () => {
  assert.equal(chooseView({ search: '', hash: '', userAgent: SAFARI, hasWebGL: false }), 'webgl');
  assert.equal(chooseView({ search: '?view=html', hash: '', userAgent: CHROME, hasWebGL: true }), 'webgl');
});
test('?view= forces either page', () => {
  assert.equal(chooseView({ search: '?view=html', hash: room, userAgent: CHROME, hasWebGL: true }), 'html');
  assert.equal(chooseView({ search: '?view=webgl', hash: room, userAgent: SAFARI, hasWebGL: false }), 'webgl');
});
test('Safari, iOS browsers and no WebGL open the HTML page; desktop Chrome does not', () => {
  assert.equal(chooseView({ search: '', hash: room, userAgent: SAFARI, hasWebGL: true }), 'html');
  assert.equal(chooseView({ search: '', hash: room, userAgent: IOS_CHROME, hasWebGL: true }), 'html');
  assert.equal(chooseView({ search: '', hash: room, userAgent: CHROME, hasWebGL: false }), 'html');
  assert.equal(chooseView({ search: '', hash: room, userAgent: CHROME, hasWebGL: true }), 'webgl');
});
test('htmlUrl keeps the query and fragment', () => {
  assert.equal(htmlUrl('https://x.test/chat/webgl/Main.dc.html?view=html#room=x&private=1'), 'https://x.test/chat/html/Main.dc.html?view=html#room=x&private=1');
});

// iPadOS in desktop mode sends a Macintosh UA; its Chrome, Firefox and Edge still name themselves, and are iOS only.
const IPAD_DESKTOP = (b) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) ${b} Mobile/15E148 Safari/604.1`;
test('CriOS, FxiOS and EdgiOS are iOS even with a Macintosh UA', () => {
  for (const b of ['CriOS/131.0.0.0', 'FxiOS/133.0', 'EdgiOS/131.0.0.0']) {
    assert.equal(chooseView({ search: '', hash: room, userAgent: IPAD_DESKTOP(b), hasWebGL: true }), 'html', b);
    assert.equal(webglWorks(IPAD_DESKTOP(b), true), false, b);
  }
  assert.equal(webglWorks(CHROME, true), true);
  assert.equal(webglWorks(CHROME, false), false);
  assert.equal(webglWorks(IOS_CHROME, true), false);
});
test('webglUrl is htmlUrl the other way', () => {
  assert.equal(webglUrl('https://x.test/chat/html/Main.dc.html?view=html#room=x'), 'https://x.test/chat/webgl/Main.dc.html?view=html#room=x');
});

test('a narrow window opens the list unless ?view=webgl says otherwise', () => {
  const room = '#room=x';
  assert.equal(chooseView({ search: '', hash: room, userAgent: CHROME, hasWebGL: true, narrow: true }), 'html');
  assert.equal(chooseView({ search: '?view=webgl', hash: room, userAgent: CHROME, hasWebGL: true, narrow: true }), 'webgl');
  assert.equal(chooseView({ search: '', hash: '', userAgent: CHROME, hasWebGL: true, narrow: true }), 'webgl');
  assert.equal(chooseView({ search: '', hash: room, userAgent: CHROME, hasWebGL: true, narrow: false }), 'webgl');
});
