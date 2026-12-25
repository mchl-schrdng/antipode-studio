import assert from 'node:assert/strict';
import test from 'node:test';
import {Gong} from '../web/gong.js';

const energy = x => x.reduce((sum, v) => sum + v * v, 0);

test('Gong spreads a single strike in stereo and its longest tail still decays', () => {
  for (const rate of [44100, 48000, 96000]) {
    const left = new Float32Array(3 * rate), right = left.slice();
    left[rate / 20] = 1;
    new Gong(rate).process(left, right, 1);
    assert.ok(energy(right) > .01);
    const early = energy(left.subarray(.1 * rate, .25 * rate));
    const late = energy(left.subarray(rate, 1.15 * rate));
    const end = energy(left.subarray(2.85 * rate));
    assert.ok(early > .001 && late < .1 * early && late > 1e-6);
    assert.ok(end < .01 * late);
  }
});

test('Gong remains bounded and preserves modal motion across arbitrary block sizes', () => {
  const input = Float32Array.from({length: 72107}, (_, i) => Math.sin(2 * Math.PI * 209 * i / 48000));
  const l = input.slice(), r = input.slice(), a = input.slice(), b = input.slice();
  new Gong(48000).process(l, r, 1);
  const unit = new Gong(48000);
  for (let i = 0; i < a.length; i += 127) {
    unit.process(a.subarray(i, i + 127), b.subarray(i, i + 127), 1);
  }
  assert.ok(l.every(x => Math.abs(x) <= 1) && r.every(x => Math.abs(x) <= 1));
  assert.deepEqual(a, l);
  assert.deepEqual(b, r);
});

test('Gong releases to sample-exact bypass and clears the plate on source replacement', () => {
  const unit = new Gong(48000);
  const source = Float32Array.from({length: 4096}, (_, i) => (i % 31 - 15) / 16);
  const l = source.slice(), r = source.slice();
  unit.process(l, r, 0);
  assert.deepEqual(l, source);
  unit.process(l, r, 1);
  const dry = source.slice();
  unit.process(dry, r, 0);
  assert.deepEqual(dry.subarray(900), source.subarray(900));
  unit.process(l.fill(0), r.fill(0), 1);
  assert.equal(energy(l) + energy(r), 0);
  unit.process(source, r, 1);
  unit.reset();
  unit.process(l, r.fill(0), 1);
  assert.equal(energy(l) + energy(r), 0);
});
