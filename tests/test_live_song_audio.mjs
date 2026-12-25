import test from 'node:test';
import assert from 'node:assert/strict';
import {StudioAudio} from '../web/audio.js';
import {createSet, resetChannel} from '../web/live/set.mjs';
import {Mixer} from '../web/live/audio.mjs';
import {Session, cutoffHz, defaults} from '../web/live/session.mjs';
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
  constructor(context, fields) { this.context = context; context.nodes.push(this); Object.assign(this, fields); }
  connect(node, output = 0, input = 0) {
    if (input) {
      assert.equal(output, 0);
      assert.equal(input, 1);
      assert.equal(node.numberOfInputs, 2);
      assert.equal(node.sidechain, undefined);
      node.sidechain = this;
    }
    this.outputs.add(node);
    return node;
  }
  disconnect(node) {
    if (node?.sidechain === this) delete node.sidechain;
    if (node) this.outputs.delete(node);
    else this.outputs.clear();
  }
}

class Context {
  nodes = [];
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
  createConvolver() { return new Node(this, {name: 'room'}); }
  createBuffer(numberOfChannels, length, sampleRate) {
    const data = Array.from({length: numberOfChannels}, () => new Float32Array(length));
    return {numberOfChannels, length, sampleRate, getChannelData: ch => data[ch]};
  }
  createBufferSource() {
    const source = new Node(this, {
      playbackRate: new Param(1),
      start(at, offset, length) { Object.assign(this, {at, offset, length}); },
      stop(end) { this.end = end; },
    });
    this.sources.push(source);
    return source;
  }
}

function studio(t, worklets) {
  t.mock.timers.enable({apis: ['setInterval', 'setTimeout']});
  const original = globalThis.AudioWorkletNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  globalThis.AudioWorkletNode = class extends Node {
    constructor(context, name, {processorOptions, numberOfInputs} = {}) {
      super(context, {name, processorOptions, numberOfInputs});
    }
    parameters = new Map(['freeze', 'semitones', 'filter', 'phaser', 'flanger', 'cloud',
      'cloudSize', 'cloudDensity', 'cloudSpray', 'cloudJitter', 'cloudMacro', 'cloudBeat',
      'cloudSource', 'clockOffset', 'morph', 'rift', 'gong', 'spectre', 'warp', 'warpOrigin']
      .map(key => [key, new Param(key === 'cloudBeat' ? .5 : 0)]));
    port = {postMessage: value => { this.lastMessage = value; }};
  };
  const audio = new StudioAudio(), context = audio.context = new Context();
  if (!worklets) context.audioWorklet = undefined;
  return audio;
}

