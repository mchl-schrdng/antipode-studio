import assert from 'node:assert/strict';
import test from 'node:test';
import {
  audible, bankChannels, bindKnob, createSet, dspParams, effects, formatValue,
  loadSet, resetChannel, restoreSet, saveSet,
} from '../web/live/set.mjs';

function song(count = 3) {
  const tracks = Array.from({length: count}, (_, i) => ({
    id: 'id' + i, name: 'Track ' + (i + 1), muted: false, fx: {space: .3},
  }));
  return {id: 'test', revision: 1, tracks};
}

test('one to 24 tracks have independent controls across banks, followed by eight buses', () => {
  for (let count = 1; count <= 24; count++) {
    const project = song(count);
    project.tracks[0].muted = true;
    const before = structuredClone(project);
    const set = createSet(project);
    const banks = Math.ceil(count / 8);
    const tracks = Array.from({length: banks}, (_, i) => bankChannels(set, i)).flat();
    assert.deepEqual(tracks.map(t => t.id), project.tracks.map(t => t.id));
    assert.ok(tracks.every(t => t.group === null));
    assert.equal(tracks[0].mute, true);
    assert.equal(bankChannels(set, banks), set.groups);
    assert.equal(set.groups.length, 8);
    assert.equal(new Set([...tracks, ...set.groups].map(c => c.id)).size, count + 8);
    assert.deepEqual(bankChannels(set, banks + 1), []);
    assert.deepEqual(bankChannels(set, -1), []);
    tracks[0].params.space = 70;
    tracks[0].mute = false;
    assert.equal(set.tracks[0].params.space, 70);
    assert.ok([...tracks.slice(1), ...set.groups].every(c => c.params.space === 0));
    assert.deepEqual(project, before);
  }
});

test('Focus has 24 distinct controls, each connected to exactly one rendered parameter', () => {
  const {params} = createSet(song()).tracks[0];
  assert.equal(effects.length, 24);
  assert.equal(new Set(effects.map(e => e.key)).size, 24);
  const flatten = ({fx, ...direct}) => ({...direct, ...Object.fromEntries(
    Object.entries(fx).map(([key, value]) => ['fx.' + key, value]))});
  const targets = new Set();
  for (const {key, initial} of effects) {
    assert.equal(params[key], initial);
    const low = flatten(dspParams({...params, [key]: 0}));
    const high = flatten(dspParams({...params, [key]: 100}));
    const changed = Object.keys(low).filter(k => low[k] !== high[k]);
    assert.equal(changed.length, 1, key);
    targets.add(changed[0]);
    for (let value = 0; value <= 100; value++) {
      assert.doesNotMatch(formatValue(key, value), /undefined|NaN/);
    }
  }
  assert.equal(targets.size, 24);
});

test('live DSP starts transparent, with bounded gain, echo, EQ and grain settings', () => {
  const {params} = createSet(song()).tracks[0];
  const {fx, ...direct} = dspParams(params);
  assert.deepEqual(direct, {level: 1, filter: 20000, highpass: 20, q: -3, pan: 0, eqLow: 0, eqMid: 0, eqHigh: 0});
  for (const key of ['pitch', 'filter', 'delay', 'dub', 'space', 'cloud', 'freeze', 'resonator', 'phaser', 'flanger']) {
    assert.equal(fx[key], 0);
  }
  assert.equal(fx.feedback, .35);
  assert.equal(fx.delayBeats, .75);
  assert.equal(fx.resonatorRoot, 'D');
  assert.equal(fx.resonatorChord, 'minor');
  const all = value => dspParams(Object.fromEntries(Object.keys(params).map(k => [k, value])));
  const low = all(0), high = all(100);
  assert.equal(low.level, 0);
  assert.equal(high.level, 10 ** (3 / 20));
  assert.deepEqual([low.pan, high.pan, low.eqLow, high.eqHigh, high.q], [-1, 1, -12, 12, 9]);
  assert.deepEqual([low.fx.pitch, high.fx.pitch, high.fx.feedback], [-12, 12, .75]);
  assert.deepEqual([low.fx.cloudSize, high.fx.cloudSize, high.fx.cloudDensity], [.015, .5, 48]);
  assert.equal(formatValue('level', 80), '0 dB');
  assert.equal(formatValue('feedback', 47), '35%');
  assert.equal(formatValue('pan', 50), 'Center');
  assert.equal(formatValue('filter', 100), 'Open');
  assert.equal(formatValue('highpass', 0), 'Open');
  assert.equal(formatValue('resonatorRoot', 18), 'D');
  assert.equal(formatValue('resonatorRoot', 9), 'C♯');
  assert.equal(dspParams({...params, resonatorRoot:9}).fx.resonatorRoot, 'C#');
  assert.equal(formatValue('pitch', 60), '+2.4 st');
  assert.equal(formatValue('pan', 0), '100 L');
  assert.equal(formatValue('pan', 100), '100 R');
});

