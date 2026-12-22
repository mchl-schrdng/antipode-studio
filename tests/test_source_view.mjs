import assert from 'node:assert/strict';
import test from 'node:test';
import {layerSettings, sourceTransport} from '../web/source-view.js';
import {recipeLanes, laneValueAt} from '../web/timeline-curves.js';

test('Static layer values exclude automated parameters and retain explicit zeroes', () => {
  const values = Object.fromEntries(layerSettings({
    start: .3, duration: 1, note: 'D3', level_db: 0, pan: 0, highpass_hz: 65,
    automation: {lowpass_hz: [[0, 100], [.5, 800]]},
  }));
  assert.deepEqual(values, {
    'Start': '0.3 s', 'Duration': '1 s', 'Pitch': 'D3',
    'Level': '0 dB', 'Pan': 'Center', 'High-pass': '65 Hz',
  });
});

test('Implicit pan ramps and held tails produce real breakpoints only', () => {
  const layer = {
    start: 1, duration: 2, pan_end: -1,
    automation: {level_db: [[0, -20], [1, -6]]},
  };
  const labels = layerSettings(layer).map(([label]) => label);
  assert(!labels.includes('Pan'));
  assert(!labels.includes('Level'));
  const [level, pan] = recipeLanes({duration: 4, layers: [layer]});
  assert.equal(level.pointCount, 2);
  assert.equal(level.segments[0].length, 3);
  assert.equal(laneValueAt(level, 2.5), -6);
  assert.equal(pan.pointCount, 2);
  assert.equal(laneValueAt(pan, 2), -.5);
});

function transportFixture(t) {
  const frames = new Set();
  globalThis.requestAnimationFrame = callback => { frames.add(callback); return callback; };
  globalThis.cancelAnimationFrame = callback => frames.delete(callback);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const nodes = [];
  const paints = [];
  const context = {
    currentTime: 0,
    createBufferSource() {
      const node = {
        connect: output => output,
        start(when, offset) { this.offset = offset; },
        stop(when) { this.stopTime = when; },
        disconnect() { this.disconnected = true; },
      };
      nodes.push(node);
      return node;
    },
    createGain() {
      return {
        connect() {}, disconnect() {},
        gain: {setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {}},
      };
    },
  };
  const player = sourceTransport({context, liveBus() {}}, {duration: 12}, 8,
    (time, playing) => paints.push([time, playing]));
  return {context, nodes, player, frames, paints};
}

test('Pause, seek and replay use recipe seconds, even after stretch', t => {
  const {player, nodes, context, paints, frames} = transportFixture(t);
  player.seek(2);
  player.toggle();
  assert.equal(nodes[0].offset, 3);
  context.currentTime = 3;
  player.toggle();
  assert.deepEqual(paints.at(-1), [4, false]);
  assert.equal(frames.size, 0);
  player.toggle();
  assert.equal(nodes[1].offset, 6);
  player.seek(7);
  assert.equal(nodes[2].offset, 10.5);
  nodes[1].onended(); // A faded-out voice must never stop its replacement.
  assert(nodes[1].disconnected);
  assert.deepEqual(paints.at(-1), [7, true]);
  assert.equal(frames.size, 1);
  nodes[2].onended();
  assert.deepEqual(paints.at(-1), [8, false]);
  assert.equal(frames.size, 0);
  player.toggle();
  assert.equal(nodes[3].offset, 0);
  player.stop();
});

test('Leaving the source stops its voice and discards late callbacks', t => {
  const {player, nodes, context, paints, frames} = transportFixture(t);
  player.toggle();
  context.currentTime = 1;
  player.stop();
  player.stop();
  assert(nodes[0].stopTime >= 1);
  assert.equal(frames.size, 0);
  nodes[0].onended();
  assert.equal(paints.length, 1);
});
