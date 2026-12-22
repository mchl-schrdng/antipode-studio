import test from 'node:test';
import assert from 'node:assert/strict';
import {StudioAudio} from '../web/audio.js';
import {createSet, resetChannel} from '../web/live/set.mjs';
import {SongMixer} from '../web/live/song-audio.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≠ ' + b);

class Param {
  events = [];
  constructor(value = 0) { this.value = value; }
  setValueAtTime(value, at) { this.value = value; this.events.push(['set', value, at]); }
  linearRampToValueAtTime(value, at) { this.value = value; this.events.push(['ramp', value, at]); }
  setTargetAtTime(value, at) { this.value = value; this.events.push(['target', value, at]); }
  cancelScheduledValues(at) { this.events = this.events.filter(event => event[2] < at); }
  cancelAndHoldAtTime(at) { this.cancelScheduledValues(at); }
}

class Node {
  outputs = new Set();
  constructor(context, fields) { this.context = context; Object.assign(this, fields); }
  connect(node) { this.outputs.add(node); return node; }
  disconnect(node) { if (node) this.outputs.delete(node); else this.outputs.clear(); }
}

class Context {
  sampleRate = 48000;
  currentTime = 0;
  state = 'running';
  destination = new Node(this);
  audioWorklet = {addModule: async () => {}};
  sources = [];
  createGain() { return new Node(this, {gain: new Param(1)}); }
  createAnalyser() { return new Node(this, {getFloatTimeDomainData(array) { array.fill(this.sample ?? 0); }}); }
  createBiquadFilter() { return new Node(this, {frequency: new Param(), gain: new Param(), Q: new Param()}); }
  createStereoPanner() { return new Node(this, {pan: new Param()}); }
  createWaveShaper() { return this.limiter = new Node(this); }
  createDelay() { return new Node(this, {delayTime: new Param()}); }
  createConvolver() { return new Node(this); }
  createBuffer(numberOfChannels, length, sampleRate) {
    const data = Array.from({length: numberOfChannels}, () => new Float32Array(length));
    return {numberOfChannels, length, sampleRate, getChannelData: ch => data[ch]};
  }
  createBufferSource() {
    const source = new Node(this, {
      start(at, offset, length) { Object.assign(this, {at, offset, length}); },
      stop(end) { this.end = end; },
    });
    this.sources.push(source);
    return source;
  }
}

async function setup(t, count = 1, bpm = 120, worklets = true) {
  t.mock.timers.enable({apis: ['setInterval', 'setTimeout']});
  const original = globalThis.AudioWorkletNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  globalThis.AudioWorkletNode = class extends Node {
    parameters = new Map(['freeze', 'semitones', 'filter', 'phaser', 'flanger', 'cloud',
      'cloudSize', 'cloudDensity', 'cloudSpray', 'cloudJitter', 'clockOffset'].map(key => [key, new Param()]));
    port = {postMessage: value => { this.lastMessage = value; }};
  };
  const audio = new StudioAudio(), context = audio.context = new Context();
  if (!worklets) context.audioWorklet = undefined;
  const project = {bars: 8, bpm, tracks: Array.from({length: count}, (_, i) => ({
    id: 't' + i, name: 'Track ' + i, gainDb: -6, pan: -.25, cutoff: 8000, offset: .1, starts: [0], loopBars: 8,
    fx: {volume: .4, automation: {volume: [{beat: 16, value: .8}]}},
  }))};
  const source = context.createBuffer(1, context.sampleRate * 18, context.sampleRate);
  const buffers = new Map(project.tracks.map(track => [track.id, source]));
  const set = createSet(project);
  const ends = [];
  const mixer = new SongMixer({audio, project, buffers, set, onEnded: end => ends.push(end)});
  t.after(() => mixer.dispose());
  await mixer.prepare();
  function tick(time) {
    context.currentTime = time;
    t.mock.timers.tick(100);
  }
  return {audio, context, mixer, project, set, tick, ends};
}

