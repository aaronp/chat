import { test } from 'node:test';
import assert from 'node:assert/strict';

const bytes = (...n) => Uint8Array.from(n);
const listen = (t) => {
  const seen = [];
  const stop = t.subscribe({ onPayload: (p) => seen.push([...p]), onReady: () => seen.push('ready'), onLost: () => {} });
  return { seen, stop };
};

// What every transport promises. `open()` gives a fresh address; `settle()` waits for delivery in flight.
export function transportContract(name, open) {
  test(`${name}: every subscriber gets the same payloads in send order`, async () => {
    const { connect, settle } = await open();
    const [a, b, c] = [await connect(), await connect(), await connect()];
    const la = listen(a), lb = listen(b);
    await a.send(bytes(1));
    await b.send(bytes(2));
    await c.send(bytes(3));
    await settle();
    assert.deepEqual(la.seen, ['ready', [1], [2], [3]]);
    assert.deepEqual(lb.seen, la.seen);
  });

  test(`${name}: a late subscriber gets the history first, then new payloads, then nothing twice`, async () => {
    const { connect, settle } = await open();
    const a = await connect(), b = await connect();
    await a.send(bytes(1));
    await a.send(bytes(2));
    await settle();
    const late = listen(b);
    await a.send(bytes(3));
    await settle();
    assert.deepEqual(late.seen, [[1], [2], 'ready', [3]]);
  });

  test(`${name}: onReady fires once, after the history`, async () => {
    const { connect, settle } = await open();
    const a = await connect();
    await a.send(bytes(1));
    await settle();
    const l = listen(a);
    await a.send(bytes(2));
    await settle();
    assert.equal(l.seen.filter((x) => x === 'ready').length, 1);
    assert.deepEqual(l.seen, [[1], 'ready', [2]]);
  });

  test(`${name}: onReady fires on an empty address`, async () => {
    const { connect, settle } = await open();
    const l = listen(await connect());
    await settle();
    assert.deepEqual(l.seen, ['ready']);
  });

  test(`${name}: payload bytes survive unchanged`, async () => {
    const { connect, settle } = await open();
    const a = await connect();
    const l = listen(a);
    const odd = bytes(0xff, 0xfe, 0x00, 0xc3, 0x28);
    await a.send(odd);
    await a.send(new Uint8Array(0));
    await settle();
    assert.deepEqual(l.seen, ['ready', [...odd], []]);
  });

  test(`${name}: a transport that advertises a sender delivers every payload with it`, async () => {
    const { connect, settle } = await open();
    const a = await connect();
    if (a.sender === undefined) return;
    const seen = [];
    a.subscribe({ onPayload: (p, s) => seen.push(s), onReady() {}, onLost() {} });
    await a.send(bytes(1));
    await a.send(bytes(2));
    await settle();
    assert.deepEqual(seen, [a.sender, a.sender]);
  });

  test(`${name}: stop ends delivery`, async () => {
    const { connect, settle } = await open();
    const a = await connect();
    const l = listen(a);
    await a.send(bytes(1));
    l.stop();
    await a.send(bytes(2));
    await settle();
    assert.deepEqual(l.seen, ['ready', [1]]);
  });
}