test('assigning an existing effect swaps rows, and resetting preserves the live setup', () => {
  const set = createSet(song());
  const track = set.tracks[0];
  Object.assign(track, {group: 3, solo: true});
  track.params.level = 0;
  assert.ok(bindKnob(track, 2, 'filter'));
  assert.ok(bindKnob(track, 0, 'eqHigh'));
  assert.equal(bindKnob(track, 2, 'level'), false);
  assert.equal(bindKnob(track, 3, 'delay'), false);
  resetChannel(track, true);
  assert.equal(track.group, 3);
  assert.equal(track.mute, true);
  assert.equal(track.solo, false);
  assert.deepEqual(track.params, set.tracks[1].params);
  assert.deepEqual(track.knobs, ['eqHigh', 'space', 'filter']);
  const bus = set.groups[3];
  bus.name = 'Orbits';
  bus.mute = true;
  resetChannel(bus);
  assert.equal(bus.name, 'Orbits');
  assert.equal(bus.mute, false);
  assert.deepEqual(bus.knobs, ['filter', 'space', 'dub']);
});

test('solo passes a selected track through its bus, combines with other solos and respects mutes', () => {
  const set = createSet(song(10));
  const [a, b, c] = set.tracks, d = set.tracks[9];
  const [first, second, empty] = set.groups;
  a.group = b.group = 0;
  d.group = 1;
  const gates = () => [a, b, c, d, first, second].map(channel => audible(set, channel));
  empty.solo = true;
  assert.deepEqual(gates(), [true, true, true, true, true, true]);
  a.solo = true;
  assert.deepEqual(gates(), [true, false, false, false, true, false]);
  second.solo = true;
  assert.deepEqual(gates(), [true, false, false, true, true, true]);
  first.mute = true;
  assert.deepEqual(gates(), [false, false, false, true, false, true]);
  first.mute = false;
  first.solo = true;
  a.mute = true;
  assert.deepEqual(gates(), [false, true, false, true, true, true]);
});

test('restore accepts only recognized controls, complete unique bindings and valid identifiers', () => {
  const project = song();
  project.tracks[0].id = '__proto__';
  const saved = createSet(project);
  const [a, b, c] = saved.tracks;
  a.params = JSON.parse('{"dub":54,"level":102,"pan":0.2,"delay":"40","__proto__":9}');
  Object.assign(a, {mute: 1, solo: true, knobs: ['filter', 'filter', 'pan'], group: 8});
  Object.assign(b, {params: null, knobs: ['pitch', 'space', 'missing'], group: '0'});
  c.group = -1;
  saved.groups[0].name = '  ';
  saved.groups[1].name = 'x'.repeat(50);
  saved.groups[2].name = 'Groupe 3';
  saved.groups[3].name = 'Groupe 3';
  saved.monitor = Infinity;
  saved.tracks.unshift(null, {});
  const restored = restoreSet(project, saved);
  const expected = createSet(project);
  expected.tracks[0].params.dub = 54;
  expected.groups[1].name = 'x'.repeat(32);
  expected.groups[3].name = 'Groupe 3';
  assert.deepEqual(restored, expected);
  assert.deepEqual(restoreSet(project, {tracks: true, groups: [null]}), createSet(project));
});

function storage(t, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value});
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage);
}

test('local settings follow track IDs across revisions, preserving overrides but never solo', t => {
  const values = new Map();
  storage(t, {setItem: (key, value) => values.set(key, value), getItem: key => values.get(key)});
  const project = song();
  const set = createSet(project);
  const [a] = set.tracks;
  Object.assign(a, {group: 7, mute: true, solo: true});
  bindKnob(a, 0, 'pitch');
  set.monitor = 0;
  set.groups[7].name = 'Percussions';
  set.groups[7].solo = true;
  set.groups[7].params.filter = 21;
  assert.equal(saveSet(project, set), true);
  assert.doesNotMatch([...values.values()][0], /"solo"/);
  assert.equal(a.solo, true);
  const other = {...project, id: 'other'};
  assert.deepEqual(loadSet(other), createSet(other));
  assert.equal(saveSet(other, createSet(other)), true);
  const revised = {...project, revision: 2, tracks: [
    {...project.tracks[1], muted: true}, {id: 'fresh', name: 'Air'}, {...project.tracks[0], name: 'Kick'},
  ]};
  const restored = loadSet(revised);
  assert.equal(restored.monitor, 0);
  assert.equal(restored.tracks[0].mute, true);
  assert.equal(restored.tracks[1].group, null);
  assert.deepEqual(restored.tracks[2], {...a, name: 'Kick', solo: false});
  assert.deepEqual(restored.groups[7], {...set.groups[7], solo: false});
});

test('corrupt or unavailable storage cannot block live playback', t => {
  const project = song();
  const unavailable = () => { throw Error('disabled'); };
  const store = {getItem: () => '{', setItem: unavailable};
  storage(t, store);
  assert.deepEqual(loadSet(project), createSet(project));
  store.getItem = unavailable;
  assert.deepEqual(loadSet(project), createSet(project));
  assert.equal(saveSet(project, createSet(project)), false);
  assert.equal(saveSet({...project, id: null}, createSet(project)), false);
});
