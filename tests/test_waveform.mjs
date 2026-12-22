import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawWave, peakTable, rangePeak } from '../web/audio.js';

test('isolated transients are visible in forward and reversed clip previews', () => {
  const pcm = new Float32Array(48000);
  pcm[145] = 1;
  const buffer = { sampleRate: 48000, duration: 1, length: pcm.length, numberOfChannels: 1, getChannelData: () => pcm };
  const lit = [];
  const context = { clearRect() {}, fillRect(x, y, width, height) { if (height > 2) lit.push(x); } };
  const canvas = { getContext: () => context, getBoundingClientRect: () => ({ width: 100, height: 20 }) };
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.getComputedStyle = () => ({ color: 'white' });
  drawWave(canvas, buffer);
  drawWave(canvas, buffer, {reverse: true});
  assert.deepEqual(lit, [0, 99]);
});

test('after playback, detached channel views are refreshed without rebuilding peak blocks', () => {
  let pcm = Float32Array.of(0, .75, 0);
  const buffer = {numberOfChannels: 1, length: pcm.length, getChannelData: () => pcm};
  const {blocks} = peakTable(buffer);
  pcm = structuredClone(pcm, {transfer: [pcm.buffer]});
  const table = peakTable(buffer);
  assert.equal(table.blocks, blocks);
  assert.equal(rangePeak(table, 1, 2), .75);
});
