import assert from 'node:assert/strict';
import test from 'node:test';
import {Warp} from '../web/warp.js';

function feed(unit, signal, amount, at, block = 128) {
  const left = signal.slice(), right = signal.map(v => -v);
  for (let i = 0; i < left.length; i += block) {
    unit.process(left.subarray(i, i + block), right.subarray(i, i + block), amount, at + i);
  }
  assert.ok(left.every((v, i) => Number.isFinite(v) && v === -right[i]));
  return left;
}

test('Warp reverses samples on the transport grid, including when engaged mid-beat', () => {
  for (const [rate, seconds] of [[48000, .5], [44100, .4], [48000, 1.5], [48000, .3]]) {
    const unit = new Warp(rate, seconds);
    const slice = Math.round(rate * seconds / 4);
    const source = new Float32Array(2 * slice + 1303);
    source[0] = .01;
    source[source.length - 4 - 900] = .5;
    source[source.length - 4 - 1200] = -.5;
    assert.deepEqual(feed(unit, source, 0, -source.length), source);
    const reversed = feed(unit, new Float32Array(slice), .25, 0);
    assert.ok(reversed[900] > .2 && reversed[1200] < -.2);
    assert.ok(reversed.subarray(0, 900).every(v => v === 0));
  }
});

test('Warp sweeps are independent of quantum size and release returns to exact stereo bypass', () => {
  const source = Float32Array.from({length: 70123}, (_, i) => .004 * ((i * 13) % 97 - 48));
  for (const amount of [.1, .41, .6, .84, 1]) {
    const a = new Warp(44100, 60 / 137), b = new Warp(44100, 60 / 137);
    const run = feed(a, source, amount, 971);
    const other = feed(b, source, amount, 971, 229);
    assert.ok(run.every((v, i) => Math.abs(v - other[i]) < 1e-5 && Math.abs(v) < 1));
    // Measure a full sweep. A single splice can be close to dry at low drive.
    const beat = Math.round(44100 * 60 / 137);
    let delta = 0;
    for (let i = run.length - beat; i < run.length; i++) delta += Math.abs(run[i] - source[i]);
    assert.ok(delta / beat > .08 * amount, `missing sweep at ${amount}`);
    const dry = feed(a, source, 0, source.length + 971);
    assert.deepEqual(dry.subarray(600), source.subarray(600));
  }
});

test('Warp clears a previous scene without replaying stale samples or swallowing the next attack', () => {
  const unit = new Warp(48000, .5);
  feed(unit, new Float32Array(180000).fill(.25), 1, 0);
  unit.reset();
  const silent = new Float32Array(150000);
  assert.deepEqual(feed(unit, silent, 1, 0), silent);
  const attack = new Float32Array(128);
  attack[15] = .2;
  assert.deepEqual(feed(unit, attack, 1, silent.length), attack);
  const next = feed(unit, silent, 1, silent.length + attack.length);
  assert.ok(next.every(v => v === 0));
});
