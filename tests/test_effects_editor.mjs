import { test } from 'node:test';
import assert from 'node:assert/strict';
import { curveValue, defaultForLane, previewTrackAt, selectedPoint, writeCurvePoint } from '../web/effects.js';

test('defaultForLane keeps volume at unity (1) and FX sends at 0', () => {
  assert.equal(defaultForLane('volume'), 1);
  assert.equal(defaultForLane('pitch'), 0);
  assert.equal(defaultForLane('delay'), 0);
});

test('playing a knob takes over its lane without changing the recorded song', () => {
  const points = [{beat: 0, value: 0.1}, {beat: 12, value: 0.8}];
  const track = {id: 'keys', fx: {resonator: 0.3, resonatorRoot: 'F#', resonatorChord: 'sus4',
    automation: {resonator: points, freeze: points}}};
  const preview = previewTrackAt(track, 'resonator', 0.6);
  assert.equal(curveValue(preview.fx.resonator, preview.fx.automation.resonator, 12), 0.6);
  assert.equal(curveValue(track.fx.resonator, track.fx.automation.resonator, 12), 0.8);
  assert.equal(track.fx.resonator, 0.3);
  assert.equal(preview.fx.resonatorRoot, 'F#');
  assert.equal(preview.fx.resonatorChord, 'sus4');
  assert.deepEqual(preview.fx.automation.freeze, points);
});

test('a remote curve update keeps the selected beat and refreshes its value', () => {
  const previous = {beat: 4.25, value: 0.3};
  const points = [{beat: 0, value: 1}, {beat: 4.25, value: 0.6}];
  assert.equal(selectedPoint(points, previous), points[1]);
  assert.equal(selectedPoint(points, {beat: 2}), points[0]);
  assert.equal(selectedPoint([], previous), undefined);
});

test('live fader writes preserve the earlier curve and stay within the point limit', () => {
  const original = [{beat: 4, value: 0}, {beat: 20, value: 8}];
  const saved = writeCurvePoint(0, original, 16, 1, true);
  const sorted = saved.list.sort((a, b) => a.beat - b.beat);
  assert.equal(curveValue(0, sorted, 15), curveValue(0, original, 15));
  assert.equal(curveValue(0, sorted, 16), 1);
  assert.equal(curveValue(0, sorted, 20), 8);
  assert.deepEqual(writeCurvePoint(0, [], 0, 3, true).list, [{beat: 0, value: 3}]);
  const full = Array.from({length: 127}, (_, beat) => ({beat, value: 0}));
  assert.equal(writeCurvePoint(0, full, 140, 7, true), null);
  assert.equal(full.length, 127);
  assert.equal(writeCurvePoint(0, full, 127, 7, false).list.length, 128);
});