test('24 authoring lanes remain independent, through groups, solo, live effects and reset', async t => {
  const {mixer, project, context, set} = await setup(t, 24);
  const track = set.tracks[23], group = set.groups[7];
  track.group = 7;
  project.tracks[23].muted = track.mute = true;
  const before = structuredClone(project);
  mixer.play(2);
  assert.equal(context.sources.length, 24);
  const {mix, strips, level} = mixer.session;
  const source = mix.tracks.get(track.id), channel = strips.get(track), bus = strips.get(group);
  near(source.gain.gain.value, 10 ** (-6 / 20));
  near(source.volumeGain.gain.events[0][1], .5);
  assert.deepEqual([...source.volumeGain.outputs], [channel.input]);
  assert.deepEqual([...channel.send.outputs], [bus.input]);
  assert.deepEqual([...bus.send.outputs], [level]);
  assert.equal(channel.nodes.volumeGain.gain.value, 0);
  assert.equal(channel.nodes.filter.frequency.value, context.sampleRate / 2);
  assert.equal(channel.input.frequency.value, 0);
  assert.equal(channel.nodes.gain.gain.value, 1);
  assert.equal(bus.nodes.gain.gain.value, 1);
  assert.equal(channel.nodes.texture, undefined);
  track.mute = false;
  track.solo = true;
  mixer.touch(track);
  assert.equal(channel.nodes.volumeGain.gain.value, 1);
  assert.equal(strips.get(set.tracks[0]).nodes.volumeGain.gain.value, 0);
  assert.equal(bus.nodes.volumeGain.gain.value, 1);
  Object.assign(track.params, {level: 100, pitch: 75, highpass: 50, eqMid: 75, pan: 0,
    filter: 70, freeze: 80, space: 20, cloud: 50, phaser: 10, flanger: 40, grain: 60,
    resonator: 45, delay: 50, dub: 25});
  mixer.touch(track);
  near(channel.nodes.gain.gain.value, 10 ** (.15));
  assert.equal(channel.nodes.pan.pan.value, -1);
  near(channel.controls.eqMid.value, 6);
  near(channel.controls.highpass.value, 200);
  assert.deepEqual(Object.fromEntries(Object.entries(channel.nodes.fxParams).map(([k, p]) => [k, p.value])),
    {volume: 1, pitch: 6, freeze: .8, space: .2, cloud: .5, phaser: .1, flanger: .4, filter: .6,
      resonator: .45, delay: .5, dub: .25});
  near(channel.nodes.echo.delayTime.value, .375);
  assert.equal(source.pan.pan.value, -.25);
  assert.equal(source.filter.frequency.value, 8000);
  assert.equal(source.volumeGain.gain.events.length, 2);
  group.params.pitch = 25;
  mixer.touch(group);
  assert.equal(bus.nodes.fxParams.pitch.value, -6);
  assert.equal(channel.nodes.fxParams.pitch.value, 6);
  const old = channel.send;
  track.group = null;
  resetChannel(track);
  mixer.sync();
  assert.equal(old.gain.value, 0);
  assert.deepEqual([...channel.send.outputs], [level]);
  assert.equal(channel.nodes.fxParams.freeze.value, 0);
  assert.equal(strips.get(set.tracks[0]).nodes.volumeGain.gain.value, 1);
  assert.equal(context.sources.length, 24, 'a routing or gesture change never starts the song again');
  assert.deepEqual(project, before);
  mixer.stop(true);
  assert.equal(channel.nodes.hold.lastMessage, 'stop');
  assert.equal(channel.nodes.texture.lastMessage, 'stop');
  assert.equal(bus.nodes.pitch.lastMessage, 'stop');
  assert.equal(channel.nodes.feedback.outputs.size, 0);
  assert.equal(channel.nodes.dubFeedback.outputs.size, 0);
});

test('loop includes its lead-in, clips crossing both boundaries and interpolated automation', async t => {
  const {mixer, context, tick, ends} = await setup(t);
  mixer.setLoop({start: 2, end: 4});
  const at = mixer.play(0);
  const [intro] = context.sources;
  near(intro.at, at);
  near(intro.offset, .1);
  near(intro.length, 4);
  tick(at + 3.8);
  const repeat = context.sources[1];
  near(repeat.at, at + 4);
  near(repeat.offset, 2.1);
  near(repeat.length, 2);
  const lane = mixer.session.mix.tracks.get('t0').fxParams.volume;
  const [[, first, firstTime], [, last, lastTime]] = lane.events.slice(-2);
  near(first, .5);
  near(firstTime, at + 4);
  near(last, .6);
  near(lastTime, at + 6);
  tick(at + 5.2);
  near(context.sources[2].at, at + 6);
  near(mixer.position(), 3.2);
  const recorder = mixer.recorder;
  mixer.setLoop(null);
  const continuation = context.sources.at(-1);
  near(continuation.offset, 3.3 + continuation.at - context.currentTime);
  near(continuation.at + continuation.length, at + 18);
  near(context.sources[2].end, continuation.at);
  tick(at + 7);
  near(mixer.position(), 5);
  assert.equal(mixer.recorder, recorder);
  tick(at + 19);
  assert.equal(ends.length, 1);
  near(ends[0], at + 18);
  near(mixer.position(), 16);
  assert.equal(mixer.session, null);
});

