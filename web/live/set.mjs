import {cutoffHz, format, gainDb, loadSettings} from './session.mjs';

// Focus follows the three physical rows. The faders always control level.
export const effects = [
  ['filter', 'Filter', 100], ['highpass', 'Low cut'], ['q', 'Resonance'],
  ['eqLow', 'Lows', 50], ['eqMid', 'Mids', 50], ['eqHigh', 'Highs', 50],
  ['pan', 'Pan', 50], ['pitch', 'Pitch', 50],

  ['space', 'Space'], ['dub', 'Dub'], ['delay', 'Delay'], ['delayBeats', 'Division', 40],
  ['feedback', 'Feedback', 47], ['phaser', 'Phaser'], ['flanger', 'Flanger'], ['grain', 'Sweep'],

  ['freeze', 'Freeze'], ['resonator', 'Resonator'], ['resonatorRoot', 'Root', 18],
  ['resonatorChord', 'Chord'], ['cloud', 'Cloud'], ['cloudSize', 'Size', 26],
  ['cloudDensity', 'Density', 39], ['cloudSpray', 'Spread', 35],
].map(([key, label, initial = 0]) => ({key, label, initial}));

const initial = {level: 80, ...Object.fromEntries(effects.map(e => [e.key, e.initial]))};
const assignable = key => effects.some(e => e.key === key);
const storageKey = project => 'antipode.live.set.v1.' + project.id;
// Version 1 plans stored the placeholder as a name. Keep those slots
// available to Group by name without changing custom group labels.
export const groupName = (i, name) => name && name !== 'Groupe ' + (i + 1) ? name : 'Group ' + (i + 1);

export function validKnobs(knobs) {
  return Array.isArray(knobs) && knobs.length === 3 && new Set(knobs).size === 3 && [...knobs].every(assignable);
}

function channel(id, name, mute = false) {
  return {id, name, mute, solo: false, params: {...initial}, knobs: ['filter', 'space', 'dub']};
}

export function createSet(project) {
  return {
    tracks: project.tracks.map(t => ({...channel(t.id, t.name, t.muted), group: null})),
    groups: Array.from({length: 8}, (_, i) => channel('group:' + i, groupName(i))),
    monitor: .72,
  };
}

export function bankChannels(set, index) {
  if (!Number.isInteger(index) || index < 0) return [];
  if (index === Math.ceil(set.tracks.length / 8)) return set.groups;
  return set.tracks.slice(index * 8, index * 8 + 8);
}

export function bindKnob({knobs}, row, key) {
  if (!Number.isInteger(row) || row < 0 || row >= knobs.length || !assignable(key)) return false;
  const previous = knobs.indexOf(key);
  if (previous !== -1) knobs[previous] = knobs[row];
  knobs[row] = key;
  return true;
}

export function resetChannel(channel, muted = false) {
  Object.assign(channel.params, initial);
  channel.mute = muted;
  channel.solo = false;
}

export function audible({tracks, groups}, channel) {
  if (channel.mute || groups[channel.group]?.mute) return false;
  // Only an occupied bus can isolate a mix. A soloed track needs its bus open too.
  const selected = track => track.solo || !!groups[track.group]?.solo;
  if (!tracks.some(selected)) return true;
  if ('group' in channel) return selected(channel);
  return tracks.some(t => groups[t.group] === channel && selected(t));
}

export function restoreSet(project, saved) {
  const set = createSet(project);
  if (saved?.id !== undefined && saved.id !== project.id) return set;
  if (Number.isFinite(saved?.monitor) && saved.monitor >= 0 && saved.monitor <= 1) set.monitor = saved.monitor;
  for (const kind of ['tracks', 'groups']) {
    if (!Array.isArray(saved?.[kind])) continue;
    for (const [i, channel] of set[kind].entries()) {
      const source = saved[kind].find(entry => entry?.id === channel.id);
      if (!source) continue;
      if (typeof source.mute === 'boolean') channel.mute = source.mute;
      if (kind === 'tracks') {
        if (Number.isInteger(source.group) && set.groups[source.group]) channel.group = source.group;
      } else if (typeof source.name === 'string' && source.name.trim()) {
        channel.name = groupName(i, source.name.trim().slice(0, 32));
      }
      const {knobs} = source;
      if (validKnobs(knobs)) channel.knobs = [...knobs];
      for (const key of Object.keys(initial)) {
        const value = source.params?.[key];
        if (Number.isInteger(value) && value >= 0 && value <= 100) channel.params[key] = value;
      }
    }
  }
  return set;
}

