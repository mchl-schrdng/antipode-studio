import assert from 'node:assert/strict';
import test from 'node:test';
import {curveHeight, formatCurveValue, trackCurves} from './web/timeline-curves.js';

const project = {bars: 4, bpm: 120};
const track = {source: {kind: 'wav'}, starts: [0], offset: 0, reverse: false, loopBars: 1};
const metadata = {
  duration: 4,
  lanes: {
    level: [{at: 0, value: 0}, {at: 2, value: .4}, {at: 4, value: 0}],
    'filter.cutoff': [{at: 0, value: 100}, {at: 2, value: 400}, {at: 4, value: 1600}],
  },
};
const coordinates = lane => lane.segments.map(segment => segment.map(p => [p.beat, p.value]));

test('Studio draws the audible ramp at the song edges and holds the last point', () => {
  const fx = {pitch: -6, automation: {
    volume: [{beat: 4, value: 0.2}, {beat: 12, value: 0}],
    pitch: [{beat: 4, value: 2}, {beat: 20, value: 10}],
    delay: [{beat: 0, value: .25}],
    cloud: [{beat: 0, value: 0}, {beat: 8, value: .6}],
    space: [],
  }};
  const [volume, pitch, delay, cloud, ...others] = trackCurves(project, {...track, fx});
  assert.equal(volume.label, 'Volume');
  assert.deepEqual(coordinates(volume), [[[0, 1], [4, 0.2], [12, 0], [16, 0]]]);
  assert.equal(curveHeight(volume, 0.2), 0.2);
  assert.equal(formatCurveValue(volume, 0.2), '20 %');
  assert.deepEqual(coordinates(pitch), [[[0, -6], [4, 2], [16, 8]]]);
  assert.deepEqual(coordinates(delay), [[[0, .25], [16, .25]]]);
  assert.deepEqual(coordinates(cloud), [[[0, 0], [8, .6], [16, .6]]]);
  assert.equal(cloud.label, 'Nuage');
  assert.equal(curveHeight(pitch, 0), .5);
  assert.equal(curveHeight(pitch, -6), .25);
  assert.equal(curveHeight(delay, .25), .25);
  assert.equal(formatCurveValue(pitch, 2), '+2 dt');
  assert.equal(formatCurveValue(delay, .25), '25 %');
  assert.equal(others.length, 0);
});

test('VOID curves stay with each source slice across gaps, reverse and a partial last bar', () => {
  const placement = {...track, offset: 1, starts: [0, 2]};
  const shortSong = {bars: 2.5, bpm: 120};
  const [level, cutoff] = trackCurves(shortSong, placement, metadata);
  assert.deepEqual(coordinates(cutoff), [[[0, 200], [2, 400], [4, 800]], [[8, 200], [10, 400]]]);
  assert.equal(curveHeight(cutoff, 400), .5);
  assert.equal(curveHeight(level, .4), .4);
  const reversed = trackCurves(shortSong, {...placement, reverse: true}, metadata)[1];
  assert.deepEqual(coordinates(reversed), [[[0, 800], [2, 400], [4, 200]], [[8, 400], [10, 200]]]);
  const [slow] = trackCurves({bars: 4, bpm: 60}, {...placement, muted: true}, metadata);
  assert.deepEqual(coordinates(slow), [[[0, .2], [1, .4], [3, 0]], [[8, .2], [9, .4], [11, 0]]]);
});

test('empty source regions and recipe replacements omit printed lanes; native automation remains', () => {
  const fx = {automation: {space: [{beat: 20, value: 1}]}};
  for (const override of [{offset: 5}, {starts: []}, {source: {kind: 'recipe'}}]) {
    const lanes = trackCurves(project, {...track, ...override, fx}, metadata);
    assert.equal(lanes.length, 1);
    assert.deepEqual(coordinates(lanes[0]), [[[0, 0], [16, .8]]]);
    assert.equal(lanes[0].source, 'studio');
  }
  assert.deepEqual(trackCurves(project, track), []);
});
