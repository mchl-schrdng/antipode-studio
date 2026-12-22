import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import {CurveSelection, describeTrack, trackSummary, TraceStore, updateMix} from '../web/track-details.js';
import {curveHeight, formatCurveValue, laneValueAt, recipeLanes, trackCurves} from '../web/timeline-curves.js';

const project = {bars: 3.5, bpm: 120};
const track = {
  id: 'a', name: 'Halo', source: {kind: 'wav', path: 'halo.wav'},
  starts: [0], offset: 0, loopBars: 1, reverse: false, gainDb: 0, pan: 0, cutoff: 20000,
};
const sound = {path: track.source.path, hasTrace: true, traceToken: 'v1'};
const trace = {
  state: 'documented', duration: 3, fixed: [['Frequency', '440 Hz']], sources: [],
  lanes: [{key: 'volume', label: 'Source gain', unit: '%', smooth: true, points: [[0, 0], [1, .5], [3, 1.5]]}],
};
const pitch = {pitch: -6, automation: {pitch: [{beat: 8, value: 6}]}};
const model = (changes = {}, version = sound) => describeTrack(project, {...track, fx: pitch, ...changes}, version, trace);

test('Printed envelopes restart at a join, skip gaps and stop at the last partial bar', () => {
  // Placements can be recorded in any order. Playback order must not mutate the project.
  const placements = {...track, starts: [1, 0, 3], offset: .5};
  const before = structuredClone({placements, trace});
  const [line] = trackCurves(project, placements, null, trace);
  assert.equal(line.source, 'printed');
  assert.equal(line.smooth, true);
  assert.equal(laneValueAt(line, 0), .25);
  assert.equal(laneValueAt(line, 4), .25);
  assert.equal(laneValueAt(line, 8), 1.25);
  assert.equal(laneValueAt(line, 10), null);
  assert.equal(laneValueAt(line, 14), .75);
  assert.equal(laneValueAt(line, 14.01), null);
  assert.equal(curveHeight(line, 1.25), 1);
  assert.equal(formatCurveValue(line, 1.03), '103%');
  assert.deepEqual({placements, trace}, before);
});

test('Pitch remains in song beats and does not retime the recording', () => {
  const [line, shift] = model({starts: [0, 2]}).lanes;
  assert.equal(laneValueAt(line, 2), .5);
  assert.equal(laneValueAt(line, 6), null);
  assert.equal(laneValueAt(line, 10), .5);
  assert.equal(shift.source, 'studio');
  assert.equal(laneValueAt(shift, 6), 3);
  assert.equal(formatCurveValue(shift, laneValueAt(shift, 10)), '+6 st');
  assert.equal(formatCurveValue(line, null), '—');
  assert.deepEqual(model({starts: []}).lanes.map(l => l.source), ['studio']);
  assert.deepEqual(model({offset: 3, fx: {}}).lanes, []);
});

test('A dense trace retains exact samples and interpolates inside the recorded interval only', () => {
  const points = Array.from({length: 4096}, (_, i) => [.5 + i / 4096, (i % 2) * .5]);
  const dense = {...trace, lanes: [{...trace.lanes[0], points}]};
  const [line] = trackCurves(project, track, null, dense);
  assert.equal(line.segments[0].length, points.length);
  assert.equal(laneValueAt(line, .5), null);
  assert.equal(laneValueAt(line, 2), 0);
  assert.equal(laneValueAt(line, 2 + 1 / 4096), .25);
  assert.equal(laneValueAt(line, 2 + 1 / 2048), .5);
  assert.equal(laneValueAt(line, 3), null);
});

test('Recipe curves use local seconds, layer start, log cutoff and final held values', () => {
  const recipe = {duration: 4, layers: [
    {preset: 'tone', duration: .3, pan: 0, pan_end: 0},
    {preset: 'tone', start: .5, duration: 2, pan: -1, pan_end: 1, automation: {
      level_db: [[0, -12], [1, 0]], lowpass_hz: [[0, 100], [2, 1600]],
    }},
  ]};
  const before = structuredClone(recipe);
  const lines = recipeLanes(recipe);
  assert.equal(lines.length, 3);
  const byUnit = unit => lines.find(line => line.unit === unit);
  const level = byUnit('dB'), pan = byUnit('pan'), cutoff = byUnit('Hz');
  assert.equal(level.layer, 1);
  assert.equal(level.pointCount, 2);
  assert.equal(laneValueAt(level, .25), null);
  assert.equal(laneValueAt(level, 1), -6);
  assert.equal(laneValueAt(level, 2.5), 0);
  assert.equal(laneValueAt(level, 2.51), null);
  assert.equal(formatCurveValue(pan, laneValueAt(pan, .5)), '100% L');
  assert.equal(formatCurveValue(pan, laneValueAt(pan, 1.5)), 'Center');
  assert.equal(formatCurveValue(pan, laneValueAt(pan, 2)), '50% R');
  assert.equal(laneValueAt(cutoff, 1.5), 400);
  assert.equal(curveHeight(cutoff, 400), .5);
  assert.deepEqual(recipe, before);
});