test('seek preserves offset, reverse slices, exact grid timing and current live settings', async t => {
  const {mixer, context, project, set, tick} = await setup(t);
  const track = project.tracks[0];
  Object.assign(track, {reverse: true, starts: [0, 2, 4], loopBars: 2});
  set.tracks[0].params.space = 25;
  const at = mixer.play();
  tick(at + 3);
  near(context.sources[1].at, at + 4);
  mixer.seek(9);
  const source = context.sources.at(-1);
  near(source.offset, 18 - 4 - .1 + 1);
  near(source.length, 3);
  near(context.sources[1].end, source.at);
  tick(source.at + 1);
  near(mixer.position(), 10);
  near(mixer.session.strips.get(set.tracks[0]).nodes.fxParams.space.value, .25);
  assert.throws(() => mixer.setLoop({start: 4, end: 4}));
  assert.throws(() => mixer.setLoop({start: NaN, end: 8}));
  const stopped = mixer.stop();
  assert.ok(stopped > context.currentTime);
  tick(stopped + 1);
  near(mixer.position(), 10);
});

test('recording and meters are post-limiter and independent of listening volume, panic is synchronous', async t => {
  const {mixer, audio, context, set, tick, ends} = await setup(t);
  const at = mixer.play();
  const {gate, strips} = mixer.session;
  assert.ok(context.limiter.outputs.has(gate) && gate.outputs.has(mixer.recorder.master));
  assert.ok(mixer.recorder.master.outputs.has(mixer.listen) && mixer.listen.outputs.has(audio.liveBus()));
  mixer.monitorAt(0);
  assert.equal(mixer.listen.gain.value, 0);
  mixer.output.sample = -.4;
  strips.get(set.tracks[0]).output.sample = -.2;
  strips.get(set.groups[0]).output.sample = .3;
  near(mixer.peak(), .4);
  near(mixer.peak(set.tracks[0]), .2);
  assert.ok(Math.abs(mixer.peak(set.groups[0]) - .3) < 1e-6);
  tick(at + 1);
  near(mixer.stop(true), context.currentTime);
  assert.equal(gate.gain.value, 0);
  assert.equal(gate.outputs.size, 0);
  assert.equal(mixer.peak(), 0);
  tick(at + 20);
  assert.deepEqual(ends, []);
});

test('fractional bar lengths stay on the original grid over repeated passages', async t => {
  const {mixer, project, context, tick} = await setup(t, 1, 137);
  const bar = 240 / project.bpm;
  Object.assign(project.tracks[0], {loopBars: 1, starts: [0,1,2,3,4,5,6,7]});
  mixer.setLoop({start: bar, end: 5 * bar});
  const at = mixer.play(bar);
  for (let i = 1; i < 180; i++) tick(at + .87 * i);
  assert.ok(context.sources.length > 80);
  context.sources.forEach((source, i) => {
    near(source.at, at + i * bar);
    near(source.offset, .1);
    assert.ok(Math.abs(source.length - bar) < 1 / context.sampleRate);
  });
});

test('unavailable processors fail cleanly and a corrected mix can resume at the same cursor', async t => {
  const {mixer, set, context} = await setup(t, 1, 120, false);
  mixer.seek(4);
  set.tracks[0].params.pitch = 60;
  assert.throws(() => mixer.play(4), /Pitch/);
  assert.equal(mixer.session, null);
  assert.equal(mixer.position(), 4);
  assert.equal(context.sources.length, 0);
  resetChannel(set.tracks[0]);
  mixer.play(mixer.position());
  near(context.sources[0].offset, 4.1);
});
