import {barSeconds, renderLiveRegion} from '../audio.js';
import {assignableEffects, scenes as pilot, sourceId} from './session.mjs';

export const shortName = name => name.replace(/^\s*\d+[ ._-]+/, '').split(/\s+[—–-]\s+/)[0].trim() || name;
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const active = (track, region) => track.spans.some(span => overlaps(span, region));

// Prepared banks share two strips between alternate sources. Always read
// their titles from the local manifest, including in the MIDI panel.
export function preparedLabels(clips) {
  const lanes = [[1], [2], [3], [4], [5], [6,7], [8,10], [9]];
  const labels = lanes.map(slots => slots.map(slot => clips[sourceId(slot)].label));
  return {
    names: labels.map(titles => [...new Set(titles.map(shortName))].join(' / ')),
    sources: labels.map(titles => titles.join(' / ')),
  };
}

// Prepared banks may use any Mix assignment, including secondary controls.
export function prepareMatrix(bank, project) {
  const sources = project.tracks.map(track => track.name);
  const names = sources.map(shortName);
  const gestures = bank.macros.map(key => {
    if (key === 'gesture') return 'Dub';
    const effect = assignableEffects.find(fx => fx.key === key);
    if (!effect || ['filter','space','dub'].includes(key)) throw Error('Invalid Live macro.');
    return effect.label;
  });
  const scenes = bank.scenes.map(({name, slots}, i) => {
    slots.forEach((slot, column) => { bank.clips[sourceId(slot)].title = names[column]; });
    return {name, slots, key:pilot[i].key};
  });
  return {...bank, automatic:true, scenes, gestures, names, sources, previews:scenes[0].slots};
}

// A fixed column for each family throughout the set. Prefer the same name,
// then share a column with a track that is silent during this one's regions.
function columns(tracks) {
  const groups = Array.from({length: 8}, () => []);
  for (const track of tracks) {
    const cost = group => {
      if (group.some(item => item.name === track.name)) return -1;
      const overlaps = group.filter(item => track.spans.some(span => active(item, span)));
      return group.length + 32 * overlaps.length;
    };
    const best = groups.reduce((a, b) => cost(a) <= cost(b) ? a : b);
    best.push(track);
  }
  return groups;
}

// Sample the arrangement in chronological order. Within each fifth, prefer
// previously unheard sources over a second copy of a dense section.
export function planRegions(project, buffers) {
  const bar = barSeconds(project);
  const tracks = [];
  for (const track of project.tracks) {
    if (track.muted || !track.starts.length) continue;
    const source = buffers.get(track.id);
    if (!source) throw Error('Missing audio · ' + track.name);
    const length = Math.min(track.loopBars, (source.duration - track.offset) / bar);
    if (length <= 0) continue;
    const spans = track.starts.map(start => ({start, end: Math.min(project.bars, start + length)}));
    tracks.push({track, spans, name: shortName(track.name)});
  }
  if (!tracks.length) throw Error('Place an audible clip on the timeline to open Live.');
  // At most 40 stereo regions, each <= 10 s at 48 kHz, even at 40 BPM.
  const bars = [4, 2, 1].find(n => n <= project.bars && n * bar <= 10) ?? project.bars;
  const groups = columns(tracks);
  const options = [];
  const last = Math.ceil(project.bars - bars);
  for (let start = 0; start < last + bars; start += bars) {
    const region = {start: Math.min(start, last), end: Math.min(start + bars, project.bars)};
    const members = tracks.filter(t => active(t, region));
    if (members.length) options.push({...region, members});
  }
  const seen = new Set(), regions = [];
  const count = Math.min(5, options.length);
  for (let i = 0; i < count; i++) {
    const section = options.slice(Math.floor(i * options.length / count), Math.floor((i + 1) * options.length / count));
    const score = r => r.members.reduce((n, track) => n + (seen.has(track) ? 1 : 32), 0);
    const best = section.reduce((a, b) => score(a) >= score(b) ? a : b);
    best.members.forEach(t => seen.add(t));
    regions.push(best);
  }
  return {groups, regions, bars};
}

function shapeLoop(buffer) {
  // A tiny equal boundary taper prevents clicks without moving the downbeat.
  const peaks = Array(96).fill(0);
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    const ramp = Math.min(Math.floor(samples.length / 2), Math.round(.003 * buffer.sampleRate));
    for (let i = 0; i < ramp; i++) {
      samples[i] *= i / ramp;
      samples[samples.length - 1 - i] *= i / ramp;
    }
    for (let i = 0; i < samples.length; i++) {
      const bucket = Math.floor(i * peaks.length / samples.length);
      const magnitude = Math.abs(samples[i]);
      peaks[bucket] = Math.max(peaks[bucket], magnitude);
      peak = Math.max(peak, magnitude);
    }
  }
  return peak > .000001 ? peaks.map(n => n / peak) : null;
}

export async function arrange(project, buffers, {signal, progress, render = renderLiveRegion}) {
  const {groups, regions, bars} = planRegions(project, buffers);
  const clips = {}, scenes = [], previews = Array(8).fill(0);
  const names = groups.map(group => [...new Set(group.map(t => t.name))].join(' + ') || 'Unused');
  const sources = groups.map(group => group.map(t => t.track.name).join(' · ') || '—');
  const gestures = Array(8).fill('Dub echo');
  for (const region of regions) {
    const slots = [];
    for (const [i, group] of groups.entries()) {
      signal.throwIfAborted();
      const tracks = group.filter(t => region.members.includes(t)).map(t => t.track);
      let slot = 0;
      if (tracks.length) {
        progress('Preparing loops · Bar ' + (region.start + 1) + ' · Channel ' + (i + 1));
        signal.throwIfAborted();
        const buffer = await render({...project, tracks}, buffers, region.start, bars);
        signal.throwIfAborted();
        const peaks = shapeLoop(buffer);
        if (peaks) {
          slot = 100 + scenes.length * 8 + i;
          const title = [...new Set(tracks.map(t => shortName(t.name)))].join(' + ');
          clips[sourceId(slot)] = {peaks, buffer, bars, gainDb: 0, title, label: tracks.map(t => t.name).join(' + ')};
          previews[i] ||= slot;
        }
      }
      slots.push(slot);
    }
    if (!slots.some(Boolean)) continue;
    const name = 'Bar ' + String(region.start + 1).padStart(3, '0');
    scenes.push({name, key: pilot[scenes.length].key, slots});
  }
  if (!scenes.length) throw Error('No audible clips in these scenes. Check the levels and sources.');
  return {automatic: true, bpm: project.bpm, names, gestures, sources, scenes, previews, bars, clips};
}
