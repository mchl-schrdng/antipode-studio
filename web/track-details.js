import {effectDefault} from './audio.js';
import {formatCurveValue, studioCurves, studioLabels, trackCurves} from './timeline-curves.js';

export const origins = {printed: 'Baked in', recipe: 'Antipode', void: 'Source', studio: 'Studio'};
const formatted = (unit, value) => formatCurveValue({unit}, value);

const seconds = value => formatted('s', value);

export function toneSettings(source) {
  const rows = [];
  if (source.highpass_hz > 0) rows.push(['High-pass', formatted('Hz', source.highpass_hz)]);
  if (source.lowpass_hz < 20000) rows.push(['Low-pass', formatted('Hz', source.lowpass_hz)]);
  if (source.fade_in > 0) rows.push(['Fade in', seconds(source.fade_in)]);
  if (source.fade_out > 0) rows.push(['Fade out', seconds(source.fade_out)]);
  return rows;
}

export function effectSettings(fx = {}) {
  const rows = toneSettings(fx);
  if (fx.spectral_tilt_db) rows.push(['Spectral tilt', formatted('dB/decade', fx.spectral_tilt_db)]);
  if (fx.drive > 1) rows.push(['Saturation', '× ' + formatted('', fx.drive).trim()]);
  if (fx.delay_mix) {
    rows.push(['Delay', formatted('%', fx.delay_mix)], ['Time', seconds(fx.delay_seconds ?? .375)],
      ['Feedback', formatted('%', fx.delay_feedback ?? .35)]);
  }
  if (fx.reverb_mix) {
    rows.push(['Reverb', formatted('%', fx.reverb_mix)], ['Decay', seconds(fx.reverb_seconds ?? 1.8)]);
  }
  if (fx.stretch > 1) {
    rows.push(['Stretch', '× ' + formatted('', fx.stretch)], ['Window', seconds(fx.stretch_window ?? .25)]);
  }
  return rows;
}

function mixSettings(track) {
  const settings = [
    {key: 'gain', label: 'Gain', value: formatted('dB', track.gainDb)},
    {key: 'pan', label: 'Pan', value: formatted('pan', track.pan)},
    {key: 'cutoff', label: 'Track filter', value: formatted('Hz', track.cutoff)},
  ];
  for (const [key, label] of Object.entries(studioLabels)) {
    const value = track.fx?.[key];
    if (value == null || value === effectDefault(key) || track.fx.automation?.[key]?.length) continue;
    settings.push({key, label, value: formatted(key === 'pitch' ? 'st' : '%', value), effect: true});
  }
  return settings;
}

export function describeTrack(project, track, sound, trace) {
  const lanes = trackCurves(project, track, sound?.voidCurves, trace);
  return details(track, sound, trace, lanes);
}

// Gain and effect gestures cannot change source geometry. Keep the existing
// projected curves so a continuous edit never resamples the original WAV.
export function updateMix(project, model) {
  const {track, sound, trace} = model;
  const source = model.lanes.filter(line => line.source !== 'studio');
  return details(track, sound, trace, source.concat(studioCurves(project, track)));
}

function details(track, sound, trace, lanes) {
  const recipe = track.source.recipe;
  const scope = JSON.stringify([track.id, track.source, sound?.traceToken]);
  for (const line of lanes) line.id ??= JSON.stringify([scope, line.source, line.key]);
  const mix = mixSettings(track);
  const fixed = recipe ? effectSettings(recipe.effects) : trace?.fixed ?? [];
  const sources = recipe ? [{name: track.name, recipe}] : trace?.sources ?? [];
  let warning = '';
  if (!recipe && trace?.state !== 'documented') {
    if (sound?.hasTrace && !trace) warning = 'Checking WAV…';
    else if (trace?.state === 'stale') warning = 'WAV changed · History hidden';
    else if (trace?.state === 'invalid') warning = 'Could not read history';
    else if (!sound) warning = 'WAV outside library';
    else if (!sound.voidCurves) warning = 'Incomplete history';
  }
  if (trace?.partial) warning = 'Unverified intermediate source';
  const summary = lanes.map(line => line.label);
  if (track.cutoff < 20000) summary.push('Filter ' + mix[2].value);
  for (const item of mix) if (item.effect) summary.push(item.label);
  if (track.pan) summary.push(mix[1].value);
  for (const [key] of fixed) summary.push(key);
  if (!summary.length) summary.push(...sources.map(source => source.name));
  if (warning) summary.unshift(warning);
  if (!summary.length) summary.push(recipe ? 'Antipode' : 'WAV');
  return {track, sound, trace, lanes, mix, fixed, warning, sources, summary};
}

