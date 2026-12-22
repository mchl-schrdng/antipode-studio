import {effectAt} from './audio.js';

export const studioLabels = {
  volume: 'Volume',
  pitch: 'Pitch', delay: 'Delay', space: 'Space', phaser: 'Stereo phaser',
  filter: 'Resonant filter', freeze: 'Granular freeze', cloud: 'Cloud',
  resonator: 'Resonator', flanger: 'Flanger', dub: 'Dub echo',
};
const voidParameters = {
  level: ['Level', '%'],
  'material.pitch': ['Pitch', 'st'],
  'filter.cutoff': ['Filter cutoff', 'Hz', true],
  'filter.resonance': ['Resonance', 'Q'],
  'granular.size': ['Grain size', 's', true],
  'granular.mix': ['Granular mix', '%'],
  'color.drive': ['Saturation', '%'],
  'color.fold': ['Wavefold', '%'],
  'space.mix': ['Space', '%'],
  'space.reverb': ['Reverb', '%'],
};

const percent = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
const format = new Intl.NumberFormat('en-US', {maximumFractionDigits: 3});
export function formatCurveValue({unit}, value) {
  if (value == null) return '—';
  if (!unit) return format.format(value);
  if (unit === 'pan') return Math.abs(value) < .005 ? 'Center' :
    percent.format(Math.abs(value) * 100) + '% ' + (value < 0 ? 'L' : 'R');
  if (unit === '%') return percent.format(value * 100) + '%';
  if (unit === 'Hz' && value >= 1000) return format.format(value / 1000) + ' kHz';
  return (unit === 'st' && value > 0 ? '+' : '') + format.format(value) + ' ' + unit;
}

export function curveHeight({source, key, min, max, log}, value) {
  if (source === 'studio') return key === 'pitch' ? (value + 12) / 24 : value;
  if (min === max) return .5;
  return log ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);
}

function lane(source, key, label, unit, log, segments) {
  let min = Infinity, max = -Infinity;
  for (const segment of segments) {
    for (const {value} of segment) {
      min = Math.min(value, min);
      max = Math.max(value, max);
    }
  }
  if (unit === '%') { min = Math.min(0, min); max = Math.max(1, max); }
  if (unit === 'pan') { min = -1; max = 1; }
  return {source, key, label, unit, log, min, max, segments};
}

// Recipe views use the same point model, with the horizontal axis in local seconds.
export function laneValueAt(lane, beat) {
  // At shared clip boundaries the new slice wins. Never bridge two clips.
  const segment = lane.segments.findLast(s => s[0].beat <= beat && beat <= s.at(-1).beat);
  if (!segment) return null;
  let left = 0, right = segment.length - 1;
  while (left + 1 < right) {
    const mid = (left + right) >> 1;
    if (segment[mid].beat <= beat) left = mid;
    else right = mid;
  }
  const a = segment[left], b = segment[right];
  if (beat === a.beat) return a.value;
  if (beat === b.beat) return b.value;
  const t = (beat - a.beat) / (b.beat - a.beat);
  return lane.log ? a.value * (b.value / a.value) ** t : a.value + t * (b.value - a.value);
}

const layerControls = {
  level_db: ['Level', 'dB'], pan: ['Pan', 'pan'], lowpass_hz: ['Low-pass', 'Hz'],
};

export function recipeLanes(recipe) {
  const lanes = [];
  recipe?.layers?.forEach((layer, index) => {
    const start = layer.start ?? 0;
    const duration = layer.duration ?? (recipe.duration - start);
    for (const [key, [label, unit]] of Object.entries(layerControls)) {
      let pairs = layer.automation?.[key];
      if (key === 'pan' && !pairs && layer.pan_end != null && layer.pan_end !== (layer.pan ?? 0)) {
        pairs = [[0, layer.pan ?? 0], [duration, layer.pan_end]];
      }
      if (!pairs?.length) continue;
      const points = pairs.map(([time, value]) => ({beat: start + time, value}));
      if (pairs.at(-1)[0] < duration) points.push({beat: start + duration, value: points.at(-1).value});
      lanes.push({...lane('recipe', index + ':' + key, label, unit, unit === 'Hz', [points]), layer: index, pointCount: pairs.length});
    }
  });
  return lanes;
}

// Project one source envelope onto each audible slice. The end of the audio
// slice (not the end of the envelope) is the mirror axis for reversed clips.
function projectLane(project, track, duration, original, stretch = 1) {
  const secondsPerBeat = 60 / project.bpm;
  const from = track.offset;
  const points = original.segments[0];
  const segments = [];
  for (const bar of [...track.starts].sort((a, b) => a - b)) {
    const beats = 4 * Math.min(track.loopBars, project.bars - bar);
    const to = Math.min(duration, from + beats * secondsPerBeat);
    const start = Math.max(points[0].beat, from / stretch);
    const end = Math.min(points.at(-1).beat, to / stretch);
    if (end <= start) continue;
    const slice = [
      {beat: start, value: laneValueAt(original, start)},
      ...points.filter(p => p.beat > start && p.beat < end),
      {beat: end, value: laneValueAt(original, end)},
    ];
    if (track.reverse) slice.reverse();
    segments.push(slice.map(({beat, value}) => ({
      beat: Math.min(project.bars * 4, bar * 4 + (track.reverse ? to - beat * stretch : beat * stretch - from) / secondsPerBeat),
      value,
    })));
  }
  if (!segments.length) return null;
  return {...original, ...lane(original.source, original.key, original.label, original.unit, original.log, segments)};
}

export function trackCurves(project, track, voidCurves, trace) {
  const lanes = [];
  function place(duration, original, stretch) {
    const projected = projectLane(project, track, duration, original, stretch);
    if (projected) lanes.push(projected);
  }
  if (track.source.kind === 'wav') {
    for (const [key, points] of Object.entries(voidCurves?.lanes ?? {})) {
      if (!Object.hasOwn(voidParameters, key) || !points.length) continue;
      const [label, unit, log = false] = voidParameters[key];
      const segment = points.map(({at, value}) => ({beat: at, value}));
      if (segment[0].beat > 0) segment.unshift({beat: 0, value: segment[0].value});
      if (segment.at(-1).beat < voidCurves.duration) segment.push({beat: voidCurves.duration, value: segment.at(-1).value});
      place(voidCurves.duration, lane('void', key, label, unit, log, [segment]));
    }
    for (const {key, label, unit, points, smooth} of trace?.lanes ?? []) {
      const segment = points.map(([beat, value]) => ({beat, value}));
      place(trace.duration, {...lane('printed', key, label, unit, unit === 'Hz', [segment]), smooth});
    }
  } else {
    const recipe = track.source.recipe;
    const stretch = recipe?.effects?.stretch ?? 1;
    for (const original of recipeLanes(recipe)) {
      const label = (original.layer + 1) + ' · ' + original.label;
      place(recipe.duration * stretch, {...original, label, estimated: stretch !== 1}, stretch);
    }
  }
  return lanes.concat(studioCurves(project, track));
}

export function studioCurves(project, track) {
  const lanes = [];
  const end = project.bars * 4;
  for (const [key, label] of Object.entries(studioLabels)) {
    const points = track.fx?.automation?.[key];
    if (!points?.length) continue;
    const segment = [
      {beat: 0, value: effectAt(track.fx, key, 0)},
      ...points.filter(p => p.beat > 0 && p.beat < end),
      {beat: end, value: effectAt(track.fx, key, end)},
    ];
    lanes.push(lane('studio', key, label, key === 'pitch' ? 'st' : '%', false, [segment]));
  }
  return lanes;
}
