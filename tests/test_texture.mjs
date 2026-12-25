import assert from 'node:assert/strict';
import test from 'node:test';
import {freezeSeed} from '../web/grains.js';
import {resonatorPitches} from '../web/audio.js';

globalThis.sampleRate = 48000;
globalThis.AudioWorkletProcessor = class { port = {}; };
const processors = {};
globalThis.registerProcessor = (name, processor) => { processors[name] = processor; };
await import('../web/texture.js');

function render(seconds, source, controls, seed) {
  const hold = new processors['antipode-hold']({outputChannelCount: [2]});
  if (seed) hold.port.onmessage({data: seed});
  const processor = new processors['antipode-texture']();
  const frames = Math.round(seconds * sampleRate);
  const out = Array.from({length: 2}, () => new Float32Array(frames));
  for (let at = 0; at < frames; at += 128) {
    const count = Math.min(frames - at, 128);
    globalThis.currentTime = at / sampleRate;
    const input = [0, 1].map(ch => Float32Array.from({length: count}, (_, i) => source((at + i) / sampleRate, ch)));
    const parameters = {clockOffset: [0], phaser: [0], filter: [0], flanger: [0], freeze: [0], ...controls(currentTime)};
    const held = [new Float32Array(count), new Float32Array(count)];
    hold.process([input], [held], parameters);
    processor.process([held], [out.map(channel => channel.subarray(at, at + count))], parameters);
  }
  return out;
}

const tone = (hz, time) => .35 * Math.sin(2 * Math.PI * hz * time);
test('tuned resonator uses the chosen root and open chord voicing', () => {
  const notes = (root, chord) => resonatorPitches(root, chord).map(hz => Math.round(69 + 12 * Math.log2(hz / 440)));
  assert.deepEqual(notes(), [50, 57, 65, 69]);
  assert.deepEqual(notes('A#', 'minor7'), [58, 65, 73, 80]);
  assert.deepEqual(notes('C', 'major7'), [48, 55, 64, 71]);
  for (const [quality, intervals] of Object.entries({fifth:[0,7], major:[0,4,7], sus2:[0,2,7],
    sus4:[0,5,7], dom7:[0,4,7,10], dim:[0,3,6]})) {
    assert.deepEqual([...new Set(notes('C', quality).map(n => n % 12))].sort((a,b) => a-b), intervals);
  }
});

test('flanger sweeps the comb, spreads a mono tone, returns to a sample-exact bypass', () => {
  const source = t => tone(991, t);
  const [left, right] = render(2.4, source, t => ({flanger:[t < 2 ? 1 : 0]}));
  const levels = Array.from({length:18}, (_, i) => rms(left, .12+i*.1, .16+i*.1));
  assert.ok(Math.max(...levels) > Math.min(...levels) * 2, 'moving interference');
  assert.ok(rms(left.map((sample, i) => sample-right[i]), .2, 1.9) > .05);
  assert.ok(left.every(value => Math.abs(value) < .8 && Number.isFinite(value)));
  for (let i = Math.round(2.06 * sampleRate); i < left.length; i++) {
    assert.equal(left[i], Math.fround(source(i / sampleRate)));
  }
});
function rms(signal, from = 0, to = signal.length / sampleRate) {
  const chunk = signal.subarray(Math.round(from * sampleRate), Math.round(to * sampleRate));
  return Math.sqrt(chunk.reduce((sum, sample) => sum + sample * sample, 0) / chunk.length);
}

test('texture rack bypass is sample-exact on both channels', () => {
  const source = (time, ch) => tone(ch ? 720 : 220, time);
  const out = render(.25, source, () => ({}));
  for (let ch = 0; ch < 2; ch++) {
    assert.deepEqual(out[ch], Float32Array.from(out[ch], (_, i) => source(i / sampleRate, ch)));
  }
});

test('Live Cloud sweeps the full dial at either trim limit and releases to exact dry audio', () => {
  const source = (time, ch) => (Math.round(time * sampleRate) % 17 - 8) * (ch ? .01 : -.01);
  for (const [size, density, spread] of [[.015, 2, 0], [.5, 48, 1]]) {
    const out = render(2.4, source, t => ({
      cloudMacro: [1], cloud: [t < 2 ? Math.min(1, t) : 0],
      cloudSize: [size], cloudDensity: [density], cloudSpray: [spread],
    }));
    for (const [ch, channel] of out.entries()) {
      assert.ok(channel.every(sample => Math.abs(sample) < 1));
      assert.ok(rms(channel, 1.6, 2) > .005);
      for (let i = Math.round(2.01 * sampleRate); i < channel.length; i++) {
        assert.equal(channel[i], Math.fround(source(i / sampleRate, ch)));
      }
    }
  }
});