// Selection and pins belong to this view only. They never enter track.fx or undo.
export class CurveSelection {
  constructor(mode = 'auto') {
    this.mode = mode;
    this.pins = [];
    this.choices = new Map();
  }

  focus(model) {
    return model?.lanes.find(line => line.id === this.choices.get(model.track.id)) ?? model?.lanes[0];
  }

  reconcile(models, active) {
    const ids = new Set(models.flatMap(model => model.lanes.map(line => line.id)));
    const hadPins = this.pins.length > 0;
    this.pins = this.pins.filter(id => ids.has(id));
    if (hadPins && !this.pins.length && this.mode === 'pins') this.mode = 'auto';
    for (const [track, id] of this.choices) if (!ids.has(id)) this.choices.delete(track);
    const current = this.focus(active);
    if (this.mode === 'auto' && current && this.pins.length === 2 && !this.pins.includes(current.id)) {
      this.pins.pop();
    }
  }

  visible(model, active) {
    const {mode, pins} = this;
    if (mode === 'off') return [];
    if (mode === 'all') return model.lanes;
    if (mode === 'auto' && model === active && !pins.length && !this.choices.has(model.track.id) &&
        model.lanes.length === 2 && model.lanes.filter(line => line.source === 'studio').length === 1) {
      return model.lanes;
    }
    const current = this.focus(active);
    return model.lanes.filter(line => pins.includes(line.id) || (mode === 'auto' && current === line));
  }

  choose(model, line) {
    this.choices.set(model.track.id, line.id);
    if (this.mode !== 'all') this.mode = 'auto';
  }

  toggle(line, active) {
    if (this.pins.includes(line.id)) {
      this.pins = this.pins.filter(id => id !== line.id);
      if (this.mode === 'pins' && !this.pins.length) this.mode = 'auto';
    } else {
      this.pins = [...this.pins.slice(0, 1), line.id];
      if (this.mode === 'off' || (this.mode === 'auto' && this.pins.length === 2 &&
          !this.pins.includes(this.focus(active)?.id))) this.mode = 'pins';
    }
  }
}

// Keep one request per sound version. A slow previous session must never
// decorate a replacement source or populate the new project's source menu.
export class TraceStore {
  #entries = new Map();

  constructor(fetchTrace, onChange) {
    this.fetchTrace = fetchTrace;
    this.onChange = onChange;
  }

  clear() { this.#entries.clear(); }

  get(sound) {
    if (!sound?.hasTrace) return;
    const {path, traceToken} = sound;
    const cached = this.#entries.get(path);
    if (cached && cached.token === traceToken) return cached.data;
    const entry = {token: traceToken};
    this.#entries.set(path, entry);
    this.fetchTrace(path).catch(() => ({state: 'invalid'})).then(data => {
      if (this.#entries.get(path) !== entry) return;
      entry.data = data;
      this.onChange(path);
    });
  }
}

// Keep the title, parameter count and diagnostic independent of the playhead.
export function trackSummary(model, current) {
  const {track, fixed, warning, sources, lanes, mix} = model;
  const control = current?.label.replace('Volume', 'Vol.');
  const filter = track.cutoff < 20000 ? 'Filter ' + mix[2].value : '';
  const effect = mix.find(item => item.effect);
  if (warning) {
    if (warning !== 'Incomplete history') return warning;
    const label = control || effect?.label || filter;
    return label ? label + ' · ' + warning : warning;
  }
  if (sources.length > 1) return sources.map(source => source.name).join(' · ');
  if (lanes.length === 2 && lanes[0].source !== 'studio' && lanes[1].source === 'studio') {
    const source = lanes[0].label;
    return source.charAt(0).toUpperCase() + source.slice(1) + ' · Studio ' + lanes[1].label;
  }
  const [name, value] = fixed[0] ?? [];
  const printed = name ? name + ' ' + value : '';
  const primary = control || filter || effect?.label;
  const secondary = printed || (primary !== filter && filter) || mix[0].value;
  return primary ? primary + ' · ' + secondary : printed || model.summary[0];
}
