import assert from 'node:assert/strict';
import test from 'node:test';
import {Rift} from '../web/rift.js';

const energy = x => x.reduce((sum, v) => sum + v * v, 0);

test('Rift keeps sub energy and folds the body without adding DC', () => {
  for (const rate of [44100, 48000, 96000]) {
    const unit = new Rift(rate);
    const probe = hz => Float32Array.from({length: rate}, (_, i) => .3 * Math.sin(2 * Math.PI * hz * i / rate));
    const sub = probe(38), mid = probe(440);
    const left = sub.slice(), right = mid.slice();
    unit.process(left, right, 1);
    const ratio = energy(left) / energy(sub);
    assert.ok(ratio > .8 && ratio < 1.3);
    assert.ok(energy(left.map((x, i) => x - sub[i])) < .05 * energy(sub));
    assert.ok(energy(right.map((x, i) => x - mid[i])) > .3 * energy(mid));
    assert.ok(Math.abs(right.reduce((sum, v) => sum + v, 0)) / rate < .001);
  }
});

test('Rift feedback is bounded, channel independent and dies away at maximum drive', () => {
  const unit = new Rift(48000);
  const left = new Float32Array(96000), right = left.slice();
  for (let i = 0; i < 48000; i++) left[i] = Math.sin(2 * Math.PI * 187 * i / 48000);
  unit.process(left, right, 1);
  assert.ok(left.every(x => Math.abs(x) <= 1));
  assert.equal(energy(right), 0);
  assert.ok(energy(left.subarray(48000, 48480)) > .01);
  assert.ok(energy(left.subarray(72000)) < 1e-12);
});

test('Rift bypass is exact, with no stale feedback on a fresh gesture or source', () => {
  const unit = new Rift(48000);
  const source = Float32Array.from({length: 4096}, (_, i) => (i % 31 - 15) / 16);
  const left = source.slice(), right = source.slice();
  unit.process(left, right, 0);
  assert.deepEqual(left, source);
  unit.process(left, right, 1);
  assert.deepEqual(right, left);
  const dry = source.slice();
  unit.process(dry, right, 0);
  assert.deepEqual(dry.subarray(600), source.subarray(600));
  unit.process(left.fill(0), right.fill(0), 1);
  assert.equal(energy(left) + energy(right), 0);
  unit.process(source, right, 1);
  unit.reset();
  unit.process(left, right, 1);
  assert.equal(energy(left) + energy(right), 0);
});
