import {freezeSeed} from './grains.js';

const SAMPLE_RATE = 48000;
export const FADE = 0.006;
const NORMAL_LEVEL = 0.78;
const LOOKAHEAD = 0.3;
const reversedBuffers = new WeakMap();

// Soft ceiling curve mapped over [-2.0, +2.0] via a 0.5x pre-scale:
// strictly linear (zero distortion) up to 0.78 (-2.16 dBFS), then C1-smooth tanh to 0.92 (-0.72 dBFS).
const LIMITER_PRESCALE = 0.5;
const limitingCurve = Float32Array.from({length: 4097}, (_, index) => {
  const sample = (index / 2048 - 1) / LIMITER_PRESCALE;
  const magnitude = Math.abs(sample);
  const knee = 0.78;
  const span = 0.14;
  return magnitude <= knee ? sample : Math.sign(sample) * (knee + span * Math.tanh((magnitude - knee) / span));
});

export function barSeconds(project) {
  return 240 / project.bpm;
}

function sourceSlice(buffer, offset, duration) {
  const rate = buffer.sampleRate;
  const start = Math.min(buffer.length, Math.max(0, Math.round(offset * rate)));
  const length = Math.min(buffer.length - start, Math.max(0, Math.round(duration * rate)));
  return {start, length};
}

function reverseBuffer(context, buffer) {
  if (!reversedBuffers.has(buffer)) {
    const reversed = context.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      reversed.getChannelData(channel).set(buffer.getChannelData(channel));
      reversed.getChannelData(channel).reverse();
    }
    reversedBuffers.set(buffer, reversed);
  }
  return reversedBuffers.get(buffer);
}

const workletModules = new WeakMap();
const workletsReady = new WeakSet();
const roomBuffers = new WeakMap();

export function hasWorklets(context) {
  return workletsReady.has(context);
}

function loadWorklets(context) {
  if (!context.audioWorklet) return;
  if (!workletModules.has(context)) {
    const request = context.audioWorklet.addModule(new URL('./pitch.js', import.meta.url))
      .then(() => workletsReady.add(context))
      .catch(() => { workletModules.delete(context); });
    workletModules.set(context, request);
  }
  return workletModules.get(context);
}

function roomImpulse(context) {
  if (roomBuffers.has(context)) return roomBuffers.get(context);
  const rate = context.sampleRate;
  const impulse = context.createBuffer(2, Math.ceil(2.8 * rate), rate);
  let seed = 31;
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let smooth = 0, energy = 0;
    for (let i = Math.round(.017 * rate); i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      smooth += .34 * (seed / 2147483648 - 1 - smooth);
      data[i] = smooth * (1 - i / data.length) ** 3;
      energy += data[i] * data[i];
    }
    const scale = .70 / Math.sqrt(energy);
    for (let i = 0; i < data.length; i++) data[i] *= scale;
    data[Math.round((.019 + ch * .003) * rate)] += .29;
    data[Math.round((.043 - ch * .005) * rate)] += .17;
  }
  roomBuffers.set(context, impulse);
  return impulse;
}

export function effectDefault(name) {
  return name === 'volume' ? 1 : 0;
}

