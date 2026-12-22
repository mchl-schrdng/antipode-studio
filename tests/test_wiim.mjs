import {test} from 'node:test';
import assert from 'node:assert/strict';
import {packetSender} from '../web/wiim.js';

test('route switches once, only when packets reach the receiver', async () => {
  const events = [];
  const sender = packetSender(async n => {
    events.push(n);
    return {receiving:n >= 2};
  }, () => events.push('ready'), assert.fail);
  await Promise.all([1, 2, 3].map(sender.push));
  sender.stop();
  await sender.push(4);
  assert.deepEqual(events, [1, 2, 'ready', 3]);
});

test('disconnect and overload ignore late server responses', async () => {
  for (const overload of [false, true]) {
    const errors = [];
    let complete;
    const sender = packetSender(() => new Promise(resolve => { complete = resolve; }), assert.fail, e => errors.push(e));
    const first = sender.push(1);
    if (overload) for (let i = 0; i < 19; i++) sender.push(i);
    sender.stop();
    complete({receiving:true});
    await first;
    assert.equal(errors.length, Number(overload));
  }
});

test('on failure no more frames are sent to the old receiver', async () => {
  const errors = [];
  const sender = packetSender(async () => { throw new Error('test'); }, assert.fail, e => errors.push(e));
  await sender.push(1);
  await sender.push(2);
  assert.equal(errors.length, 1);
});
