import assert from 'node:assert/strict';
import test from 'node:test';
import {Spectre} from '../web/spectre.js';

function process(unit, left, right, amount, frames = 128) {
  for (let i = 0; i < left.length; i += frames) {
    unit.process(left.subarray(i, i + frames), right.subarray(i, i + frames), amount);
  }
}

function energy(samples) {
  return samples.reduce((sum, sample) => sum + sample * sample, 0);
}

test('Spectre spreads a low test tone into stereo upper bands without a level jump', () => {
  for (const rate of [44100, 48000, 96000]) {
    const dry = Float32Array.from({length: rate}, (_, i) => .35 * Math.sin(2 * Math.PI * 44 * i / rate));
    const left = dry.slice(), right = dry.slice();
    process(new Spectre(rate), left, right, 1);
    const after = energy(left) + energy(right);
    const gain = after / (2 * energy(dry));
    assert.ok(gain > .6 && gain < 1.4);
    assert.ok(energy(left.map((x, i) => x - right[i])) > .3 * after);
    // Compare first-difference energy, which weights upper frequencies.
    const edge = samples => energy(samples.map((x, i) => i ? x - samples[i - 1] : 0));
    assert.ok(edge(left) > 8 * edge(dry));
    assert.ok(left.every(x => Math.abs(x) < 1) && right.every(x => Math.abs(x) < 1));
  }
});

test('one isolated attack leaves a decaying tail, and reset drops the entire previous source', () => {
  const unit = new Spectre(48000);
  const left = new Float32Array(48000), right = left.slice();
  right[2400] = 1;
  process(unit, left, right, 1);
  const early = energy(left.subarray(4800, 9600));
  const late = energy(left.subarray(38400, 43200));
  assert.ok(early > .001 && late > 0 && late < .2 * early);
  unit.reset();
  left.fill(0);
  right.fill(0);
  process(unit, left, right, 1);
  assert.equal(energy(left) + energy(right), 0);
});

test('zero is sample exact, and releasing to zero clears the tail before another gesture', () => {
  const unit = new Spectre(48000);
  const left = Float32Array.from({length: 4096}, (_, i) => (i % 17 - 8) * .1);
  const right = left.map(x => -x);
  const dryL = left.slice(), dryR = right.slice();
  process(unit, left, right, 0);
  assert.deepEqual(left, dryL);
  assert.deepEqual(right, dryR);
  process(unit, left, right, 1);
  process(unit, dryL, dryR, 0);
  for (let i = 1024; i < left.length; i++) {
    assert.equal(dryL[i], Math.fround((i % 17 - 8) * .1));
    assert.equal(dryR[i], -dryL[i]);
  }
  left.fill(0);
  right.fill(0);
  process(unit, left, right, 1);
  assert.equal(energy(left) + energy(right), 0);
});

test('spectral windows are independent of audio callback boundaries', () => {
  const input = Float32Array.from({length: 20003}, (_, i) => (i % 17 - 8) * .12);
  const left = input.slice(), right = input.slice(), a = input.slice(), b = input.slice();
  process(new Spectre(48000), left, right, .78);
  process(new Spectre(48000), a, b, .78, 317);
  assert.deepEqual(left, a);
  assert.deepEqual(right, b);
});