function hasEffect(fx, name) {
  const base = effectDefault(name);
  return Boolean((fx?.[name] ?? base) !== base || fx?.automation?.[name]?.some(point => point.value !== base));
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const VOICINGS = {
  minor: [0, 7, 15, 19], major: [0, 7, 16, 19], fifth: [0, 7, 12, 19],
  sus2: [0, 7, 14, 19], sus4: [0, 7, 17, 19], dim: [0, 6, 15, 18],
  minor7: [0, 7, 15, 22], major7: [0, 7, 16, 23], dom7: [0, 7, 16, 22],
};

export function resonatorPitches(root = 'D', chord = 'minor') {
  const midi = 48 + NOTE_NAMES.indexOf(root);
  return VOICINGS[chord].map(interval => 440 * 2 ** ((midi + interval - 69) / 12));
}

function prepareResonator(nodes, fx, now) {
  const context = nodes.filter.context;
  const fresh = !nodes.resonator;
  if (fresh) {
    const wet = context.createGain();
    wet.gain.value = 0;
    wet.connect(nodes.pan);
    // Keep the existing dry path and crossfade towards the resonant modes with one AudioParam.
    const subtractDry = context.createGain();
    subtractDry.gain.value = -.75;
    nodes.filter.connect(subtractDry).connect(wet);
    nodes.resonator = Array.from({length: 12}, (_, index) => {
      const mode = context.createBiquadFilter();
      mode.type = 'bandpass';
      const level = context.createGain();
      level.gain.value = 2.7 / (1 + index % 3);
      nodes.filter.connect(mode).connect(level).connect(wet);
      return mode;
    });
    nodes.fxParams.resonator = wet.gain;
  }
  const root = fx?.resonatorRoot ?? 'D', chord = fx?.resonatorChord ?? 'minor';
  if (nodes.root === root && nodes.chord === chord) return;
  const pitches = resonatorPitches(root, chord);
  nodes.resonator.forEach((mode, index) => {
    const harmonic = 1 + index % 3;
    const hz = pitches[Math.floor(index / 3)] * harmonic;
    const q = hz / (7 + harmonic * 1.4);
    if (fresh) {
      mode.frequency.value = hz;
      mode.Q.value = q;
    } else {
      mode.frequency.setTargetAtTime(hz, now, .018);
      mode.Q.setTargetAtTime(q, now, .018);
    }
  });
  nodes.root = root;
  nodes.chord = chord;
}

function connectDub(nodes, beatSeconds) {
  const context = nodes.filter.context;
  const send = context.createGain();
  send.gain.value = 0;
  const first = context.createDelay(2), second = context.createDelay(2);
  first.delayTime.value = second.delayTime.value = .75 * beatSeconds;
  const dark = context.createBiquadFilter(), lowCut = context.createBiquadFilter();
  dark.type = 'lowpass'; dark.frequency.value = 2500; dark.Q.value = -2;
  lowCut.type = 'highpass'; lowCut.frequency.value = 190; lowCut.Q.value = -3;
  const feedback = context.createGain();
  feedback.gain.value = .49;
  nodes.send.connect(send).connect(first).connect(dark).connect(lowCut).connect(second).connect(feedback).connect(first);
  for (const [tap, pan, amount] of [[lowCut, -.64, .68], [second, .64, .50]]) {
    const panner = context.createStereoPanner(), level = context.createGain();
    panner.pan.value = pan;
    level.gain.value = amount;
    tap.connect(panner).connect(level).connect(nodes.gain);
  }
  nodes.dubFeedback = feedback;
  nodes.fxParams.dub = send.gain;
}

const textureEffects = ['phaser', 'filter', 'flanger', 'cloud'];
const performanceEffects = ['morph', 'rift', 'gong', 'spectre', 'warp'];

export function prepareFx(nodes, fx, beatSeconds, now) {
  const {context} = nodes.filter;
  if (nodes.resonator || hasEffect(fx, 'resonator')) prepareResonator(nodes, fx, now);
  if (!nodes.dubFeedback && hasEffect(fx, 'dub')) connectDub(nodes, beatSeconds);
  const live = fx?.cloudMacro !== undefined;
  const shape = textureEffects.some(name => hasEffect(fx, name))
    || (live && performanceEffects.some(name => hasEffect(fx, name)));
  if ((shape || hasEffect(fx, 'freeze')) && !workletsReady.has(context)) {
    throw new Error('This effect requires the Studio audio module. Reload the page to enable it.');
  }
  // Only occupied Live strips request history before the first Cloud gesture.
  const history = fx?.cloudBeat !== undefined && hasWorklets(context);
  const newTexture = (shape || history) && !nodes.texture;
  if (newTexture) {
    nodes.texture = new AudioWorkletNode(context, 'antipode-texture', {
      numberOfInputs: nodes.morphSource ? 2 : 1,
      outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
      processorOptions: {liveBeat: live ? beatSeconds : 0},
    });
    nodes.pan.disconnect(nodes.send);
    nodes.pan.connect(nodes.texture).connect(nodes.send);
    for (const name of textureEffects) nodes.fxParams[name] = nodes.texture.parameters.get(name);
    nodes.clockOffset = nodes.texture.parameters.get('clockOffset');
    if (live) {
      nodes.morphSource?.connect(nodes.texture, 0, 1);
      for (const key of performanceEffects) nodes.fxParams[key] = nodes.texture.parameters.get(key);
      nodes.warpOrigin = nodes.texture.parameters.get('warpOrigin');
    }
  }
  if (nodes.texture) {
    if (history && fx.cloudBeat !== nodes.fx?.cloudBeat) {
      nodes.texture.parameters.get('cloudBeat').value = fx.cloudBeat;
    }
    for (const [key, fallback] of [
      ['cloudSize', .14], ['cloudDensity', 20], ['cloudSpray', .35], ['cloudJitter', 0], ['cloudMacro', 0],
    ]) {
      const param = nodes.texture.parameters.get(key);
      const value = fx?.[key] ?? fallback;
      if (newTexture || now === undefined) param.value = value;
      else param.setTargetAtTime(value, now, .018);
    }
  }
  if (!nodes.pitch && hasEffect(fx, 'pitch')) {
    if (!workletsReady.has(context)) throw new Error('Pitch requires the Studio audio module. Reload the page to enable it.');
    nodes.pitch = new AudioWorkletNode(context, 'antipode-pitch', {
      outputChannelCount: [nodes.channels], channelCount: nodes.channels, channelCountMode: 'explicit',
      processorOptions: {liveInsertion: now !== undefined},
    });
    nodes.input.disconnect(nodes.filter);
    nodes.input.connect(nodes.pitch).connect(nodes.filter);
    nodes.fxParams.pitch = nodes.pitch.parameters.get('semitones');
  }
  const newEcho = !nodes.echo && hasEffect(fx, 'delay');
  if (newEcho) {
    nodes.echo = context.createDelay(3.1);
    const damp = context.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 4700;
    damp.Q.value = -6;
    nodes.feedback = context.createGain();
    const wet = context.createGain();
    wet.gain.value = 0;
    nodes.send.connect(nodes.echo).connect(damp).connect(wet).connect(nodes.gain);
    damp.connect(nodes.feedback).connect(nodes.echo);
    nodes.fxParams.delay = wet.gain;
  }
  if (nodes.echo) {
    const time = (fx?.delayBeats ?? .75) * beatSeconds;
    const feedback = fx?.feedback ?? .35;
    if (newEcho || now === undefined) {
      nodes.echo.delayTime.value = time;
      nodes.feedback.gain.value = feedback;
    } else {
      nodes.echo.delayTime.setTargetAtTime(time, now, .018);
      nodes.feedback.gain.setTargetAtTime(feedback, now, .012);
    }
  }
  if (!nodes.room && hasEffect(fx, 'space')) {
    nodes.room = context.createConvolver();
    nodes.room.normalize = false;
    nodes.room.buffer = roomImpulse(context);
    const roomHpf = context.createBiquadFilter();
    roomHpf.type = 'highpass';
    roomHpf.frequency.value = 210;
    roomHpf.Q.value = 0.707;
    const roomLpf = context.createBiquadFilter();
    roomLpf.type = 'lowpass';
    roomLpf.frequency.value = 6200;
    roomLpf.Q.value = 0.707;
    const wet = context.createGain();
    wet.gain.value = 0;
    nodes.send.connect(nodes.room).connect(roomHpf).connect(roomLpf).connect(wet).connect(nodes.gain);
    nodes.fxParams.space = wet.gain;
  }
  nodes.fx = fx;
  nodes.fxKey = JSON.stringify(fx);
}

export function effectAt(fx, name, beat) {
  return curveValue(fx?.[name] ?? effectDefault(name), fx?.automation?.[name] ?? [], beat);
}

export function curveValue(value, points, beat) {
  let previousBeat = 0;
  for (const point of points) {
    if (point.beat > beat) return value + (point.value - value) * (beat - previousBeat) / (point.beat - previousBeat);
    previousBeat = point.beat;
    value = point.value;
  }
  return value;
}

function scheduleFx(nodes, from, end, when, beatSeconds, beatOffset) {
  const beginBeat = from / beatSeconds + beatOffset;
  const endBeat = end / beatSeconds + beatOffset;
  nodes.clockOffset?.setValueAtTime(beginBeat * beatSeconds - when, when);
  for (const [name, param] of Object.entries(nodes.fxParams)) {
    param.setValueAtTime(effectAt(nodes.fx, name, beginBeat), when);
    for (const point of nodes.fx?.automation?.[name] ?? []) {
      if (point.beat <= beginBeat) continue;
      const beat = Math.min(point.beat, endBeat);
      const value = beat === point.beat ? point.value : effectAt(nodes.fx, name, beat);
      param.linearRampToValueAtTime(value, when + (beat - beginBeat) * beatSeconds);
      if (beat === endBeat) break;
    }
  }
}

function setTrack(nodes, track, now) {
  const gain = track.muted ? 0 : 10 ** (track.gainDb / 20);
  const cutoff = Math.min(track.cutoff, nodes.filter.context.sampleRate / 2 - 1);
  for (const [param, value] of [[nodes.gain.gain, gain], [nodes.pan.pan, track.pan], [nodes.filter.frequency, cutoff]]) {
    if (now === undefined) param.value = value;
    else param.setTargetAtTime(value, now, 0.012);
  }
}

function createMasterChain(context, destination, enabled) {
  const input = context.createGain();
  if (typeof context.createBiquadFilter !== 'function'
    || typeof context.createChannelSplitter !== 'function'
    || typeof context.createChannelMerger !== 'function'
    || typeof context.createDynamicsCompressor !== 'function') {
    input.connect(destination);
    return { input, dry: null, wet: null };
  }
  const dry = context.createGain();
  const wet = context.createGain();
  dry.gain.value = enabled ? 0 : 1;
  wet.gain.value = enabled ? 1 : 0;

  // Subsonic clean-up (28 Hz) + true phase-coherent Mid/Side mono-sub below 150 Hz.
  const hpf = context.createBiquadFilter();
  hpf.type = 'highpass';
  hpf.frequency.value = 28;
  hpf.Q.value = 0.707;

  const split = context.createChannelSplitter(2);
  const merge = context.createChannelMerger(2);
  const mid = context.createGain();
  mid.gain.value = 0.5;
  const sideSum = context.createGain();
  sideSum.gain.value = 0.5;
  const invR = context.createGain();
  invR.gain.value = -1;
  const sideHpf = context.createBiquadFilter();
  sideHpf.type = 'highpass';
  sideHpf.frequency.value = 150;
  sideHpf.Q.value = 0.707;
  const sideInv = context.createGain();
  sideInv.gain.value = -1;
  const outL = context.createGain();
  const outR = context.createGain();

  split.connect(mid, 0);
  split.connect(mid, 1);
  split.connect(sideSum, 0);
  split.connect(invR, 1);
  invR.connect(sideSum);
  sideSum.connect(sideHpf);

  mid.connect(outL);
  sideHpf.connect(outL);
  mid.connect(outR);
  sideHpf.connect(sideInv).connect(outR);
  outL.connect(merge, 0, 0);
  outR.connect(merge, 0, 1);

  // Balanced, silky mastering EQ: cleans mud without hyping harsh upper-mids.
  const eqSpecs = [
    ['lowshelf', 85, -1.2, 0.7],
    ['peaking', 175, -1.5, 1.1],
    ['peaking', 330, -1.8, 1.2],
    ['peaking', 1400, 0.8, 0.8],
    ['peaking', 3200, -0.6, 1.0],
    ['highshelf', 9500, 0.9, 0.7],
  ];
  let tail = merge;
  for (const [type, freq, gain, q] of eqSpecs) {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = freq;
    node.gain.value = gain;
    node.Q.value = q;
    tail.connect(node);
    tail = node;
  }

  // Gentle glue bus compensated for WebAudio DynamicsCompressorNode internal auto-makeup.
  const comp = context.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 14;
  comp.ratio.value = 1.8;
  comp.attack.value = 0.03;
  comp.release.value = 0.18;
  const makeup = context.createGain();
  makeup.gain.value = 0.80;

  input.connect(dry).connect(destination);
  input.connect(hpf).connect(split);
  tail.connect(comp).connect(makeup).connect(wet).connect(destination);
  return { input, dry, wet };
}

// Shared, protected stereo sum for the arrangement and the performance desk.
export function createMixOutput(context, masterEnabled) {
  const level = context.createGain();
  const preLimiter = context.createGain();
  const limiter = context.createWaveShaper();
  level.gain.value = NORMAL_LEVEL;
  preLimiter.gain.value = LIMITER_PRESCALE;
  limiter.curve = limitingCurve;
  limiter.oversample = '4x';

  // Fast transparent peak guard before the 4x-oversampled soft ceiling prevents buzz on hot climaxes.
  let limiterEntry = preLimiter;
  if (typeof context.createDynamicsCompressor === 'function') {
    const guard = context.createDynamicsCompressor();
    guard.threshold.value = -2.2;
    guard.knee.value = 2.0;
    guard.ratio.value = 16;
    guard.attack.value = 0.002;
    guard.release.value = 0.12;
    const guardTrim = context.createGain();
    guardTrim.gain.value = 0.92;
    guard.connect(guardTrim).connect(preLimiter);
    limiterEntry = guard;
  }
  preLimiter.connect(limiter);

  const master = createMasterChain(context, limiterEntry, masterEnabled);
  level.connect(master.input);
  return {level, limiter, master};
}

function makeMix(context, project, buffers, liveBus, masterEnabled) {
  const live = Boolean(liveBus);
  const {level, limiter, master} = createMixOutput(context, masterEnabled);
  let analyser = null;
  if (live && typeof context.createAnalyser === 'function') {
    analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;
    limiter.connect(analyser).connect(liveBus);
  } else {
    limiter.connect(liveBus ?? context.destination);
  }
  return {level, limiter, master, analyser, ...makeTracks(context, project, buffers, level, live)};
}

export function createFxChain(context, channels, history) {
  const filter = context.createBiquadFilter();
  const pan = context.createStereoPanner();
  const gain = context.createGain();
  const volumeGain = context.createGain();
  volumeGain.gain.value = 1;
  filter.type = "lowpass";
  filter.Q.value = 0;
  filter.connect(pan);
  gain.connect(volumeGain);
  // Before pitch and pan, the hold can capture native channels and its frozen note stays playable.
  const liveHistory = workletsReady.has(context) && history;
  const hold = liveHistory ? new AudioWorkletNode(context, 'antipode-hold', {
    outputChannelCount: [channels], channelCount: channels, channelCountMode: 'explicit',
  }) : null;
  const input = hold ?? context.createGain();
  input.connect(filter);
  const send = context.createGain();
  pan.connect(send).connect(gain);
  const nodes = {input, hold, filter, pan, send, gain, volumeGain, channels, fxParams: {volume: volumeGain.gain}};
  if (hold) nodes.fxParams.freeze = hold.parameters.get('freeze');
  return nodes;
}

export function releaseFx(nodes) {
  nodes.feedback?.disconnect();
  nodes.dubFeedback?.disconnect();
  nodes.pitch?.port.postMessage('stop');
  nodes.hold?.port.postMessage('stop');
  nodes.texture?.port.postMessage('stop');
  if (nodes.texture) nodes.morphSource?.disconnect(nodes.texture);
  nodes.texture?.disconnect();
  nodes.input.disconnect();
  nodes.pan.disconnect();
  nodes.volumeGain.disconnect();
  nodes.room?.disconnect();
}

export function makeTracks(context, project, buffers, level, live) {
  const tracks = new Map();
  const clips = [];
  const bar = barSeconds(project);
  const duration = bar * project.bars;
  try {
    for (const track of project.tracks) {
      const source = buffers.get(track.id);
      if (!source || !track.starts.length) continue;
      const nodes = createFxChain(context, source.numberOfChannels, live || hasEffect(track.fx, 'freeze'));
      const {input, volumeGain} = nodes;
      if (level) volumeGain.connect(level);
      tracks.set(track.id, nodes);
      prepareFx(nodes, track.fx, bar / 4);
      setTrack(nodes, track);
      const buffer = track.reverse ? reverseBuffer(context, source) : source;
      for (const at of track.starts) {
        const start = at * bar;
        const span = Math.min(track.loopBars * bar, duration - start);
        const slice = sourceSlice(source, track.offset, span);
        if (!slice.length) continue;
        const first = track.reverse ? source.length - slice.start - slice.length : slice.start;
        clips.push({start, fade: FADE, duration: slice.length / source.sampleRate, offset: first / source.sampleRate, buffer, input});
      }
    }
  } catch (error) {
    for (const nodes of tracks.values()) releaseFx(nodes);
    throw error;
  }
  return {tracks, clips, duration, beatSeconds: bar / 4, voices: new Map()};
}

// A Live stem uses the same clip boundaries, reverse, automation and effects as
// the arrangement. Sum before the master so protection only runs once, in Live.
export async function renderLiveRegion(project, buffers, startBar, bars) {
  const bar = barSeconds(project);
  const start = startBar * bar;
  const duration = bars * bar;
  const context = new OfflineAudioContext(2, Math.round(duration * SAMPLE_RATE), SAMPLE_RATE);
  if (needsWorklets(project)) {
    await loadWorklets(context);
    if (!workletsReady.has(context)) throw Error('Audio effects are unavailable for this scene.');
  }
  const mix = makeTracks(context, project, buffers, context.destination, false);
  for (const nodes of mix.tracks.values()) {
    scheduleFx(nodes, start, start + duration, 0, mix.beatSeconds, 0);
  }
  for (const clip of mix.clips) {
    if (clip.start >= start + duration || clip.start + clip.duration <= start) continue;
    trigger(context, mix, clip, Math.max(0, clip.start - start), Math.max(0, start - clip.start));
  }
  return context.startRendering();
}

function needsWorklets(project) {
  return project.tracks.some(track =>
    ['pitch', 'phaser', 'filter', 'flanger', 'freeze', 'cloud'].some(name => hasEffect(track.fx, name)));
}

function trigger(context, mix, clip, when, skipped = 0, limit = Infinity) {
  const length = Math.min(clip.duration - skipped, limit);
  // A rounded clip can overshoot the next downbeat by less than half a sample.
  if (Math.round(length * clip.buffer.sampleRate) <= 0) return;
  const source = context.createBufferSource();
  const fade = context.createGain();
  const envelope = Math.min(FADE, length / 2);
  source.buffer = clip.buffer;
  source.connect(fade).connect(clip.input);
  fade.gain.setValueAtTime(0, when);
  fade.gain.linearRampToValueAtTime(1, when + envelope);
  fade.gain.setValueAtTime(1, when + length - envelope);
  fade.gain.linearRampToValueAtTime(0, when + length);
  source.start(when, clip.offset + skipped, length);
  mix.voices.set(source, {when, end: when + length, gain: fade.gain});
  source.onended = () => {
    source.disconnect();
    fade.disconnect();
    mix.voices.delete(source);
  };
}

export function stereoWav(rate, frames, pcm) {
  const header = new DataView(new ArrayBuffer(44));
  function tag(offset, text) {
    for (let i = 0; i < text.length; i++) header.setUint8(offset + i, text.charCodeAt(i));
  }
  tag(0, 'RIFF');
  header.setUint32(4, 36 + 4 * frames, true);
  tag(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, 4 * rate, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  tag(36, 'data');
  header.setUint32(40, 4 * frames, true);
  return new Blob([header, pcm], {type: 'audio/wav'});
}

function waveFile(buffer) {
  const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
  const view = new DataView(new ArrayBuffer(buffer.length * 4));
  for (let index = 0; index < buffer.length; index++) {
    for (let channel = 0; channel < 2; channel++) {
      const sample = Math.max(-32768, Math.min(32767, Math.round(channels[channel][index] * 32768)));
      view.setInt16(index * 4 + channel * 2, sample, true);
    }
  }
  return stereoWav(SAMPLE_RATE, buffer.length, view);
}

function clipHasSound(clip, from, to) {
  const start = Math.max(clip.start, from), end = Math.min(clip.start + clip.duration, to);
  if (end <= start) return false;
  const region = sourceSlice(clip.buffer, clip.offset + start - clip.start, end - start);
  return rangePeak(peakTable(clip.buffer), region.start, region.start + region.length) > 1e-5;
}

export function seedFreeze(mix, position, rate, automationOffsetBeats = 0) {
  if (position <= 0) return;
  for (const nodes of mix.tracks.values()) {
    const beat = position / mix.beatSeconds + automationOffsetBeats;
    if (!nodes.hold || !effectAt(nodes.fx, 'freeze', beat)) continue;
    let onsetBeat = 0;
    for (const point of nodes.fx.automation?.freeze ?? []) {
      if (point.beat > beat) break;
      if (!point.value) onsetBeat = point.beat;
    }
    const seed = freezeSeed(mix.clips.filter(clip => clip.input === nodes.input),
      Math.max(0, onsetBeat - automationOffsetBeats) * mix.beatSeconds, position,
      rate, nodes.channels, clipHasSound);
    if (seed) nodes.hold.port.postMessage(seed, seed.channels.map(channel => channel.buffer));
  }
}

// The first pass may include the intro. Each later pass visits only the
// selected region. All starts and automation derive from one audio clock.
export function schedulePlayback(context, session, lookahead = LOOKAHEAD) {
  const {mix, loop, offset, when, automationOffsetBeats = 0} = session;
  const start = loop?.start ?? 0, end = loop?.end ?? mix.duration;
  const width = end - start;
  const now = offset + (context.currentTime - when);
  const from = Math.max(session.through, now);
  const until = Math.min(loop ? Infinity : end, now + lookahead);
  if (until <= from) return;
  const first = Math.max(0, Math.floor((from - start) / width));
  const last = Math.max(0, Math.ceil((until - start) / width) - 1);
  for (let cycle = first; cycle <= last; cycle++) {
    const base = cycle * width;
    const local = Math.max(cycle ? start : 0, from - base);
    const entering = cycle > session.fxCycle;
    if (entering) {
      for (const nodes of mix.tracks.values()) {
        scheduleFx(nodes, local, end, when + (base + local - offset), mix.beatSeconds, automationOffsetBeats);
      }
      session.fxCycle = cycle;
    }
    for (const clip of mix.clips) {
      if (clip.start >= end || base + clip.start >= until || clip.start + clip.duration <= local) continue;
      if (!entering && base + clip.start < session.through) continue;
      const actual = Math.max(clip.start, local);
      trigger(context, mix, clip, when + (base + actual - offset), actual - clip.start, end - actual);
    }
  }
  session.through = until;
}

export class StudioAudio {
  constructor() {
    this.pending = new Map();
    this.cache = new Map();
    this.lastPosition = 0;
    this.masterEnabled = false;
  }

  setMaster(enabled) {
    this.masterEnabled = Boolean(enabled);
    const master = this.session?.mix?.master;
    if (!master?.dry || !master?.wet || !this.context) return;
    const now = this.context.currentTime;
    master.dry.gain.setTargetAtTime(this.masterEnabled ? 0 : 1, now, 0.015);
    master.wet.gain.setTargetAtTime(this.masterEnabled ? 1 : 0, now, 0.015);
  }

  meter() {
    const analyser = this.session?.mix?.analyser;
    if (!analyser) return null;
    this._timeData ??= new Float32Array(analyser.fftSize);
    this._freqData ??= new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatTimeDomainData(this._timeData);
    analyser.getFloatFrequencyData(this._freqData);

    let peak = 0;
    for (let i = 0; i < this._timeData.length; i++) {
      const abs = Math.abs(this._timeData[i]);
      if (abs > peak) peak = abs;
    }
    const peakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -60;

    const binHz = analyser.context.sampleRate / analyser.fftSize;
    let low = 0, mid = 0, high = 0;
    for (let i = 1; i < this._freqData.length; i++) {
      const hz = i * binHz;
      if (hz > 16000) break;
      const db = this._freqData[i];
      if (!Number.isFinite(db) || db < -90) continue;
      const energy = 10 ** (db / 10);
      if (hz < 250) low += energy;
      else if (hz < 2000) mid += energy;
      else high += energy;
    }
    const total = low + mid + high;
    const lowPct = total > 0 ? Math.min(1, (low / total) * 1.15) : 0;
    const midPct = total > 0 ? Math.min(1, Math.sqrt(mid / total) * 1.15) : 0;
    const highPct = total > 0 ? Math.min(1, Math.cbrt(high / total) * 0.9) : 0;
    const state = peakDb > -1.0 ? 'hot' : peakDb > -4.5 ? 'warm' : peakDb > -55 ? 'ok' : 'idle';
    return { peakDb, lowPct, midPct, highPct, state };
  }

  async wake() {
    this.context ??= new AudioContext({sampleRate: SAMPLE_RATE});
    await Promise.all([
      this.context.state !== "running" ? this.context.resume() : undefined,
      loadWorklets(this.context),
    ]);
  }

  // Keep the post-limiter feed across transport stops, seeks and live mix rebuilds.
  liveBus() {
    if (!this.bus) {
      this.bus = this.context.createGain();
      this.monitor = this.context.createGain();
      this.bus.connect(this.monitor).connect(this.context.destination);
    }
    return this.bus;
  }

  async attachWiiM(onChunk) {
    this.detachWiiM();
    const request = this.wiimRequest = {};
    await this.wake();
    if (this.wiimRequest !== request) return false;
    const context = this.context;
    if (!context.audioWorklet || context.sampleRate !== SAMPLE_RATE) {
      throw new Error('WiiM streaming requires a browser with 48 kHz AudioWorklet support.');
    }
    this.wiimModule ??= context.audioWorklet.addModule(new URL('./wiim-tap.js', import.meta.url))
      .catch(error => { this.wiimModule = null; throw error; });
    await this.wiimModule;
    if (this.wiimRequest !== request) return false;

    const tap = new AudioWorkletNode(context, 'antipode-wiim-tap', {
      channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [1],
    });
    tap.port.onmessage = ({data}) => {
      if (this.wiimTap === tap) onChunk(data);
    };
    tap.onprocessorerror = () => {
      if (this.wiimTap === tap) this.detachWiiM();
    };
    // The worklet's output is silent. It is pulled even when the local monitor is muted.
    this.liveBus().connect(tap).connect(context.destination);
    this.wiimTap = tap;
    return true;
  }

  setWiiMRemote(enabled) {
    if (this.wiimTap) this.monitor.gain.setTargetAtTime(enabled ? 0 : 1, this.context.currentTime, .006);
  }

  detachWiiM() {
    this.wiimRequest = null;
    const tap = this.wiimTap;
    if (!tap) return;
    this.setWiiMRemote(false);
    this.wiimTap = null;
    this.bus.disconnect(tap);
    tap.disconnect();
    tap.port.onmessage = tap.onprocessorerror = null;
    tap.port.postMessage('stop');
    tap.port.close();
  }

  async buffer(source) {
    const key = JSON.stringify(source);
    if (this.pending.has(key)) return this.pending.get(key);
    const cached = this.cache.get(key)?.deref();
    if (cached) return cached;
    const load = (async () => {
      const response = source.kind === "recipe"
        ? await fetch("/api/render", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(source.recipe),
          })
        : await fetch(`/api/sound?${new URLSearchParams({path: source.path})}`);
      if (!response.ok) {
        const details = await response.json().catch(() => ({}));
        throw new Error(details.error || `Could not load audio (${response.status}).`);
      }
      this.decoder ??= new OfflineAudioContext(2, 1, SAMPLE_RATE);
      const buffer = await this.decoder.decodeAudioData(await response.arrayBuffer());
      this.cache.delete(key);
      this.cache.set(key, new WeakRef(buffer));
      if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
      return buffer;
    })();
    this.pending.set(key, load);
    try {
      return await load;
    } finally {
      this.pending.delete(key);
    }
  }

  play(project, buffers, offset = 0, loop = false, automationOffsetBeats = 0) {
    this.stop();
    const mix = makeMix(this.context, project, buffers, this.liveBus(), this.masterEnabled);
    const start = Math.max(0, Math.min(offset, mix.duration));
    this.lastPosition = loop && start === mix.duration ? 0 : start;
    seedFreeze(mix, this.lastPosition, this.context.sampleRate, automationOffsetBeats);
    const when = this.context.currentTime + 0.03;
    const endWhen = loop ? Infinity : when + (mix.duration - this.lastPosition);
    // Stop effect tails on the audio clock, even if a background tab delays the transport timer.
    if (!loop) mix.level.gain.setValueAtTime(0, endWhen);
    const session = {
      mix, loop, offset: this.lastPosition, when, endWhen,
      through: this.lastPosition, fxCycle: -1, automationOffsetBeats,
    };
    this.session = session;
    const tick = () => {
      if (this.context.currentTime >= session.endWhen) this.stop();
      else schedulePlayback(this.context, session);
    };
    session.timer = setInterval(tick, 45);
    tick();
  }

  stop() {
    const session = this.session;
    if (!session) return;
    this.lastPosition = this.position();
    this.session = undefined;
    clearInterval(session.timer);
    const when = this.context.currentTime;
    const {level, limiter, voices} = session.mix;
    if (when < session.endWhen) {
      level.gain.cancelScheduledValues(when);
      level.gain.setValueAtTime(NORMAL_LEVEL, when);
      level.gain.linearRampToValueAtTime(0, Math.min(when + FADE, session.endWhen));
    }
    for (const source of voices.keys()) source.stop(when + FADE);
    setTimeout(() => {
      limiter.disconnect();
      for (const nodes of session.mix.tracks.values()) releaseFx(nodes);
    }, 30);
  }

  position() {
    if (!this.session) return this.lastPosition;
    const {offset, when, loop, mix} = this.session;
    const elapsed = offset + Math.max(0, this.context.currentTime - when);
    return loop ? elapsed % mix.duration : Math.min(elapsed, mix.duration);
  }

  update(track) {
    const nodes = this.session?.mix.tracks.get(track.id);
    if (!nodes) return;
    const now = this.context.currentTime;
    setTrack(nodes, track, now);
    if (nodes.fxKey === JSON.stringify(track.fx)) return;
    const session = this.session, mix = session.mix;
    const position = session.offset + Math.max(0, now - session.when);
    const cycle = session.loop ? Math.floor(position / mix.duration) : 0;
    const from = Math.min(mix.duration, position - cycle * mix.duration);
    prepareFx(nodes, track.fx, mix.beatSeconds, now);
    nodes.clockOffset?.cancelScheduledValues(now);
    for (const param of Object.values(nodes.fxParams)) param.cancelScheduledValues(now);
    scheduleFx(nodes, from, mix.duration, Math.max(now, session.when), mix.beatSeconds, session.automationOffsetBeats);
    if (session.fxCycle > cycle) {
      const when = session.when + (cycle + 1) * mix.duration - session.offset;
      scheduleFx(nodes, 0, mix.duration, when, mix.beatSeconds, session.automationOffsetBeats);
    }
  }

  async export(project, buffers) {
    const frames = Math.max(1, Math.round(barSeconds(project) * project.bars * SAMPLE_RATE));
    const context = new OfflineAudioContext(2, frames, SAMPLE_RATE);
    if (needsWorklets(project)) {
      await loadWorklets(context);
    }
    const mix = makeMix(context, project, buffers, null, this.masterEnabled);
    for (const nodes of mix.tracks.values()) scheduleFx(nodes, 0, mix.duration, 0, mix.beatSeconds, 0);
    for (const clip of mix.clips) trigger(context, mix, clip, clip.start);
    return waveFile(await context.startRendering());
  }
}

// Keep transients visible at every zoom, including single-sample peaks.
const peakTables = new WeakMap();
const PEAK_BLOCK = 128;

export function peakTable(buffer) {
  const cached = peakTables.get(buffer);
  if (cached?.channels.every(channel => channel.length)) return cached;
  // Playback can detach channel views. The block peaks remain valid.
  const channels = Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i));
  if (cached) return Object.assign(cached, {channels});
  const blocks = new Float32Array(Math.ceil(buffer.length / PEAK_BLOCK));
  let maximum = 0;
  for (let block = 0; block < blocks.length; block++) {
    const first = block * PEAK_BLOCK, end = Math.min(first + PEAK_BLOCK, buffer.length);
    let peak = 0;
    for (const channel of channels) {
      for (let i = first; i < end; i++) peak = Math.max(peak, Math.abs(channel[i]));
    }
    blocks[block] = peak;
    maximum = Math.max(maximum, peak);
  }
  const table = {blocks, channels, maximum};
  peakTables.set(buffer, table);
  return table;
}