test('Stretched recipes reverse around the audio slice, including silence outside a layer', () => {
  const recipe = {duration: 4, layers: [{preset: 'tone', start: .5, duration: 1, pan: -1, pan_end: 1}],
    effects: {stretch: 2}};
  const source = {kind: 'recipe', recipe};
  const [line] = trackCurves(project, {...track, source, loopBars: 2, offset: 1, reverse: true});
  // Source seconds 1..5 are reversed. The stretched layer occupies seconds 1..3.
  assert.equal(line.estimated, true);
  assert.equal(laneValueAt(line, 3), null);
  assert.equal(laneValueAt(line, 4), 1);
  assert.equal(laneValueAt(line, 6), 0);
  assert.equal(laneValueAt(line, 8), -1);
  const dry = {...source, recipe: {...recipe, effects: {}}};
  const [native] = trackCurves(project, {...track, source: dry}, null, trace);
  assert.ok(!native.estimated);
  assert.equal(native.source, 'recipe');
  assert.equal(laneValueAt(native, 1), -1);
  assert.equal(laneValueAt(native, 3), 1);
});

test('Fixed settings omit neutral and automated effects, including the special volume default', () => {
  const fx = {...pitch, volume: 1, delay: 0, space: .25};
  const result = model({fx});
  assert.deepEqual(result.mix.filter(x => x.effect).map(x => [x.key, x.value]), [['space', '25%']]);
  assert.deepEqual(result.fixed, trace.fixed);
  const muted = model({fx: {volume: 0}});
  assert.equal(muted.mix.find(x => x.key === 'volume').value, '0%');
  const recipe = {duration: 1, layers: [{preset: 'tone', duration: 1}], effects: {
    highpass_hz: 0, lowpass_hz: 20000, drive: 1, reverb_mix: 0, delay_mix: 0, stretch: 1,
  }};
  const native = describeTrack(project, {...track, source: {kind: 'recipe', recipe}});
  assert.deepEqual(native.fixed, []);
  assert.deepEqual(native.lanes, []);
  assert.deepEqual(native.sources, [{name: track.name, recipe}]);
  assert.ok(!native.warning);
});

test('Missing, invalid and stale traces leave native controls available', () => {
  for (const extra of [undefined, {state: 'missing'}, {state: 'invalid'}, {state: 'stale'}]) {
    const current = describeTrack(project, {...track, fx: pitch}, sound, extra);
    assert.ok(current.warning);
    assert.deepEqual(current.fixed, []);
    assert.deepEqual(current.sources, []);
    assert.deepEqual(current.lanes.map(l => l.source), ['studio']);
  }
  const sources = [{name: 'Dry', path: 'dry.wav', recipe: {duration: 1, layers: []}}];
  const partial = describeTrack(project, track, sound, {...trace, partial: true, sources});
  assert.ok(partial.warning);
  assert.deepEqual(partial.sources, sources);
  assert.equal(partial.lanes[0].source, 'printed');
  assert.deepEqual(new CurveSelection().visible(model(), undefined), []);
});

test('Auto shows one printed and one Studio lane together until an explicit choice', () => {
  const selection = new CurveSelection();
  const a = model(), b = model({id: 'b'});
  assert.deepEqual(selection.visible(a, a), a.lanes);
  assert.deepEqual(selection.visible(b, a), []);
  const nativeOnly = describeTrack(project, {...track, fx: {automation: {
    volume: [{beat: 1, value: .4}], pitch: [{beat: 2, value: 1}],
  }}});
  assert.deepEqual(selection.visible(nativeOnly, nativeOnly), [nativeOnly.lanes[0]]);
  selection.toggle(b.lanes[0], a);
  assert.deepEqual(selection.visible(a, a), [a.lanes[0]]);
  assert.deepEqual(selection.visible(b, a), [b.lanes[0]]);
  selection.toggle(b.lanes[0], a);
  selection.choose(a, a.lanes[1]);
  assert.deepEqual(selection.visible(a, a), [a.lanes[1]]);
  assert.deepEqual(selection.visible(b, b), b.lanes);
});

