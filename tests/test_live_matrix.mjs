import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareMatrix} from '../web/live/arrangement.mjs';
import {decodeClips} from '../web/live/audio.mjs';
import {Session, sourceId} from '../web/live/session.mjs';

const names = ['Kick','Bass','Perc','Hats','Lead','Pad','Orbit','FX'];
const project = {tracks:names.map((name,i) => ({name:'0' + (i + 1) + ' ' + name + ' — Layer'}))};

function fixture() {
  const clips = {};
  const scenes = ['Blue','Red','Green','White','Black'].map((name,row) => {
    const slots = names.map((_,i) => i === 6 ? 106 : 100 + row * 8 + i);
    for (const slot of slots) {
      clips[sourceId(slot)] = {label:'Loop ' + slot, sha256:String(slot).padStart(64,'0'), duration:16};
    }
    return {name, slots};
  });
  return {
    version:2, bpm:120, bars:8, scenes, clips, locked:names.map((_,i) => i === 6),
    macros:['highpass','grain','gesture','flanger','q','freeze','cloud','gesture'],
  };
}

test('a matrix keeps stable strip names, shared previews, scene shortcuts and knob labels', () => {
  const bank = fixture();
  const matrix = prepareMatrix(bank,project);
  assert.equal(matrix.automatic,true);
  assert.deepEqual(matrix.names,names);
  assert.deepEqual(matrix.sources,project.tracks.map(track => track.name));
  assert.deepEqual(matrix.scenes.map(s => s.key),['O','F','D','T','R']);
  assert.deepEqual(matrix.scenes.map(({name,slots}) => ({name,slots})),bank.scenes);
  assert.deepEqual(matrix.previews,[100,101,102,103,104,105,106,107]);
  for (const scene of matrix.scenes) {
    assert.equal(scene.slots[6],106);
    assert.deepEqual(scene.slots.map(slot => matrix.clips[sourceId(slot)].title),names);
  }
  const session = new Session(matrix.bpm,matrix);
  assert.deepEqual(session.locked,[false,false,false,false,false,false,true,false]);
  const labels = ['Low cut','Sweep','Dub','Flanger','Resonance','Freeze','Cloud','Dub'];
  bank.macros.forEach((key,index) => {
    assert.deepEqual(session.control(index,'gesture'),{index,key,label:labels[index]});
  });
});

test('prepared scene macros retain all five secondary controls alongside the new effects', () => {
  const bank = fixture();
  bank.macros = ['cloudSize','cloudDensity','cloudSpray','resonatorRoot','resonatorChord','morph','rift','gong'];
  const matrix = prepareMatrix(bank,project);
  assert.deepEqual(matrix.gestures,['Size','Density','Spread','Root','Chord','Morph','Rift','Gong']);
  const session = new Session(matrix.bpm,matrix);
  assert.deepEqual(matrix.gestures.map((_,i) => session.read(i,'gesture')),[26,39,35,18,0,0,0,0]);
});

test('a matrix cannot shadow another row, duplicate the Dub send or assign unknown effects', () => {
  for (const key of ['filter','space','dub','level','missing']) {
    const bank = fixture();
    bank.macros[7] = key;
    assert.throws(() => prepareMatrix(bank,project),/Invalid Live macro/);
  }
});

// Encoded data is represented by a one-byte slot number, with no audio device or files.
function mockDecoder(t, decode) {
  const original = Object.getOwnPropertyDescriptor(globalThis,'OfflineAudioContext');
  t.after(() => {
    if (original) Object.defineProperty(globalThis,'OfflineAudioContext',original);
    else delete globalThis.OfflineAudioContext;
  });
  globalThis.OfflineAudioContext = class {
    decodeAudioData(bytes) { return decode(new Uint8Array(bytes)[0]); }
  };
}

test('fetches each distinct slot and digest once and bounds simultaneous transfers and decodes', async t => {
  const matrix = prepareMatrix(fixture(),project);
  const requested = new Set();
  let active = 0, peak = 0;
  mockDecoder(t,async slot => {
    await Promise.resolve();
    active--;
    return {slot,duration:16};
  });
  await decodeClips(matrix,new AbortController().signal,async (key,digest) => {
    assert.ok(!requested.has(key));
    requested.add(key);
    assert.equal(digest,matrix.clips[key].sha256);
    peak = Math.max(peak,++active);
    return Uint8Array.of(Number(key.slice(3))).buffer;
  });
  assert.equal(active,0);
  assert.ok(peak >= 1 && peak <= 4);
  assert.equal(requested.size,36);
  for (const scene of matrix.scenes) {
    for (const slot of scene.slots) assert.equal(matrix.clips[sourceId(slot)].buffer.slot,slot);
  }
});

test('cancelled preparation never installs late decodes or starts the next batch', async t => {
  const bank = fixture(), controller = new AbortController();
  const fetchClip = t.mock.fn(async () => new ArrayBuffer(1));
  mockDecoder(t,async () => {
    controller.abort();
    return {duration:16};
  });
  await assert.rejects(decodeClips(bank,controller.signal,fetchClip),{name:'AbortError'});
  const count = fetchClip.mock.callCount();
  assert.ok(count >= 1 && count <= 4);
  assert.ok(Object.values(bank.clips).every(clip => !clip.buffer));
  await assert.rejects(decodeClips(bank,controller.signal,fetchClip),{name:'AbortError'});
  assert.equal(fetchClip.mock.callCount(),count);
});

test('a missing or out-of-time loop rejects preparation before playback', async t => {
  mockDecoder(t,async () => ({duration:15.99}));
  const clip = fixture().clips.neb106;
  const bank = {version:2, clips:{neb106:clip}};
  const {signal} = new AbortController();
  await assert.rejects(decodeClips(bank,signal,async () => { throw Error('Missing clip'); }),/Missing clip/);
  await assert.rejects(decodeClips(bank,signal,async () => Uint8Array.of(106).buffer),/Loop 106/);
  assert.equal(clip.buffer,undefined);
});

test('legacy inline clips still decode without a fetch and release their encoded data', async t => {
  mockDecoder(t,async slot => ({slot,duration:16}));
  const clip = {audio:'AQ==',duration:16};
  await decodeClips({clips:{neb01:clip}},new AbortController().signal);
  assert.deepEqual(clip.buffer,{slot:1,duration:16});
  assert.ok(!('audio' in clip));
});
