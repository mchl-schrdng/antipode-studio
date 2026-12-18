import {effectAt} from './audio.js';

const studioLabels = {
  volume: 'Volume',
  pitch: 'Pitch', delay: 'Délai', space: 'Espace', phaser: 'Phaser stéréo',
  filter: 'Filtre résonant', freeze: 'Gel granulaire', cloud: 'Nuage',
  resonator: 'Résonateur', flanger: 'Flanger', dub: 'Écho dub',
};
const voidParameters = {
  level: ['Niveau', '%'],
  'material.pitch': ['Pitch', 'dt'],
  'filter.cutoff': ['Coupure du filtre', 'Hz', true],
  'filter.resonance': ['Résonance', 'Q'],
  'granular.size': ['Taille des grains', 's', true],
  'granular.mix': ['Mix granulaire', '%'],
  'color.drive': ['Saturation', '%'],
  'color.fold': ['Wavefold', '%'],
  'space.mix': ['Espace', '%'],
  'space.reverb': ['Réverbération', '%'],
};

const format = new Intl.NumberFormat('fr-FR', {maximumFractionDigits: 3});
export function formatCurveValue({unit}, value) {
  if (unit === '%') return format.format(value * 100) + ' %';
  if (unit === 'Hz' && value >= 1000) return format.format(value / 1000) + ' kHz';
  return (unit === 'dt' && value > 0 ? '+' : '') + format.format(value) + ' ' + unit;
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
  if (key === 'level') { min = 0; max = 1; }
  return {source, key, label, unit, log, min, max, segments};
}

function sourceValue(points, seconds, log) {
  let before = points[0];
  if (seconds <= before.at) return before.value;
  for (const after of points) {
    if (seconds === after.at) return after.value;
    if (seconds < after.at) {
      const t = (seconds - before.at) / (after.at - before.at);
      return log ? before.value * (after.value / before.value) ** t : before.value + (after.value - before.value) * t;
    }
    before = after;
  }
  return before.value;
}

function sourceSegments(project, track, duration, points, log) {
  const secondsPerBeat = 60 / project.bpm;
  const from = track.offset;
  const segments = [];
  for (const bar of track.starts) {
    const beats = 4 * Math.min(track.loopBars, project.bars - bar);
    const to = Math.min(duration, from + beats * secondsPerBeat);
    if (to <= from) continue;
    const window = [
      {at: from, value: sourceValue(points, from, log)},
      ...points.filter(p => p.at > from && p.at < to),
      {at: to, value: sourceValue(points, to, log)},
    ];
    // Audio reverses this slice, including the shorter slice in a partial final bar.
    if (track.reverse) window.reverse();
    segments.push(window.map(({at, value}) => ({
      beat: Math.min(project.bars * 4, bar * 4 + (track.reverse ? to - at : at - from) / secondsPerBeat),
      value,
    })));
  }
  return segments;
}

export function trackCurves(project, track, voidCurves) {
  const lanes = [];
  if (voidCurves && track.source.kind === 'wav') {
    for (const [key, points] of Object.entries(voidCurves.lanes)) {
      if (!Object.hasOwn(voidParameters, key) || !points.length) continue;
      const [label, unit, log = false] = voidParameters[key];
      const segments = sourceSegments(project, track, voidCurves.duration, points, log);
      if (segments.length) lanes.push(lane('void', key, label, unit, log, segments));
    }
  }
  const end = project.bars * 4;
  for (const [key, label] of Object.entries(studioLabels)) {
    const points = track.fx?.automation?.[key];
    if (!points?.length) continue;
    const segment = [
      {beat: 0, value: effectAt(track.fx, key, 0)},
      ...points.filter(p => p.beat > 0 && p.beat < end),
      {beat: end, value: effectAt(track.fx, key, end)},
    ];
    lanes.push(lane('studio', key, label, key === 'pitch' ? 'dt' : '%', false, [segment]));
  }
  return lanes;
}