test('Pinning is per track and source version, limited to two, with no writes to the project', () => {
  const selection = new CurveSelection('off');
  const a = model(), b = model({id: 'b'}), c = model({id: 'c'});
  const before = structuredClone(a.track);
  selection.toggle(a.lanes[0], a);
  assert.deepEqual(selection.visible(a, b), [a.lanes[0]]);
  selection.toggle(b.lanes[0], b);
  selection.toggle(c.lanes[0], c);
  // The first pin stays as the reference when replacing the comparison.
  assert.deepEqual(selection.visible(a, a), [a.lanes[0]]);
  assert.deepEqual(selection.visible(b, a), []);
  assert.deepEqual(selection.visible(c, a), [c.lanes[0]]);
  const nextA = model({}, {...sound, traceToken: 'v2'});
  selection.reconcile([nextA, b], nextA);
  assert.deepEqual(selection.pins, []);
  assert.equal(selection.mode, 'auto');
  selection.mode = 'off';
  assert.deepEqual(selection.visible(a, a), []);
  selection.mode = 'all';
  assert.deepEqual(selection.visible(a, b), a.lanes);
  assert.deepEqual(a.track, before);
});

test('Choosing Studio volume never targets a printed curve with the same key', () => {
  const selection = new CurveSelection();
  const volume = value => model({fx: {automation: {volume: [{beat: 1, value}]}}});
  const initial = volume(.8);
  assert.deepEqual(initial.lanes.map(line => line.key), ['volume', 'volume']);
  selection.choose(initial, initial.lanes[1]);
  const edited = volume(.4);
  selection.reconcile([edited], edited);
  assert.equal(selection.focus(edited).source, 'studio');
  assert.equal(laneValueAt(selection.focus(edited), 1), .4);
  const replacement = describeTrack(project, {...edited.track, source: {kind: 'wav', path: 'other.wav'}});
  selection.reconcile([replacement], replacement);
  assert.equal(selection.choices.size, 0);
});

test('TraceStore deduplicates reads and ignores a replaced version or closed project', async () => {
  const pending = [], events = [];
  const store = new TraceStore(path => new Promise((resolve, reject) => {
    pending.push({path, resolve, reject});
  }), path => events.push(path));
  assert.equal(store.get({path: 'other.wav'}), undefined);
  assert.equal(store.get(sound), undefined);
  assert.equal(store.get({...sound}), undefined);
  const next = {...sound, traceToken: 'v2'};
  store.get(next);
  assert.deepEqual(pending.map(p => p.path), [sound.path, sound.path]);
  pending[1].resolve(trace);
  await flush();
  pending[0].resolve({state: 'stale'});
  await flush();
  assert.equal(store.get(next), trace);
  assert.deepEqual(events, [sound.path]);
  store.clear();
  store.get(next);
  store.clear();
  store.get(next);
  pending[2].resolve(trace);
  await flush();
  assert.equal(store.get(next), undefined);
  assert.deepEqual(events, [sound.path]);
  pending[3].reject(new Error('offline'));
  await flush();
  assert.deepEqual(store.get(next), {state: 'invalid'});
  assert.deepEqual(events, [sound.path, sound.path]);
  assert.equal(pending.length, 4);
});

test('Changing the mix reuses source projections while updating controls and labels', () => {
  const first = model({fx: structuredClone(pitch)});
  first.track.fx.automation.pitch[0].value = 10;
  first.track.gainDb = -4.15;
  const next = updateMix(project, first);
  assert.equal(next.lanes[0], first.lanes[0]);
  assert.equal(next.mix[0].value, '-4.15 dB');
  assert.equal(laneValueAt(next.lanes[1], 8), 10);
  assert.equal(trackSummary(next, next.lanes[0]), 'Source gain · Studio Pitch');
  assert.equal(trackSummary(model({fx: {}, cutoff: 1250})), 'Filter 1.25 kHz · Frequency 440 Hz');
});