export function loadSet(project) {
  let saved;
  if (project.id) {
    try { saved = JSON.parse(localStorage.getItem(storageKey(project))); }
    catch { /* A private browser or a corrupt snapshot must not block playback. */ }
  }
  const set = restoreSet(project, saved);
  if (!saved) set.monitor = loadSettings(project)?.monitor ?? set.monitor;
  return set;
}

export function saveSet(project, set) {
  if (!project.id) return false;
  // Keep only explicit mute overrides so future edits to the score remain audible.
  // Solo is always temporary, even on a group.
  const tracks = set.tracks.map(({id, group, knobs, params, mute}) => ({
    id, group, knobs, params,
    mute: mute === project.tracks.find(t => t.id === id)?.muted ? undefined : mute,
  }));
  const groups = set.groups.map(({id, name, knobs, params, mute}) => ({id, name, knobs, params, mute}));
  try {
    localStorage.setItem(storageKey(project), JSON.stringify({id: project.id, tracks, groups, monitor: set.monitor}));
    return true;
  } catch { return false; }
}

const divisions = [[.25, '1/16'], [.5, '1/8'], [.75, '1/8 ·'], [1, '1/4'], [1.5, '1/4 ·'], [2, '1/2']];
const roots = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const chords = [
  ['minor', 'Minor'], ['major', 'Major'], ['sus2', 'Sus2'], ['sus4', 'Sus4'], ['fifth', 'Fifth'],
  ['minor7', 'Min 7'], ['major7', 'Maj 7'], ['dom7', 'Dom 7'], ['dim', 'Diminished'],
];
const choice = (list, value) => list[Math.round(value * (list.length - 1) / 100)];
const highpassHz = value => 20 * 100 ** (value / 100);
const qDb = value => -3 + .12 * value;
const bipolar = value => (value - 50) * .24;
const feedbackPercent = value => Math.round(.75 * value);
const grainMs = value => Math.round(15 + 4.85 * value);
const density = value => Math.round(2 + .46 * value);

// The live low-pass and the Studio's modulated filter have separate paths.
export function dspParams(p) {
  return {
    level: 10 ** (gainDb(p.level) / 20), pan: (p.pan - 50) / 50,
    filter: cutoffHz(p.filter), highpass: highpassHz(p.highpass), q: qDb(p.q),
    eqLow: bipolar(p.eqLow), eqMid: bipolar(p.eqMid), eqHigh: bipolar(p.eqHigh),
    fx: {
      pitch: bipolar(p.pitch), filter: p.grain / 100,
      space: p.space / 100, dub: p.dub / 100, delay: p.delay / 100,
      delayBeats: choice(divisions, p.delayBeats)[0], feedback: feedbackPercent(p.feedback) / 100,
      phaser: p.phaser / 100, flanger: p.flanger / 100, freeze: p.freeze / 100,
      resonator: p.resonator / 100, resonatorRoot: choice(roots, p.resonatorRoot),
      resonatorChord: choice(chords, p.resonatorChord)[0],
      cloud: p.cloud / 100, cloudSize: grainMs(p.cloudSize) / 1000,
      cloudDensity: density(p.cloudDensity), cloudSpray: p.cloudSpray / 100,
    },
  };
}

const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1});
const signed = value => (value > 0 ? '+' : '') + number.format(value);

export function formatValue(key, value) {
  switch (key) {
    case 'filter': return value === 100 ? 'Open' : format(key, value);
    case 'highpass': return value === 0 ? 'Open' : Math.round(highpassHz(value)) + ' Hz';
    case 'q': return signed(qDb(value)) + ' dB';
    case 'eqLow': case 'eqMid': case 'eqHigh': return signed(bipolar(value)) + ' dB';
    case 'pitch': return signed(bipolar(value)) + ' st';
    case 'pan': return value === 50 ? 'Center' : Math.abs(value * 2 - 100) + (value < 50 ? ' L' : ' R');
    case 'delayBeats': return choice(divisions, value)[1];
    case 'feedback': return feedbackPercent(value) + '%';
    case 'resonatorRoot': return choice(roots, value).replace('#', '♯');
    case 'resonatorChord': return choice(chords, value)[1];
    case 'cloudSize': return grainMs(value) + ' ms';
    case 'cloudDensity': return density(value) + ' grains/s';
    default: return format(key, value);
  }
}