test('Live Cloud chops sixteenths at the session tempo', () => {
  for (const beat of [.4, .625]) {
    const [out] = render(1.6, () => .1, () => ({
      cloudMacro: [1], cloud: [.4], cloudBeat: [beat],
    }));
    const step = beat / 4;
    for (let i = 4; i < 10; i++) {
      const open = rms(out, (i + .1) * step, (i + .4) * step);
      const gap = rms(out, (i + .7) * step, (i + .86) * step);
      assert.ok(open > .04 && gap < open * .35);
    }
  }
});

test('Live Cloud holds a recent attack from bypass, ignores new input and releases below the latch', () => {
  const controls = t => ({cloudMacro: [1], cloud: [t < .6 ? 0 : t < .9 ? 1 : t < 2.4 ? .88 : .84]});
  const attack = t => t < .04 ? tone(330, t) : 0;
  const [silence] = render(3, attack, controls);
  const [signal] = render(3, t => t > 1 ? tone(610, t) : attack(t), controls);
  assert.ok(rms(silence, 1, 2.4) > .005);
  assert.deepEqual(silence.subarray(0, 2.4 * sampleRate), signal.subarray(0, 2.4 * sampleRate));
  assert.ok(rms(signal, 2.6, 3) > .01);
});

test('Live Cloud waits for sound, forgets only the replaced source and captures again', () => {
  const [out] = render(3.2, t => (t > .4 && t < .7) || (t > 2 && t < 2.3) ? tone(210, t) : 0,
    t => ({cloudMacro: [1], cloud: [1], cloudSource: [t < 1.5 ? 7 : 9]}));
  assert.equal(rms(out, 0, .39), 0);
  assert.ok(rms(out, 1, 1.5) > .05);
  assert.equal(rms(out, 1.55, 1.99), 0);
  assert.ok(rms(out, 2.6, 3.2) > .05);
});

test('upper Live Cloud travel reads both ways at multiple speeds even when the input disconnects', () => {
  const unit = new processors['antipode-texture']();
  const block = new Float32Array(128).fill(.05);
  const out = [new Float32Array(128), new Float32Array(128)];
  const params = {clockOffset: [0], phaser: [0], filter: [0], flanger: [0], cloudMacro: [1], cloud: [1]};
  const rates = new Set();
  for (let tick = 0; tick < 800; tick++) {
    globalThis.currentTime = tick * block.length / sampleRate;
    unit.process([tick < 200 ? [block, block] : []], [out], params);
    if (tick >= 400) {
      for (const grain of unit.grains) if (grain.left) rates.add(Math.round(grain.rate));
    }
  }
  assert.ok(Math.max(...rates) >= 2 && Math.min(...rates) <= -2);
  assert.ok(rms(out[0]) > .01);
});

test('only Morph reads the second worklet input and never mixes it directly', () => {
  const Texture = processors['antipode-texture'];
  const processor = new Texture({processorOptions: {liveBeat: .5}});
  const params = Object.fromEntries(Texture.parameterDescriptors.map(({name, defaultValue}) => [name, [defaultValue]]));
  const out = [new Float32Array(128), new Float32Array(128)];
  const probe = hz => Float32Array.from({length: 128}, (_, i) => tone(hz, i / sampleRate));
  const dry = probe(375), reference = probe(1500);
  for (let tick = 0; tick < 64; tick++) {
    globalThis.currentTime = tick * 128 / sampleRate;
    params.morph[0] = tick < 8 ? 0 : 1;
    const target = tick < 16 ? [] : [dry, dry];
    const source = tick < 40 ? [reference, reference] : [];
    processor.process([target, source], [out], params);
    if (tick < 16) assert.ok(out.every(channel => channel.every(x => x === 0)));
    if (tick >= 24 && tick < 40) assert.notDeepEqual(out[0], dry);
    if (tick >= 48) assert.deepEqual(out[0], dry);
  }
  assert.deepEqual(reference, probe(1500));
});

test('Live macros keep a locked source and shed all six histories on replacement', () => {
  const Texture = processors['antipode-texture'];
  const processor = new Texture({processorOptions:{liveBeat:.5}});
  const params = Object.fromEntries(Texture.parameterDescriptors.map(({name,defaultValue}) => [name,[defaultValue]]));
  for (const key of ['cloudMacro', 'cloud', 'morph', 'rift', 'gong', 'spectre', 'warp']) params[key][0] = 1;
  const out = [new Float32Array(128), new Float32Array(128)];
  const probe = Float32Array.from({length:128}, (_, i) => tone(375, i / sampleRate));
  let energy = 0;
  for (let tick = 0; tick < 1600; tick++) {
    globalThis.currentTime = tick * 128 / sampleRate;
    params.cloudSource[0] = tick < 1000 ? 8 : 9;
    processor.process([tick < 300 ? [probe, probe] : [], [probe, probe]], [out], params);
    if (tick >= 800 && tick < 1000) energy += rms(out[0]);
    if (tick >= 1010) assert.ok(out.every(channel => channel.every(v => v === 0)));
  }
  assert.ok(energy > 1, 'held audio continues until the actual source changes');
});

