import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawWave } from './web/audio.js';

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
