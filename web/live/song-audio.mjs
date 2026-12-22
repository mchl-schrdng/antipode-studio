import {
  FADE, barSeconds, createFxChain, createMixOutput, makeTracks, prepareFx, releaseFx,
  schedulePlayback, seedFreeze,
} from '../audio.js';
import {TakeRecorder} from './take.js';
import {audible, dspParams} from './set.mjs';
import {clamp} from './session.mjs';

const LOOKAHEAD = 2;
const samples = new Float32Array(1024);

function meter(context) {
  const node = context.createAnalyser();
  node.fftSize = samples.length;
  return node;
}

function hold(param, at) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(at);
  else {
    const current = param.value;
    param.cancelScheduledValues(at);
    param.setValueAtTime(current, at);
  }
}

function ramp(param, value, at, duration = .012, from = param.value) {
  if (at === undefined) {
    param.value = value;
    return;
  }
  hold(param, at);
  // Anchor the new ramp even when the previous change was many bars ago.
  param.setValueAtTime(from, at);
  param.linearRampToValueAtTime(value, at + duration);
}

// A second chain after the Studio volume lane preserves all authored automation.
// Group channels use exactly the same controls as individual tracks.
function strip(context) {
  const nodes = createFxChain(context, 2, true);
  const input = context.createBiquadFilter();
  input.type = 'highpass';
  input.Q.value = -3;
  const output = meter(context);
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
  nodes.volumeGain.connect(output);
  return {input, output, controls, nodes};
}

function adjust(strip, channel, beatSeconds, enabled, now) {
  const {nodes, controls, previous} = strip;
  const settings = dspParams(channel.params);
  // A low-pass at Nyquist and a high-pass at zero give exact native bypass.
  if (channel.params.filter === 100) settings.filter = nodes.filter.context.sampleRate / 2;
  if (!channel.params.highpass) settings.highpass = 0;
  settings.fx.volume = enabled ? 1 : 0;
  if (nodes.fxKey !== JSON.stringify(settings.fx)) prepareFx(nodes, settings.fx, beatSeconds, now);
  for (const [key, param] of Object.entries(controls)) {
    if (previous?.[key] !== settings[key]) ramp(param, settings[key], now);
  }
  for (const [key, param] of Object.entries(nodes.fxParams)) {
    if (previous?.fx[key] !== settings.fx[key]) ramp(param, settings.fx[key], now);
  }
  strip.previous = settings;
}

function route(strip, destination, now) {
  if (strip.destination === destination) return;
  const {output, send} = strip;
  const next = output.context.createGain();
  if (send) {
    next.gain.value = 0;
    ramp(next.gain, 1, now);
    ramp(send.gain, 0, now);
    setTimeout(() => {
      output.disconnect(send);
      send.disconnect();
    }, 60);
  }
  output.connect(next).connect(destination);
  strip.destination = destination;
  strip.send = next;
}

function release(session) {
  session.gate.disconnect();
  for (const nodes of session.mix.tracks.values()) releaseFx(nodes);
  for (const strip of session.strips.values()) {
    strip.send?.disconnect();
    releaseFx(strip.nodes);
  }
}

export class SongMixer {
  constructor({audio, project, buffers, set, onEnded, onLimit}) {
    this.audio = audio;
    this.project = project;
    this.buffers = buffers;
    this.set = set;
    this.onEnded = onEnded;
    this.onLimit = onLimit;
    this.duration = barSeconds(project) * project.bars;
    this.stoppedAt = 0;
    this.loop = null;
  }

  get time() { return this.audio.context?.currentTime ?? 0; }

  async prepare() {
    await this.audio.wake();
    if (this.disposed || this.output) return;
    const context = this.audio.context;
    this.output = meter(context);
    this.listen = context.createGain();
    this.listen.gain.value = this.set.monitor;
    this.output.connect(this.listen).connect(this.audio.liveBus());
    this.recorder = new TakeRecorder(context, this.output, this.onLimit);
  }

  monitorAt(volume) {
    this.set.monitor = clamp(volume);
    if (this.listen) ramp(this.listen.gain, this.set.monitor, this.time);
  }

  peak(channel) {
    if (!this.session) return 0;
    const meter = channel ? this.session.strips.get(channel)?.output : this.output;
    if (!meter) return 0;
    meter.getFloatTimeDomainData(samples);
    let peak = 0;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    return Math.min(1, peak);
  }

  sync() {
    const session = this.session;
    if (!session) return;
    const now = this.time;
    for (const [channel, strip] of session.strips) {
      const group = this.set.groups[channel.group];
      const destination = group ? session.strips.get(group).input : session.level;
      route(strip, destination, now);
      adjust(strip, channel, session.mix.beatSeconds, audible(this.set, channel), strip.previous ? now : undefined);
      strip.group = channel.group;
      strip.solo = channel.solo;
      strip.mute = channel.mute;
    }
  }

