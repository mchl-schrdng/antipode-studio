import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {TakeRecorder} from '../web/live/take.js';

// Execute the exact script handed to audioWorklet.addModule. No audio device,
// browser, file, network request or microphone is involved.
function fixture(t, sampleRate = 48000) {
  let loaded, tap;
  const realm = {
    currentFrame: 0,
    AudioWorkletProcessor: class { port = {}; },
    registerProcessor(name, ctor) { loaded = {name, ctor}; },
  };
  const attached = new Set();
  const context = {
    sampleRate, destination: {}, loads: 0,
    get currentTime() { return realm.currentFrame / sampleRate; },
    audioWorklet: {
      async addModule(url) {
        context.loads++;
        runInNewContext(await readFile(url,'utf8'), realm);
      },
    },
  };
  const original = globalThis.AudioWorkletNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  const master = {
    connect(node) { attached.add(node); },
    disconnect(node) { assert(attached.delete(node)); },
  };
  globalThis.AudioWorkletNode = class {
    constructor(ctx, name, options) {
      assert.equal(ctx, context);
      assert.equal(name, loaded.name);
      assert.equal(options.channelCount, 2);
      const processor = new loaded.ctor(options);
      tap = processor;
      this.port = {
        postMessage(data) { processor.port.onmessage({data}); },
        close() { processor.closed = true; },
      };
      processor.port.postMessage = data => {
        const snapshot = structuredClone(data);
        queueMicrotask(() => this.port.onmessage?.({data: snapshot}));
      };
    }
    connect(node) { assert.equal(node, context.destination); }
    disconnect() { assert(tap.closed); }
  };
  const limits = [];
  const recorder = new TakeRecorder(context, master, error => limits.push(error));
  function run(frames, ...input) {
    const silent = new Float32Array(frames);
    const keep = tap.process([input], [[silent]]);
    assert(!silent.some(Boolean), 'The recorder must not double the monitor signal');
    realm.currentFrame += frames;
    return keep;
  }
  return {context, recorder, limits, attached, run, realm};
}

async function unpack(take, frames, rate) {
  assert.equal(take.seconds, frames / rate);
  assert.equal(take.blob.type, 'audio/wav');
  const bytes = Buffer.from(await take.blob.arrayBuffer());
  assert.equal(bytes.length, 44 + 4 * frames);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
  assert.equal(bytes.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(bytes.readUInt32LE(16), 16);
  assert.equal(bytes.readUInt16LE(20), 1);
  assert.equal(bytes.readUInt16LE(22), 2);
  assert.equal(bytes.readUInt32LE(24), rate);
  assert.equal(bytes.readUInt32LE(28), rate * 4);
  assert.equal(bytes.readUInt16LE(32), 4);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.toString('ascii', 36, 40), 'data');
  assert.equal(bytes.readUInt32LE(40), frames * 4);
  return bytes.subarray(44);
}

test('Time boundaries, stereo PCM, gain limits and a silent monitor branch', async t => {
  const {recorder, context, run, attached, limits} = fixture(t);
  await Promise.all([recorder.prepare(), recorder.prepare()]);
  assert.equal(context.loads, 1);
  recorder.start(4 / 48000);
  assert.throws(() => recorder.start());
  assert.equal(run(3), true);
  assert.equal(run(4, [1, -.5, 0, 1], [1, .5, -1, 0]), true);
  const take = recorder.finish(9 / 48000);
  const again = recorder.finish();
  assert.equal(run(3, [2, .125, 1], [-2, -.125, 1]), false);
  assert.equal(await take, await again);
  const pcm = await unpack(await take, 5, 48000);
  assert.deepEqual(Array.from({length: 10}, (_, i) => pcm.readInt16LE(2 * i)),
    [-16384, 16384, 0, -32768, 32767, 0, 32767, -32768, 4096, -4096]);
  assert.equal(attached.size, 0);
  assert.equal(limits.length, 0);
});

test('Complete and partial packets, mono, silent gaps and delayed stop messages', async t => {
  const {recorder, run, attached} = fixture(t, 44100);
  await recorder.prepare();
  recorder.start();
  run(8193, new Float32Array(8193).fill(.25));
  run(12);
  run(8, new Float32Array(8).fill(-.75));
  const take = recorder.finish(8207 / 44100);
  assert.equal(run(128), false);
  const pcm = await unpack(await take, 8207, 44100);
  for (let i = 0; i < 8207; i++) {
    const expected = i < 8193 ? 8192 : i < 8205 ? 0 : -24576;
    assert.equal(pcm.readInt16LE(i * 4), expected);
    assert.equal(pcm.readInt16LE(i * 4 + 2), expected);
  }
  assert.equal(attached.size, 0);
});

test('An early cancellation returns no file and the next take starts cleanly', async t => {
  const {recorder, run, attached} = fixture(t);
  await recorder.prepare();
  assert.equal(await recorder.finish(), null);
  recorder.start(5);
  const cancel = recorder.finish(1 / 48000);
  assert.equal(run(128), false);
  assert.equal(await cancel, null);
  recorder.start();
  run(12);
  const valid = recorder.finish();
  run(128);
  const pcm = await unpack(await valid, 12, 48000);
  assert(!pcm.some(Boolean));
  assert.equal(attached.size, 0);
});

