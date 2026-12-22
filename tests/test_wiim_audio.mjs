import assert from 'node:assert/strict';
import test from 'node:test';
import {StudioAudio} from '../web/audio.js';

test('WiiM streams interleaved little-endian PCM across unequal render quanta and a pause', async () => {
  let Processor;
  const chunks = [];
  globalThis.registerProcessor = (name, ctor) => {
    assert.equal(name, 'antipode-wiim-tap');
    Processor = ctor;
  };
  globalThis.AudioWorkletProcessor = class {
    port = {postMessage: (data, transfer) => chunks.push(structuredClone(data, {transfer}))};
  };
  await import('../web/wiim-tap.js');
  const tap = new Processor();
  function run(frames, channels = []) {
    const silent = new Float32Array(frames);
    assert.equal(tap.process([channels], [[silent]]), true);
    assert.ok(silent.every(value => !value), 'tap does not duplicate sound on local speakers');
  }
  run(2, [Float32Array.of(.5, 2), Float32Array.of(-.25, -2)]);
  for (let n = 0; n < 44; n++) run(128);
  assert.equal(chunks.length, 0);
  run(128, [new Float32Array(128).fill(.25)]);
  run(5758);
  run(5760);
  assert.deepEqual(chunks.map(x => x.byteLength), [23040, 23040, 23040]);
  assert.deepEqual([...new Uint8Array(chunks[0], 0, 8)], [0,64,0,224,255,127,0,128]);
  assert.deepEqual([...new Uint8Array(chunks[1], 0, 8)], [0,32,0,32,0,32,0,32]);
  assert.ok(new Uint8Array(chunks[2]).every(x => x === 0));
  tap.port.onmessage({data: 'stop'});
  assert.equal(tap.process([[]], [[new Float32Array(128)]]), false);
});

class Node {
  outputs = new Set();
  connect(node) { this.outputs.add(node); return node; }
  disconnect(node) { if (node) this.outputs.delete(node); else this.outputs.clear(); }
}
globalThis.AudioWorkletNode = class extends Node {
  port = {close() {}, postMessage() {}};
};
class Context {
  currentTime = 0;
  state = 'running';
  sampleRate = 48000;
  destination = new Node();
  audioWorklet = {addModule: async () => {}};
  createGain() {
    const gain = {value: 1, setTargetAtTime(v) { this.value = v; }, setValueAtTime() {}};
    return Object.assign(new Node(), {gain});
  }
  createWaveShaper() { return this.limiter = new Node(); }
  createAnalyser() { return new Node(); }
}

test('WiiM taps an existing live mix, follows replacement mixes and never mutes offline export', async t => {
  const audio = new StudioAudio();
  const context = audio.context = new Context();
  const project = {bpm: 120, bars: 1, tracks: []};
  t.after(() => { context.currentTime = 10; audio.stop(); });
  audio.play(project, new Map());
  const {analyser, limiter} = audio.session.mix;
  const bus = audio.liveBus();
  assert.ok(limiter.outputs.has(analyser) && analyser.outputs.has(bus));
  const messages = [];
  await audio.attachWiiM(data => messages.push(data));
  const [monitor, tap] = bus.outputs;
  assert.ok(tap.outputs.has(context.destination) && monitor.outputs.has(context.destination));
  assert.equal(monitor.gain.value, 1);
  audio.setWiiMRemote(true);
  assert.equal(monitor.gain.value, 0);
  context.currentTime = 3;
  audio.stop();
  audio.play(project, new Map());
  assert.ok(audio.session.mix.analyser.outputs.has(bus));
  assert.ok(bus.outputs.has(tap));
  const queued = tap.port.onmessage;
  queued({data: 1});
  assert.deepEqual(messages, [1]);

  globalThis.OfflineAudioContext = class extends Context {
    startRendering() {
      assert.deepEqual([...this.limiter.outputs], [this.destination]);
      return {length: 1, getChannelData: () => [0]};
    }
  };
  await audio.export(project, new Map());
  audio.detachWiiM();
  audio.setWiiMRemote(true);
  assert.equal(monitor.gain.value, 1);
  assert.deepEqual([...bus.outputs], [monitor]);
  assert.equal(tap.outputs.size, 0);
  queued({data: 2});
  assert.deepEqual(messages, [1]);
});

test('a late module load cannot revive a previous stream', async () => {
  const audio = new StudioAudio();
  const context = audio.context = new Context();
  let ready, loads = 0;
  const wait = new Promise(resolve => { ready = resolve; });
  context.audioWorklet.addModule = async url => {
    if (url.pathname.endsWith('wiim-tap.js')) { loads++; await wait; }
  };
  const first = audio.attachWiiM(() => assert.fail());
  await new Promise(resolve => setImmediate(resolve));
  audio.detachWiiM();
  const next = audio.attachWiiM(() => {});
  ready();
  assert.equal(await first, false);
  assert.equal(await next, true);
  assert.equal(loads, 1);
  assert.equal(audio.liveBus().outputs.size, 2);
  audio.setWiiMRemote(true);
  audio.wiimTap.onprocessorerror();
  assert.equal(audio.monitor.gain.value, 1);
});