export function rangePeak({blocks, channels}, first, end) {
  const firstBlock = Math.ceil(first / PEAK_BLOCK), endBlock = Math.floor(end / PEAK_BLOCK);
  let peak = 0;
  for (let i = firstBlock; i < endBlock; i++) peak = Math.max(peak, blocks[i]);
  const prefixEnd = Math.min(end, firstBlock * PEAK_BLOCK);
  for (const channel of channels) {
    for (let i = first; i < prefixEnd; i++) peak = Math.max(peak, Math.abs(channel[i]));
    for (let i = Math.max(prefixEnd, endBlock * PEAK_BLOCK); i < end; i++) peak = Math.max(peak, Math.abs(channel[i]));
  }
  return peak;
}

export function drawWave(canvas, buffer, {offset = 0, reverse = false, duration} = {}) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(rect.width * scale);
  const height = Math.round(rect.height * scale);
  if (!width || !height) return;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, width, height);
  const middle = height / 2;
  const color = getComputedStyle(canvas).color;
  context.fillStyle = color;
  context.globalAlpha = 0.2;
  context.fillRect(0, Math.floor(middle), width, 1);
  context.globalAlpha = 1;
  if (!buffer) return;
  const frames = Math.round((duration ?? buffer.duration - offset) * buffer.sampleRate);
  if (frames <= 0) return;
  const slice = sourceSlice(buffer, offset, frames / buffer.sampleRate);
  const table = peakTable(buffer);
  const columns = Math.min(width, Math.ceil(width * slice.length / frames));
  for (let x = 0; x < columns; x++) {
    const start = Math.floor(x * frames / width);
    const end = Math.min(slice.length, Math.ceil((x + 1) * frames / width));
    const first = slice.start + (reverse ? slice.length - end : start);
    const peak = rangePeak(table, first, first + end - start);
    const amplitude = peak / Math.max(0.08, table.maximum) * middle * 0.88;
    context.fillRect(x, middle - amplitude, 1, amplitude * 2);
  }
}