async function setup(t, count = 1, bpm = 120, worklets = true) {
  const audio = studio(t, worklets), {context} = audio;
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

test('dry Live strips keep prehistory for occupied Song tracks and buses only', async t => {
  const {mixer, project, set, context} = await setup(t, 3, 128);
  const [track, empty, other] = set.tracks;
  track.group = 0;
  project.tracks[1].starts = [];
  mixer.play();
  const {strips, mix} = mixer.session;
  const texture = channel => strips.get(channel).nodes.texture;
  assert.equal(context.nodes.filter(n => n.name === 'antipode-texture').length, 3);
  assert.equal(texture(empty), undefined);
  assert.equal(texture(set.groups[1]), undefined);
  assert.equal(mix.tracks.get(track.id).texture, undefined);
  const original = texture(track);
  assert.equal(original.numberOfInputs, 1, 'no reference on short sets');
  track.params.morph = 100;
  mixer.touch(track);
  near(original.parameters.get('morph').value, 0);
  for (const channel of [track, other, set.groups[0]]) {
    const {parameters} = texture(channel);
    near(texture(channel).processorOptions.liveBeat, 60 / 128);
    near(parameters.get('warpOrigin').value, mixer.session.when);
    near(parameters.get('spectre').value, 0);
    near(parameters.get('warp').value, 0);
    near(parameters.get('cloud').value, 0);
    near(parameters.get('cloudBeat').value, 60 / 128);
    near(parameters.get('cloudSource').value, 0);
  }
  track.params.cloud = 100;
  mixer.touch(track);
  assert.equal(texture(track), original);
  near(original.parameters.get('cloud').value, 1);
  track.group = 1;
  mixer.touch(track);
  near(texture(set.groups[1]).parameters.get('cloudBeat').value, 60 / 128);
  assert.equal(context.sources.length, 2);
});

test('Morph taps absolute track or group 8 pre-fader and cannot feed back into its source', async t => {
  const {mixer, set} = await setup(t, 16);
  const track = set.tracks[15], source = set.tracks[7];
  const group = set.groups[0], groupSource = set.groups[7];
  track.group = 0;
  source.group = 7;
  for (const channel of [track, source, group, groupSource]) channel.params.morph = 88;
  mixer.play();
  const {strips} = mixer.session;
  const texture = channel => strips.get(channel).nodes.texture;
  for (const [channel, reference] of [[track, source], [group, groupSource]]) {
    assert.equal(texture(channel).sidechain, strips.get(reference).input);
    assert.equal(texture(channel).sidechain.gain.value, 1, 'tap precedes Live Low cut');
    assert.equal(texture(reference).numberOfInputs, 1);
    near(texture(channel).parameters.get('morph').value, .88);
    near(texture(reference).parameters.get('morph').value, 0);
  }
  groupSource.mute = true;
  mixer.touch(groupSource);
  near(strips.get(groupSource).nodes.volumeGain.gain.value, 0);
  near(strips.get(source).nodes.volumeGain.gain.value, 1);
  source.params.level = 0;
  source.mute = true;
  track.group = 7;
  mixer.sync();
  near(strips.get(source).nodes.volumeGain.gain.value, 0);
  mixer.seek(2);
  assert.equal(texture(track).sidechain, strips.get(source).input);
  assert.equal(texture(group).sidechain, strips.get(groupSource).input);
  mixer.stop(true);
  for (const {nodes} of strips.values()) assert.equal(nodes.texture?.sidechain, undefined);
});

test('regrouping invalidates held Cloud only on the buses whose sources changed', async t => {
  const {mixer, set} = await setup(t, 3);
  const [a, b, c] = set.tracks, [first, second, third] = set.groups;
  for (const [i, track] of set.tracks.entries()) {
    track.group = i;
    set.groups[i].params.cloud = 100;
  }
  mixer.play();
  const revision = channel => mixer.session.strips.get(channel).nodes.texture.parameters.get('cloudSource').value;
  const revisions = () => [first, second, third, a, b, c].map(revision);
  assert.deepEqual(revisions(), [0, 0, 0, 0, 0, 0]);
  a.group = 1;
  mixer.touch(a);
  assert.deepEqual(revisions(), [1, 1, 0, 0, 0, 0], 'the empty bus releases its hold');
  assert.equal(first.params.cloud, 100);
  b.mute = true;
  mixer.touch(b);
  second.solo = true;
  mixer.touch(second);
  assert.deepEqual(revisions(), [1, 1, 0, 0, 0, 0], 'mute and solo preserve the capture');
  a.group = b.group = null;
  mixer.sync();
  assert.deepEqual(revisions(), [1, 2, 0, 0, 0, 0], 'one revision per bus per routing change');
});

test('Cloud stays linear on the timeline and old blends while Live groups use the macro', async t => {
  const {mixer, project, set} = await setup(t, 1, 128);
  const [track] = set.tracks, [group] = set.groups;
  track.group = 0;
  Object.assign(track.params, {cloud: 60, cloudLegacy: true});
  group.params.cloud = 37;
  project.tracks[0].fx.cloud = .45;
  mixer.play();
  const {strips, mix} = mixer.session;
  const macro = nodes => nodes.texture.parameters.get('cloudMacro').value;
  near(macro(mix.tracks.get(track.id)), 0);
  assert.equal(mix.tracks.get(track.id).texture.processorOptions.liveBeat, 0);
  assert.equal(mix.tracks.get(track.id).texture.numberOfInputs, 1);
  for (const key of ['morph','rift','gong','spectre','warp']) {
    assert.equal(mix.tracks.get(track.id).fxParams[key], undefined);
  }
  near(mix.tracks.get(track.id).texture.parameters.get('cloudBeat').value, .5);
  near(macro(strips.get(track).nodes), 0);
  near(macro(strips.get(group).nodes), 1);
  resetChannel(track);
  mixer.touch(track);
  track.params.cloud = 70;
  mixer.touch(track);
  near(macro(strips.get(track).nodes), 1);
});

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
  assert.equal(channel.nodes.texture.parameters.get('cloud').value, 0);
  track.mute = false;
  track.solo = true;
  mixer.touch(track);
  assert.equal(channel.nodes.volumeGain.gain.value, 1);
  assert.equal(strips.get(set.tracks[0]).nodes.volumeGain.gain.value, 0);
  assert.equal(bus.nodes.volumeGain.gain.value, 1);
  Object.assign(track.params, {level: 100, pitch: 75, highpass: 50, eqMid: 75, pan: 0,
    filter: 70, freeze: 80, space: 20, cloud: 50, phaser: 10, flanger: 40, grain: 60,
    resonator: 45, delay: 50, dub: 25, morph: 49, rift: 11, gong: 77, spectre: 64, warp: 80});
  mixer.touch(track);
  near(channel.nodes.gain.gain.value, 10 ** (.15));
  assert.equal(channel.nodes.pan.pan.value, -1);
  near(channel.controls.eqMid.value, 6);
  near(channel.controls.highpass.value, 200);
  assert.deepEqual(Object.fromEntries(Object.entries(channel.nodes.fxParams).map(([k, p]) => [k, p.value])),
    {volume: 1, pitch: 6, freeze: .8, space: .2, cloud: .5, phaser: .1, flanger: .4, filter: .6,
      resonator: .45, delay: .5, dub: .25, morph: .49, rift: .11, gong: .77, spectre: .64, warp: .8});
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
  for (const key of ['freeze','morph','rift','gong','spectre','warp']) {
    assert.equal(channel.nodes.fxParams[key].value, 0);
  }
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

async function sceneSetup(t, automatic, worklets = true, bpm = 120) {
  const audio = studio(t, worklets), {context} = audio;
  const clip = {gainDb: 0, bars: 2, buffer: {duration: 4}};
  const slots = automatic ? [100,0,0,0,0,0,0,0] : [1,0,0,4,0,6,0,0];
  const clips = {neb100: clip, neb01: clip, neb01b: clip, neb04: clip, neb06: clip};
  const bank = {automatic, bpm, clips, scenes: [{slots}]};
  const session = new Session(bank.bpm, bank);
  const mixer = new Mixer(bank, null, audio);
  t.after(() => mixer.dispose());
  await mixer.prepare();
  return {context, mixer, session};
}

// Follow the dry channel to its first split (the meter and post-fader sends).
function scenePath(channel) {
  const path = [];
  let node = channel.a;
  while (node.outputs.size === 1) {
    [node] = node.outputs;
    assert.ok(!path.includes(node), 'unexpected loop before the fader');
    path.push(node);
  }
  assert.ok([...node.outputs].some(n => n.getFloatTimeDomainData));
  return path;
}

test('scene inserts preserve the playing loop, single room and Dub sends, and release Freeze exactly', async t => {
  const {context, mixer, session} = await sceneSetup(t, true, true, 128);
  const base = {...session.controls[0], filter: 72, gesture: 50, space: 25};
  session.controls[0] = base;
  mixer.begin(session, 1);
  const {channels, space} = mixer.live;
  const path = scenePath(channels[0]);
  const [tone] = path, fader = path.at(-1);
  const send = [...fader.outputs].flatMap(n => [...n.outputs]).find(n => n.outputs.has(space));
  const dub = [...fader.outputs].find(n => [...n.outputs].some(next => next.frequency?.value === 280));
  near(tone.frequency.value, cutoffHz(72));
  near(send.gain.value, .67 * .25);
  near(dub.gain.value, .68 * .5);
  const textures = context.nodes.filter(n => n.name === 'antipode-texture');
  assert.equal(textures.length, 1);
  assert.ok(path.includes(textures[0]));
  near(textures[0].parameters.get('cloudBeat').value, 60 / 128);
  near(textures[0].processorOptions.liveBeat, 60 / 128);
  near(textures[0].parameters.get('warpOrigin').value, 1);
  near(textures[0].parameters.get('cloud').value, 0);
  near(path.find(n => n.type === 'highpass').frequency.value, 0);
  near(path.find(n => n !== tone && n.type === 'lowpass').frequency.value, context.sampleRate / 2);
  near(path.find(n => n.pan).pan.value, 0);
  assert.ok(path.filter(n => n.gain).every(n => n.gain.value === (n.type ? 0 : 1)));
  context.currentTime = 2;
  const fx = {...base, highpass: 50, q: 50, eqMid: 75, pitch: 75, pan: 0, freeze: 80, cloud: 50,
    grain: 30, flanger: 70, phaser: 20, resonator: 40, delay: 50, delayBeats: 60, dub: 90,
    morph: 25, rift: 44, gong: 93, spectre: 55, warp: 85};
  mixer.touch(0, fx);
  const [input] = tone.outputs;
  assert.equal(tone.outputs.size, 1);
  near(input.frequency.value, 200);
  near(tone.Q.value, 3);
  near(context.nodes.find(n => n.type === 'peaking').gain.value, 6);
  near(context.nodes.find(n => n.pan).pan.value, -1);
  assert.equal(context.nodes.filter(n => n.name === 'room').length, 1);
  assert.equal(context.nodes.filter(n => n.delayTime).length, 9); // Eight original Dub sends, one new delay.
  near(context.nodes.filter(n => n.delayTime).at(-1).delayTime.value, 60 / 128);
  const worklets = context.nodes.filter(n => n.parameters);
  const control = (name, key) => worklets.find(n => n.name === 'antipode-' + name).parameters.get(key);
  near(control('pitch', 'semitones').value, 6);
  near(control('texture', 'filter').value, .3);
  near(control('texture', 'cloud').value, .5);
  near(control('texture', 'cloudMacro').value, 1);
  const macros = ['morph', 'rift', 'gong', 'spectre', 'warp'];
  for (const key of macros) near(control('texture', key).value, fx[key] / 100);
  const freeze = control('hold', 'freeze');
  near(freeze.value, .8);
  const size = context.nodes.length;
  mixer.touch(0, {...fx, mute: true});
  near(fader.gain.value, 0);
  mixer.touch(0, base);
  assert.deepEqual(freeze.events.at(-1), ['ramp', 0, 2.012]);
  for (const key of macros) assert.deepEqual(control('texture', key).events.at(-1), ['ramp', 0, 2.012]);
  near(fader.gain.value, 1);
  near(tone.Q.value, -2.9);
  near(send.gain.value, .67 * .25);
  near(dub.gain.value, .68 * .5);
  assert.equal(context.nodes.length, size);
  assert.equal(context.sources.length, 1);
  mixer.stop(true);
  assert.ok(worklets.every(node => node.lastMessage === 'stop'));
});

test('scene Morph follows one locked pre-fader source across cancelled and committed recalls', async t => {
  const {mixer, session, context} = await sceneSetup(t, true);
  const slots = [100,0,0,0,0,0,0,101];
  const locked = slots.map((_, i) => i === 7);
  mixer.bank.clips.neb101 = mixer.bank.clips.neb100;
  Object.assign(session.controls[7], {level: 0, mute: true, morph: 100});
  session.controls[0].morph = 80;
  mixer.begin({...session, slots}, 1);
  const {channels, morphSource} = mixer.live;
  const recipients = () => [...morphSource.outputs];
  const [original] = recipients();
  assert.equal(recipients().length, 1);
  near(original.parameters.get('morph').value, .8);
  const tap = [...channels[7].a.outputs].find(n => n.outputs.has(morphSource));
  near(tap.gain.value, 1);
  const recall = {scene: 0, at: 3, controls: defaults(true), slots, locked};
  mixer.schedule(recall);
  assert.equal(recipients().length, 2);
  mixer.schedule(null);
  assert.deepEqual(recipients(), [original]);
  mixer.schedule(recall);
  context.currentTime = 3;
  mixer.commit();
  assert.equal(mixer.live.channels[7], channels[7]);
  assert.equal(recipients().length, 1);
  assert.notEqual(recipients()[0], original);
  assert.equal(original.sidechain, undefined);
  assert.deepEqual(tap.gain.events, []);
  const holdFirst = slots.map((_, i) => i === 0);
  mixer.schedule({...recall, at: 5, locked: holdFirst});
  assert.deepEqual(tap.gain.events.at(-1), ['ramp', 0, 5]);
  mixer.schedule(null);
  assert.deepEqual(tap.gain.events, []);
  mixer.stop(true);
  assert.equal(recipients().length, 0);
  assert.equal(tap.outputs.size, 0);
});

test('the original mix is scheduled dry, isolated from the outgoing fader and Freeze, and cancellable', async t => {
  const {context, mixer, session} = await sceneSetup(t, true);
  Object.assign(session.controls[0],{mute:true,level:0,freeze:80,filter:40,space:50,gesture:65});
  mixer.begin(session,1);
  session.start(1);
  const old = mixer.live;
  const hold = context.nodes.find(n => n.name === 'antipode-hold');
  const launch = () => {
    session.request(0,context.currentTime,true);
    mixer.schedule(session.pending);
  };
  context.currentTime = 1.2;
  launch();
  assert.deepEqual(old.mix.gain.events,[['set',1,2.988],['ramp',0,3]]);
  assert.equal(context.sources[1].at,3);
  assert.equal(mixer.live,old);
  assert.equal(hold.lastMessage,undefined);
  session.request(0,1.6);
  mixer.schedule(session.pending);
  assert.deepEqual(old.mix.gain.events,[]);
  assert.equal(context.sources[1].end,context.currentTime);
  assert.equal(context.sources[0].end,undefined);
  context.currentTime = 2;
  launch();
  mixer.touch(0,{...session.controls[0],level:10,filter:30});
  context.currentTime = 3;
  session.advance(3);
  mixer.commit();
  assert.notEqual(mixer.live,old);
  assert.equal(mixer.live.voices[0].at,3);
  assert.equal(context.sources[0].end,3);
  const path = scenePath(mixer.live.channels[0]);
  const [tone] = path, fader = path.at(-1);
  near(fader.gain.value,1);
  near(tone.frequency.value,cutoffHz(100));
  assert.equal(hold.lastMessage,'stop');
  assert.equal(old.mix.outputs.size,0);
  assert.equal(mixer.live.mix.outputs.size,1);
  launch();
  mixer.stop(true);
  assert.ok(context.sources.every(node => node.end !== undefined));
  assert.equal(context.sources.at(-1).end,3);
});

async function heldScene(t) {
  const {context, mixer, session} = await sceneSetup(t, true);
  const clip = mixer.bank.clips.neb100;
  for (const id of [106, 108, 114]) mixer.bank.clips['neb' + id] = {...clip};
  const slots = [108,0,0,0,0,0,106,0];
  const locked = slots.map((_, i) => i === 6);
  session.scenes.push({slots: [108,0,0,0,0,0,114,0]});
  const pending = {scene:1, at:3, slots, locked};
  // The held seventh strip has already crossed an earlier scene boundary.
  const playing = [100,0,0,0,0,0,106,0];
  mixer.begin({...session, slots:playing}, 1);
  context.currentTime = 1.5;
  return {context, mixer, session, pending};
}

test('ordinary launches change Cloud sources at the boundary, including silence, and cancel cleanly', async t => {
  const {context, mixer, session, pending} = await heldScene(t);
  const {channels} = mixer.live;
  const first = channels[0].cloudSource, held = channels[6].cloudSource;
  assert.equal(first.value, 100);
  assert.equal(held.value, 106);
  assert.deepEqual(first.events, []);
  assert.equal(channels[1].cloudSource, undefined);
  mixer.touch(0, {...session.controls[0], cloud: 100});
  mixer.schedule({...pending, slots: session.scenes[1].slots});
  assert.deepEqual(first.events, [['set', 108, 3]]);
  assert.deepEqual(held.events, [], 'lock overrides a different requested source');
  mixer.schedule(null);
  assert.deepEqual(first.events, []);
  const slots = [0,100,0,0,0,0,106,0];
  mixer.schedule({scene: 1, at: 5, slots});
  const incoming = channels[1].cloudSource;
  assert.deepEqual(first.events, [['set', 0, 5]]);
  assert.deepEqual(incoming.events, [['set', 100, 5]]);
  assert.deepEqual(held.events, [], 'unchanged slots keep their history without a lock');
  context.currentTime = 5;
  mixer.commit();
  mixer.schedule({scene: 1, at: 7, slots});
  assert.deepEqual(first.events, [['set', 0, 5]], 'a second empty slot does not flush again');
  assert.deepEqual(incoming.events, [['set', 100, 5]]);
});

test('a held strip retains its exact voice, Freeze and live knobs through recalls and release', async t => {
  const {context, mixer, session, pending} = await heldScene(t);
  const {channels, voices, space} = mixer.live;
  const [kick, held] = context.sources;
  assert.equal(held.buffer, mixer.bank.clips.neb106.buffer);
  mixer.touch(6, {...session.controls[6], freeze:60});
  const hold = scenePath(channels[6]).find(n => n.name === 'antipode-hold');
  mixer.touch(0, {...session.controls[0], freeze:90, mute:true});
  const outgoing = scenePath(channels[0]).find(n => n.name === 'antipode-hold');
  mixer.schedule({...pending, controls: defaults(true)});
  assert.equal(context.sources.length, 3);
  assert.equal(context.sources[2].at, 3);
  assert.equal(context.sources[2].buffer, mixer.bank.clips.neb108.buffer);
  mixer.touch(6, {...session.controls[6], freeze:80, filter:70});
  context.currentTime = 3;
  mixer.commit();
  assert.equal(mixer.live.space, space);
  assert.equal(mixer.live.voices[6], voices[6]);
  assert.equal(mixer.live.channels[6], channels[6]);
  assert.notEqual(mixer.live.channels[0], channels[0]);
  assert.equal(hold.lastMessage, undefined);
  assert.equal(outgoing.lastMessage, 'stop');
  assert.equal(held.end, undefined);
  assert.ok(kick.end >= 3);
  near(hold.parameters.get('freeze').value, .8);
  const [tone] = channels[6].a.outputs;
  near(tone.frequency.value, cutoffHz(70));
  mixer.touch(6, {...session.controls[6], freeze:20});
  near(hold.parameters.get('freeze').value, .2);
  mixer.schedule({at:5, scene:0, locked:pending.locked});
  context.currentTime = 5;
  mixer.commit();
  assert.equal(mixer.live.voices[6], voices[6]);
  assert.equal(held.end, undefined);
  mixer.schedule({scene:1, at:7});
  context.currentTime = 7;
  mixer.commit();
  assert.equal(mixer.live.voices[6].slot, 114);
  assert.ok(held.end >= 7);
  mixer.stop(true);
  assert.equal(hold.lastMessage, 'stop');
});

test('cancelling a partial recall clears only scheduled channels, including on panic', async t => {
  const {mixer, context, pending} = await heldScene(t);
  const {channels, voices} = mixer.live;
  const [kick, held] = context.sources;
  const controls = defaults(true);
  controls[0].freeze = 50;
  mixer.schedule({...pending,controls});
  const worklet = scenePath(mixer.live.nextChannels[0]).find(n => n.name === 'antipode-hold');
  const fader = scenePath(channels[0]).at(-1);
  const dry = [...fader.outputs].flatMap(n => [...n.outputs]).find(n => n.outputs.has(mixer.live.mix));
  assert.deepEqual(dry.gain.events,[['set',1,2.988],['ramp',0,3]]);
  mixer.schedule(null);
  assert.deepEqual(dry.gain.events,[]);
  assert.equal(worklet.lastMessage, 'stop');
  assert.equal(kick.end, undefined);
  assert.equal(held.end, undefined);
  assert.equal(context.sources[2].end, context.currentTime);
  assert.equal(mixer.live.channels, channels);
  assert.equal(mixer.live.voices, voices);
  mixer.schedule({...pending,controls});
  mixer.stop(true);
  assert.ok(context.sources.every(node => node.end === context.currentTime));
  assert.ok(context.nodes.filter(n => n.parameters).every(node => node.lastMessage === 'stop'));
});

test('prepared scenes keep crossfades and shelves, with independent Dub only outside the echo channel', async t => {
  const {context, mixer, session} = await sceneSetup(t, false);
  Object.assign(session.controls[0], {gesture: 50, dub: 25});
  Object.assign(session.controls[3], {gesture: 85, pan: 25});
  Object.assign(session.controls[5], {gesture: 75, dub: 80});
  mixer.begin(session, 1);
  const {channels} = mixer.live;
  near(channels[0].a.gain.value, Math.SQRT1_2);
  near(channels[0].b.gain.value, Math.SQRT1_2);
  const [tone] = channels[3].a.outputs, [shelf] = tone.outputs;
  near(shelf.gain.value, 3.5);
  assert.equal(context.nodes.filter(n => n.delayTime).length, 3);
  assert.equal(context.nodes.filter(n => n.name === 'room').length, 2);
  const fader = scenePath(channels[5]).at(-1);
  const echo = [...fader.outputs].find(n => [...n.outputs].some(next => next.frequency?.value === 280));
  near(echo.gain.value, .68 * .75);
  const feedback = context.nodes.find(n => n.gain?.value === .49);
  mixer.stop(true);
  assert.equal(feedback.outputs.size, 0);
});

test('an unavailable saved scene effect releases the failed graph and allows a clean retry', async t => {
  const {context, mixer, session} = await sceneSetup(t, true, false);
  session.controls[0].pitch = 75;
  assert.throws(() => mixer.begin(session, 1), /Pitch/);
  assert.equal(mixer.live, null);
  assert.equal(context.sources.length, 0);
  session.controls[0].pitch = 50;
  mixer.begin(session, 1);
  assert.equal(context.sources.length, 1);
});
