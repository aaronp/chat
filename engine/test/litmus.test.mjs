import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commands, createChat, messages, metadata, rooms, visibility } from '../index.mjs';
import { createMemoryHub } from '../../transport/memory.mjs';

// Two viewers' worth of code, reading only public queries.
const delivery = (state, id) => metadata.get(state, metadata.target.message(id), 'delivery');
const textOf = (state, id) => messages.get(state, id).body.text;
const webglViewer = (state, viewer) => visibility.forViewer(state, viewer).messages.map((id) => ({ text: textOf(state, id), delivery: delivery(state, id) ?? null }));
const htmlViewer = (state, viewer, { ignoreDelivery = false } = {}) =>
  visibility.forViewer(state, viewer).messages.map((id) => ({ text: textOf(state, id), ...(ignoreDelivery ? {} : { shouted: delivery(state, id)?.effect === 'shout' }) }));

function setup() {
  const hub = createMemoryHub();
  let n = 0;
  const chats = ['ada', 'bo', 'cam'].map(() => createChat({ chat: 'c', transport: hub.connect(), newId: () => 'e' + ++n, now: () => 1000 }));
  const [ada, bo, cam] = chats;
  const run = (fn, input) => {
    const r = commands[fn](ada.state(), input, ada.ctx);
    assert.equal(r.error, undefined, `${fn}: ${r.error}`);
    ada.send(r.event);
  };
  return { chats, ada, bo, cam, run };
}

// What each viewer must see, written out literally.
function check({ chats }, step, { ada, bo, cam }, roomIds) {
  assert.deepEqual(chats[1].state(), chats[0].state(), `${step}: Bo's state differs`);
  assert.deepEqual(chats[2].state(), chats[0].state(), `${step}: Cam's state differs`);
  const s = chats[0].state();
  for (const [viewer, want] of [['ada', ada], ['bo', bo], ['cam', cam]]) {
    assert.deepEqual(webglViewer(s, viewer).map((m) => m.text), want, `${step}: ${viewer}`);
    assert.deepEqual(htmlViewer(s, viewer, { ignoreDelivery: true }).map((m) => m.text), want, `${step}: ${viewer} ignoring delivery`);
    // The opening message is the shout: everyone's view carries its delivery, and the HTML viewer flags it.
    assert.deepEqual(webglViewer(s, viewer)[0].delivery, { effect: 'shout', volume: 0.5, look: null }, `${step}: ${viewer} delivery`);
    assert.equal(htmlViewer(s, viewer)[0].shouted, true, `${step}: ${viewer} shout flagged`);
    assert.deepEqual(visibility.forViewer(s, viewer).rooms, roomIds, `${step}: ${viewer} rooms`);
  }
}

test('three viewers on one chat, through breakouts, maximising, nesting, closing and ending', () => {
  const t = setup();
  const { run, cam } = t;
  for (const [author, name] of [['ada', 'Ada'], ['bo', 'Bo'], ['cam', 'Cam']]) run('join', { author, name });

  run('say', { author: 'ada', id: 'm1', text: 'HELLO EVERYONE', effect: 'auto' });
  check(t, 'shout', { ada: ['HELLO EVERYONE'], bo: ['HELLO EVERYONE'], cam: ['HELLO EVERYONE'] }, []);
  // Cam sees the shout flagged; the metadata-blind viewer still gets the text.
  assert.deepEqual(htmlViewer(cam.state(), 'cam'), [{ text: 'HELLO EVERYONE', shouted: true }]);
  assert.deepEqual(webglViewer(cam.state(), 'cam')[0].delivery, { effect: 'shout', volume: 0.5, look: null });

  run('startBreakout', { author: 'ada', id: 'r1', name: 'Plotting', private: true, members: ['ada', 'bo'] });
  run('say', { author: 'ada', text: 'plan one' });
  run('say', { author: 'bo', text: 'agreed' });
  run('say', { author: 'cam', text: 'what are you doing' });
  const everyone = ['HELLO EVERYONE', 'plan one', 'agreed', 'what are you doing'];
  check(t, 'private breakout', { ada: everyone, bo: everyone, cam: everyone }, ['r1']);
  assert.deepEqual(visibility.forViewer(cam.state(), 'cam').rooms, ['r1']);
  assert.equal(rooms.get(cam.state(), 'r1').private, true);
  assert.deepEqual(visibility.breakoutOf(cam.state(), null), { room: 'r1', inside: ['ada', 'bo'], outside: ['cam'] });

  run('maximise', { author: 'ada', room: 'r1' });
  run('say', { author: 'ada', text: 'room talk' });
  run('say', { author: 'cam', text: 'main again' });
  const inR1 = [...everyone, 'room talk', 'main again'];
  check(t, 'maximised', { ada: inR1, bo: inR1, cam: [...everyone, 'main again'] }, ['r1']);

  run('startBreakout', { author: 'ada', id: 'r2', parent: 'r1', name: 'Deeper', members: ['ada', 'bo'] });
  run('say', { author: 'ada', text: 'nested a' });
  run('say', { author: 'bo', text: 'nested b' });
  const inR2 = [...inR1, 'nested a', 'nested b'];
  check(t, 'nested breakout', { ada: inR2, bo: inR2, cam: [...everyone, 'main again'] }, ['r1', 'r2']);

  run('maximise', { author: 'ada', room: 'r2' });
  run('say', { author: 'ada', text: 'deep' });
  run('say', { author: 'bo', text: 'deeper' });
  const deep = [...inR2, 'deep', 'deeper'];
  check(t, 'nested maximised', { ada: deep, bo: deep, cam: [...everyone, 'main again'] }, ['r1', 'r2']);
  assert.deepEqual(visibility.forViewer(cam.state(), 'cam').rooms, ['r1', 'r2']);

  run('closeRoom', { author: 'ada', room: 'r2' });
  run('endRoom', { author: 'ada', room: 'r2' });
  run('say', { author: 'bo', text: 'back in one' });
  const back = [...deep, 'back in one'];
  check(t, 'nested ended', { ada: back, bo: back, cam: [...everyone, 'main again'] }, ['r1', 'r2']);

  run('closeRoom', { author: 'ada', room: 'r1' });
  run('endRoom', { author: 'ada', room: 'r1' });
  run('say', { author: 'ada', text: 'all back' });
  check(t, 'all ended', { ada: [...back, 'all back'], bo: [...back, 'all back'], cam: [...everyone, 'main again', 'all back'] }, ['r1', 'r2']);
  assert.deepEqual(visibility.forViewer(cam.state(), 'cam').rooms, ['r1', 'r2']);
});

test('a webgl.x key set by Ada is ignored by the HTML viewer and harmless to it', () => {
  const t = setup();
  const { run, cam } = t;
  for (const [author, name] of [['ada', 'Ada'], ['bo', 'Bo'], ['cam', 'Cam']]) run('join', { author, name });
  run('say', { author: 'ada', id: 'm1', text: 'LOUD NOW', effect: 'auto' });
  const before = htmlViewer(cam.state(), 'cam');
  run('setMetadata', { author: 'ada', target: 'message:m1', key: 'webgl.x', value: { held: true } });
  assert.deepEqual(metadata.get(cam.state(), 'message:m1', 'webgl.x'), { held: true });
  assert.deepEqual(htmlViewer(cam.state(), 'cam'), before);
  assert.deepEqual(before, [{ text: 'LOUD NOW', shouted: true }]);
  check(t, 'webgl key', { ada: ['LOUD NOW'], bo: ['LOUD NOW'], cam: ['LOUD NOW'] }, []);
});
