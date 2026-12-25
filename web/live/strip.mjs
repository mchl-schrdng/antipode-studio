import {createFxChain, prepareFx} from '../audio.js';
import {dspParams} from './set.mjs';

export function hold(param, at) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at);
  else {
    const current = param.value;
    param.cancelScheduledValues(at);
    param.setValueAtTime(current, at);
  }
}

export function ramp(param, value, at, duration = .012, from = param.value) {
  if (at === undefined) {
    param.value = value;
    return;
  }
  hold(param, at);
  // Anchor the new ramp even when the previous change was many bars ago.
  param.setValueAtTime(from, at);
  param.linearRampToValueAtTime(value, at + duration);
}

// Song tracks, groups and scene inserts share the same EQ, worklets and ramps.
export function createStrip(context) {
  const nodes = createFxChain(context, 2, true);
  const input = context.createBiquadFilter();
  input.type = 'highpass';
  input.Q.value = -3;
  input.frequency.value = 0;
  nodes.filter.frequency.value = context.sampleRate / 2;
  const controls = {
    highpass: input.frequency, filter: nodes.filter.frequency, q: nodes.filter.Q,
    pan: nodes.pan.pan, level: nodes.gain.gain,
  };
  let tail = input;
  for (const [key, type, hz] of [
    ['eqLow', 'lowshelf', 110], ['eqMid', 'peaking', 1000], ['eqHigh', 'highshelf', 7000],
  ]) {
    const eq = context.createBiquadFilter();
    eq.type = type;
    eq.frequency.value = hz;
    controls[key] = eq.gain;
    tail = tail.connect(eq);
  }
  tail.connect(nodes.input);
  return {input, controls, nodes};
}

export function adjustStrip(strip, params, beatSeconds, enabled, now) {
  const {nodes, controls, previous} = strip;
  const settings = dspParams(params);
  if (!nodes.morphSource) settings.fx.morph = 0;
  // A low-pass at Nyquist and a high-pass at zero give exact native bypass.
  if (params.filter === 100) settings.filter = nodes.filter.context.sampleRate / 2;
  if (!params.highpass) settings.highpass = 0;
  settings.fx.volume = enabled ? 1 : 0;
  settings.fx.cloudMacro = params.cloudLegacy ? 0 : 1;
  if (strip.history || params.cloud) settings.fx.cloudBeat = beatSeconds;
  if (nodes.fxKey !== JSON.stringify(settings.fx)) prepareFx(nodes, settings.fx, beatSeconds, now);
  for (const [key, param] of Object.entries(controls)) {
    if (previous?.[key] !== settings[key]) ramp(param, settings[key], now);
  }
  for (const [key, param] of Object.entries(nodes.fxParams)) {
    if (previous?.fx[key] !== settings.fx[key]) ramp(param, settings.fx[key], now);
  }
  strip.previous = settings;
  return settings;
}