test('The six-minute memory cap stops and releases the tap before requesting finalization', async t => {
  const {recorder, run, limits, attached} = fixture(t, 8000);
  await recorder.prepare();
  recorder.start(13 / 8000);
  while (run(512)) { /* advance the simulated audio clock */ }
  await Promise.resolve();
  assert.deepEqual(limits, [undefined]);
  assert.equal(attached.size, 0);
  await unpack(await recorder.finish(), 360 * 8000, 8000);
  assert.equal(await recorder.finish(), null);
});

test('A discontinuity releases the graph and preserves only contiguous audio', async t => {
  const {recorder, run, limits, attached, realm} = fixture(t);
  await recorder.prepare();
  recorder.start();
  run(1024);
  realm.currentFrame += 12;
  assert.equal(run(128), false);
  await Promise.resolve();
  assert.equal(limits.length, 1);
  assert(limits[0] instanceof Error);
  assert.equal(attached.size, 0);
  const result = await recorder.finish();
  assert(result.warning);
  await unpack(result, 1024, 48000);
});

test('A failed worklet installation can be retried without touching the master', async t => {
  const {recorder, context, attached} = fixture(t);
  const load = context.audioWorklet.addModule;
  let url;
  context.audioWorklet.addModule = async address => {
    url = address;
    throw new Error('module unavailable');
  };
  await assert.rejects(recorder.prepare(), /module unavailable/);
  assert.equal(url.pathname.endsWith('/live/tap.js'), true);
  assert.equal(attached.size, 0);
  context.audioWorklet.addModule = load;
  await recorder.prepare();
  assert.equal(context.loads, 1);
  assert.equal(attached.size, 0);
});

// Simulate commit / re-open semantics without persisting user data.
function scratch(t, failAt = Infinity) {
  const prior = Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  t.after(() => {
    if (prior) Object.defineProperty(globalThis,'indexedDB',prior);
    else delete globalThis.indexedDB;
  });
  const state = {writes:0, clears:0, closed:0, blocks:new Map()};
  const store = {
    clear() { state.clears++; state.blocks.clear(); return {}; },
    put(blob,index) {
      assert.equal(blob.size, 1024 * 1024);
      state.writes++;
      if (state.writes === failAt) throw new Error('quota');
      state.blocks.set(index, structuredClone(blob));
      return {};
    },
    get(index) { return {result:state.blocks.get(index)}; },
  };
  const db = {
    transaction() {
      const tx = {objectStore:() => store};
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
    close() { state.closed++; },
  };
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open() {
    const req = {result:db};
    queueMicrotask(() => req.onsuccess());
    return req;
  }}});
  return state;
}

test('the 30-minute cap streams ordered blocks, keeps the final tail and clears scratch', async t => {
  const state = scratch(t);
  const {recorder,run,limits} = fixture(t, 512);
  await recorder.prepare();
  recorder.start();
  let block = 0;
  let playing;
  do {
    const channel = new Float32Array(8192).fill((block++ % 4) / 4);
    playing = run(8192,channel);
    await new Promise(resolve => setImmediate(resolve));
  } while (playing);
  const pcm = await unpack(await recorder.finish(), 1800 * 512, 512);
  assert.deepEqual(limits, [undefined]);
  assert.equal(state.writes, 3);
  assert.equal(state.clears, 2);
  assert.equal(state.blocks.size, 0);
  assert.equal(state.closed, 1);
  for (let frame = 0; frame < 1800 * 512; frame += 8192) {
    assert.equal(pcm.readInt16LE(4 * frame), (frame / 8192 % 4) * 8192);
  }
});

test('early storage failure preserves the whole six-minute take, including the failed block', async t => {
  const state = scratch(t,1);
  const {recorder,run,limits} = fixture(t, 1000);
  await recorder.prepare();
  recorder.start();
  const channel = new Float32Array(8192).fill(.25);
  while (!limits.length) {
    run(8192,channel);
    await new Promise(resolve => setImmediate(resolve));
  }
  const result = await recorder.finish();
  assert.match(result.warning, /Storage/);
  const pcm = await unpack(result, 360000, 1000);
  assert.equal(state.writes, 1);
  assert.equal(pcm.readInt16LE(0),8192);
  assert.equal(pcm.readInt16LE(pcm.length - 2),8192);
});

test('a late write failure safely finalizes the continuous prefix beyond six minutes', async t => {
  const state = scratch(t,2);
  const {recorder,run,limits} = fixture(t, 1000);
  await recorder.prepare();
  recorder.start();
  for (let i = 0; i < 64; i++) {
    run(8192,new Float32Array(8192).fill(i < 32 ? -.25 : .5));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(limits.length, 1);
  const result = await recorder.finish();
  assert.match(result.warning, /Storage/);
  const pcm = await unpack(result, 64 * 8192, 1000);
  assert.equal(state.writes, 2);
  assert.equal(pcm.readInt16LE(0),-8192);
  assert.equal(pcm.readInt16LE(pcm.length - 2),16384);
  assert.equal(state.blocks.size, 0);
});
