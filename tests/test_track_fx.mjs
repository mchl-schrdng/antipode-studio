import assert from 'node:assert/strict';
import test from 'node:test';
import { effectAt, effectDefault, StudioAudio } from '../web/audio.js';

test('lanes blend from the static value, respect a point at zero and hold the final point', () => {
  const fx = { pitch: -2, automation: { pitch: [{ beat: 4, value: 6 }, { beat: 6, value: -2 }] } };
  assert.deepEqual([0, 2, 4, 5, 12].map(beat => effectAt(fx, 'pitch', beat)), [-2, 2, 6, 2, -2]);
  fx.automation.pitch.unshift({ beat: 0, value: 4 });
  assert.equal(effectAt(fx, 'pitch', 0), 4);
  assert.equal(effectAt(undefined, 'space', 3), 0);
  assert.equal(effectDefault('volume'), 1);
  assert.equal(effectAt(undefined, 'volume', 3), 1);
  const volFx = { automation: { volume: [{ beat: 4, value: 0 }, { beat: 8, value: 1 }] } };
  assert.deepEqual([0, 2, 4, 6, 12].map(beat => effectAt(volFx, 'volume', beat)), [1, 0.5, 0, 0.5, 1]);
});

test('streaming pitch preserves length, bypass samples and octave directions', async () => {
  globalThis.sampleRate = 48000;
  let Processor;
  globalThis.registerProcessor = (_, ctor) => { Processor = ctor; };
  globalThis.AudioWorkletProcessor = class { port = {}; };
  await import('../web/pitch.js');
  const seconds = 1, hz = 220, frames = seconds * sampleRate;
  for (const pitch of [0, 12, -12]) {
    const processor = new Processor({ outputChannelCount: [1] });
    const result = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame += 128) {
      const input = Float32Array.from({length: Math.min(frames - frame, 128)}, (_, i) => .5 * Math.sin(2 * Math.PI * (frame + i) * hz / sampleRate));
      const output = result.subarray(frame, frame + input.length);
      processor.process([[input]], [[output]], { semitones: [pitch] });
      if (pitch === 0) assert.deepEqual(output, input);
    }
    let crossings = 0;
    for (let i = frames / 2; i < frames; i++) if (result[i - 1] <= 0 && result[i] > 0) crossings++;
    assert.ok(Math.abs(crossings * 2 - hz * 2 ** (pitch / 12)) < 4, String(crossings));
  }
  const inserted = new Processor({outputChannelCount: [1], processorOptions: {liveInsertion: true}});
  const samples = new Float32Array(24000);
  for (let at = 0; at < samples.length; at += 128) {
    const out = samples.subarray(at, at + 128);
    const dry = Float32Array.from(out, (_, i) => .5 * Math.cos(2 * Math.PI * hz * (at + i) / sampleRate));
    inserted.process([[dry]], [[out]], {semitones: [12]});
    if (at + out.length < .06 * sampleRate) assert.deepEqual(out, dry, 'no drop when pitch is inserted on a sounding track');
  }
  const late = samples.subarray(12000);
  assert.ok(Math.abs(late.filter((value, i) => i && late[i - 1] <= 0 && value > 0).length / .25 - 440) < 6);
});

test('non-looping tails stop on the audio clock even if UI cleanup runs late', t => {
  const audio = new StudioAudio();
  t.after(() => audio.stop());
  const calls = [];
  const node = () => ({connect: to => to, disconnect() {}});
  const gain = {
    setValueAtTime: (...args) => calls.push(['set', ...args]),
    cancelScheduledValues: (...args) => calls.push(['cancel', ...args]),
    linearRampToValueAtTime: (...args) => calls.push(['ramp', ...args]),
  };
  audio.context = {currentTime: 1, createGain: () => ({...node(), gain}), createWaveShaper: node, destination: node()};
  const project = {bpm: 120, bars: 1, tracks: []};
  audio.play(project, new Map(), .5);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), ['set', 0]);
  assert.ok(Math.abs(calls[0][2] - 2.53) < 1e-12);
  audio.context.currentTime = 3;
  audio.stop();
  assert.equal(calls.length, 1, 'delayed cleanup must keep the master silent');
  audio.play(project, new Map(), .5, true);
  assert.equal(calls.length, 1, 'loop repeats stay audible across the end');
  audio.stop();
  assert.deepEqual(calls.at(-1), ['ramp', 0, 3.006]);
});