  touch(channel) {
    const strip = this.session?.strips.get(channel);
    if (!strip) return;
    if (strip.group !== channel.group || strip.solo !== channel.solo || strip.mute !== channel.mute) this.sync();
    else adjust(strip, channel, this.session.mix.beatSeconds, audible(this.set, channel), this.time);
  }

  play(offset = 0, at = this.time + .075) {
    if (!this.output || this.disposed) throw Error('Prepare the audio engine before starting playback.');
    if (!Number.isFinite(offset) || !Number.isFinite(at)) throw Error('Invalid start time.');
    this.stop();
    const context = this.audio.context;
    // The Live mute starts at the Studio value and must still be reversible.
    const tracks = this.project.tracks.map(track => ({...track, muted: false}));
    const mix = makeTracks(context, {...this.project, tracks}, this.buffers, null, false);
    const {level, limiter} = createMixOutput(context, this.audio.masterEnabled);
    const gate = context.createGain();
    limiter.connect(gate).connect(this.output);
    const strips = new Map();
    const session = this.session = {mix, level, gate, strips};
    try {
      for (const channel of [...this.set.groups, ...this.set.tracks]) {
        const channelStrip = strip(context);
        strips.set(channel, channelStrip);
        mix.tracks.get(channel.id)?.volumeGain.connect(channelStrip.input);
      }
      this.sync();
      seedFreeze(mix, offset, context.sampleRate);
      this.schedule(offset, Math.max(at, this.time + .03));
      session.timer = setInterval(() => {
        if (this.time < session.endWhen) schedulePlayback(context, session, LOOKAHEAD);
        else {
          const end = this.stop();
          this.onEnded?.(end);
        }
      }, 50);
      return session.when;
    } catch (error) {
      this.stop(true);
      throw error;
    }
  }

  position(at = this.time) {
    if (!this.session) return this.stoppedAt;
    const {when, offset, loop} = this.session;
    const elapsed = offset + Math.max(0, at - when);
    if (loop && elapsed >= loop.end) return loop.start + (elapsed - loop.end) % (loop.end - loop.start);
    return Math.min(this.duration, elapsed);
  }

  schedule(offset, when) {
    const {session, loop} = this;
    const {mix, gate} = session;
    offset = clamp(offset, 0, this.duration);
    if (loop && offset >= loop.end) offset = loop.start;
    const endWhen = loop ? Infinity : when + (this.duration - offset);
    Object.assign(session, {when, offset, loop, endWhen, through: offset, fxCycle: -1});
    gate.gain.cancelScheduledValues(when);
    gate.gain.setValueAtTime(1, when);
    if (!loop) {
      gate.gain.setValueAtTime(1, Math.max(when, endWhen - FADE));
      gate.gain.linearRampToValueAtTime(0, endWhen);
    }
    schedulePlayback(this.audio.context, session, LOOKAHEAD);
  }

  // Crossfade just the sources. The performance effects, tails, master and
  // recorder stay connected across seeks, loop captures and loop exits.
  relocate(seconds) {
    const {mix} = this.session;
    if (seconds !== undefined) seedFreeze(mix, seconds, this.audio.context.sampleRate);
    const when = Math.max(this.session.when, this.time + .025);
    for (const [source, voice] of mix.voices) {
      if (voice.when >= when) source.stop(when);
      else if (voice.end > when + FADE) {
        ramp(voice.gain, 0, when, FADE, Math.min(1, (when - voice.when) / FADE));
        source.stop(when + FADE);
      }
    }
    mix.voices.clear();
    for (const nodes of mix.tracks.values()) {
      nodes.clockOffset?.cancelScheduledValues(when);
      for (const param of Object.values(nodes.fxParams)) hold(param, when);
    }
    this.schedule(seconds ?? this.position(when), when);
  }

  seek(seconds) {
    if (!Number.isFinite(seconds)) return;
    const offset = clamp(seconds, 0, this.duration);
    if (this.session) this.relocate(offset);
    else this.stoppedAt = offset;
  }

  setLoop(region) {
    if (region) {
      const start = Math.max(0, region.start), end = Math.min(this.duration, region.end);
      if (!Number.isFinite(start + end) || end - start < .25) throw Error('The loop is too short or outside the song.');
      this.loop = {start, end};
    } else this.loop = null;
    if (this.session) this.relocate();
  }

  stop(panic = false) {
    const session = this.session;
    if (!session) return this.time;
    clearInterval(session.timer);
    if (session.when !== undefined) this.stoppedAt = this.position();
    this.session = null;
    const now = this.time;
    const end = Math.min(now + (panic ? 0 : FADE), session.endWhen ?? now);
    const {gain} = session.gate;
    if (end > now) ramp(gain, 0, now, end - now);
    else {
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(0, now);
    }
    for (const source of session.mix.voices.keys()) source.stop(end);
    if (end > now) setTimeout(() => release(session), 60);
    else release(session);
    return end;
  }

  dispose() {
    this.disposed = true;
    this.stop(true);
    this.listen?.disconnect();
    this.output?.disconnect();
  }
}
