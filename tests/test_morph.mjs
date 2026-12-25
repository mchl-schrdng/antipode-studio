import assert from 'node:assert/strict';
import test from 'node:test';
import {Morph} from '../web/morph.js';

const n = 12000;
const probe = (hz, rate = 48000) =>
  Float32Array.from({length: n}, (_, i) => .2 * Math.sin(2 * Math.PI * hz * i / rate));
const energy = samples => samples.reduce((sum, x) => sum + x * x, 0);

function run(unit, left, right, a, b, amount = 1, block = 128) {
  for (let i = 0; i < left.length; i += block) {
    unit.process(left.subarray(i, i + block), right.subarray(i, i + block),
      a?.subarray(i, i + block), b?.subarray(i, i + block), amount);
  }
}

test('the reference selects matching bands even when its level changes', () => {
  const low = probe(350), high = probe(3900);
  const projection = (x, y) => x.reduce((sum, v, i) => sum + v * y[i], 0) / energy(y);
  for (const [keep, cut] of [[low, high], [high, low]]) {
    for (const level of [.02, 1]) {
      const target = low.map((x, i) => x + high[i]);
      run(new Morph(48000), target, target.slice(), keep.map(x => x * level), undefined, .5);
      assert.ok(projection(target, keep) > 1.1);
      assert.ok(projection(target, cut) < .85);
    }
  }
});

test('Morph transfers distinct moving partials while retaining the bass fundamental', () => {
  for (const rate of [44100, 48000, 96000]) {
    const bass = probe(64, rate), a = probe(560, rate), b = probe(2350, rate);
    const first = bass.slice(), second = bass.slice(), half = bass.slice();
    run(new Morph(rate), first, bass.slice(), a);
    run(new Morph(rate), second, bass.slice(), b);
    run(new Morph(rate), half, bass.slice(), a, undefined, .5);
    const difference = (x, y) => energy(x.map((v, i) => v - y[i])) / energy(bass);
    assert.ok(difference(first, second) > .2);
    assert.ok(difference(first, bass) > 2 * difference(half, bass));
    const projection = first.reduce((sum, x, i) => sum + x * bass[i], 0);
    assert.ok(projection / energy(bass) > .8);
    assert.deepEqual(a, probe(560, rate));
  }
});

test('channel swaps commute with Morph across irregular render boundaries', () => {
  const a = probe(330), b = probe(660);
  const l = probe(200), r = probe(2400), l2 = l.slice(), r2 = r.slice();
  run(new Morph(48000), l, r, a, b, .85);
  run(new Morph(48000), r2, l2, b, a, .85, 317);
  assert.deepEqual(l, l2);
  assert.deepEqual(r, r2);
  const silent = new Float32Array(n);
  run(new Morph(48000), l, silent, a, b);
  assert.equal(energy(silent), 0);
});

test('no reference bleed, exact bypass on missing or silent references, release and reset', () => {
  const a = probe(900), b = probe(1450), zeros = new Float32Array(n);
  for (const source of [undefined, new Float32Array(), zeros, a]) {
    const unit = new Morph(48000), l = a.slice(), r = b.slice();
    const amount = source === a ? 0 : 1;
    run(unit, l, r, source, undefined, amount);
    assert.deepEqual(l, a);
    assert.deepEqual(r, b);
    run(unit, l, r, a, b);
    assert.notDeepEqual(l, a);
    const dryL = a.slice(), dryR = b.slice();
    run(unit, dryL, dryR, source, undefined, amount);
    assert.deepEqual(dryL.subarray(960), a.subarray(960));
    assert.deepEqual(dryR.subarray(960), b.subarray(960));
    run(unit, l, r, a, b);
    const tail = zeros.slice();
    run(unit, tail, zeros.slice(), a, b);
    assert.ok(energy(tail.subarray(2400)) < 1e-12);
    run(unit, l, r, a, b);
    unit.reset();
    const silent = zeros.slice();
    run(unit, silent, zeros.slice(), a, b);
    assert.equal(energy(silent), 0);
  }
});

test('a loud anti-phase source cannot overload full-scale target channels', () => {
  const l = probe(900).map(x => 5 * x), r = l.map(x => -x);
  const a = probe(930).map(x => 5 * x), b = a.map(x => -x);
  run(new Morph(48000), l, r, a, b);
  assert.ok(l.every(x => Math.abs(x) <= 1) && r.every(x => Math.abs(x) <= 1));
  // The stereo power detector must still drive the morph when a + b = 0.
  assert.ok(energy(l.map((x, i) => x + r[i])) > .05 * energy(l));
});