test('stereo phaser separates a centred sound and the resonant filter sweeps down', () => {
  const [left, right] = render(1, t => tone(620, t), () => ({phaser: [1]}));
  assert.ok(rms(left.map((value, i) => value - right[i])) > .04);
  for (const channel of [left, right]) assert.ok(channel.every(value => Number.isFinite(value) && Math.abs(value) < .65));
  const [filtered] = render(.6, t => tone(7000, t), t => ({filter: [Math.min(1, t * 3)]}));
  assert.ok(rms(filtered, .45, .6) < rms(filtered, .02, .08) * .02);
  const [resonance] = render(.48, t => tone(210, t), () => ({filter: [1]}));
  assert.ok(rms(resonance, .05, .13) > .48);
});

test('grain freeze waits through silence, holds the captured note, releases and recaptures', () => {
  const [frozen] = render(1.45,
    t => t >= .2 && t < .52 ? tone(300, t) : t >= .89 && t < 1.13 ? tone(600, t) : 0,
    t => ({freeze: [t < .67 || t >= .99 ? 1 : 0]}));
  assert.equal(rms(frozen, 0, .19), 0);
  assert.ok(rms(frozen, .54, .65) > .05);
  assert.equal(rms(frozen, .72, .85), 0);
  assert.ok(rms(frozen, 1.15, 1.44) > .05);
  function crossings(from, to) {
    let count = 0;
    for (let i = Math.round(from * sampleRate); i < Math.round(to * sampleRate); i++) {
      if (frozen[i - 1] <= 0 && frozen[i] > 0) count++;
    }
    return count / (to - from);
  }
  assert.ok(Math.abs(crossings(.54, .65) - 300) < 30);
  assert.ok(Math.abs(crossings(1.15, 1.44) - 600) < 30);
});

test('seeking into a sustained freeze restores the original grains in a silent part of the arrangement', () => {
  const audio = Float32Array.from({length: sampleRate / 2}, (_, i) => tone(312, i / sampleRate));
  const clip = {
    start: .12, duration: .5, offset: 0, fade: .006,
    buffer: {sampleRate, getChannelData: () => audio},
  };
  const seek = 1.28, onset = 0;
  const seed = freezeSeed([clip], onset, seek, sampleRate, 2, () => true);
  assert.ok(seed);
  const [continued] = render(.2, () => 0, () => ({freeze: [1]}), seed);
  const [fromStart] = render(1.48, t => {
    const dt = t - clip.start;
    return dt >= 0 && dt < clip.duration
      ? tone(312, dt) * Math.min(1, dt / clip.fade, (clip.duration - dt) / clip.fade) : 0;
  }, () => ({freeze: [1]}));
  const at = Math.round(seek * sampleRate);
  assert.ok(rms(continued) > .12);
  assert.ok(rms(continued.map((sample, i) => sample - fromStart[at + i])) < .00001);
  assert.equal(freezeSeed([clip], .9, seek, sampleRate, 2, () => false), undefined);
});

test('continuous granular cloud spreads a mono signal, sustains history across gaps and returns to sample-exact bypass', () => {
  const source = t => (t < 1.0 || t >= 1.5) ? tone(440, t) : 0;
  const [left, right] = render(2.2, source, t => ({
    cloud: [t >= .2 && t < 1.8 ? 1 : 0],
    cloudSize: [.24],
    cloudDensity: [28],
    cloudSpray: [.6],
    cloudJitter: [1.5],
  }));
  assert.ok(rms(left, .35, .95) > .08, 'cloud audible during input');
  assert.ok(rms(left, 1.05, 1.35) > .04, 'cloud spray sustains grains across input silence');
  assert.ok(rms(left.map((sample, i) => sample - right[i]), .35, 1.4) > .04, 'stereo spread');
  for (const channel of [left, right]) {
    assert.ok(channel.every(value => Number.isFinite(value) && Math.abs(value) < 1));
  }
  for (let i = Math.round(1.85 * sampleRate); i < left.length; i++) {
    assert.equal(left[i], Math.fround(source(i / sampleRate)));
  }
});
