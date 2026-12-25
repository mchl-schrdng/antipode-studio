import {
  FADE, barSeconds, createMixOutput, makeTracks, releaseFx,
  schedulePlayback, seedFreeze,
} from '../audio.js';
import {TakeRecorder} from './take.js';
import {stripEnabled} from './set.mjs';
import {adjustStrip, createStrip, hold, ramp} from './strip.mjs';
import {clamp, morphSourceIndex} from './session.mjs';

const LOOKAHEAD = 2;
const samples = new Float32Array(1024);

function meter(context) {
  const node = context.createAnalyser();
  node.fftSize = samples.length;
  return node;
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
    const sources = session.mix.tracks;
    const buses = new Set(), regrouped = new Set();
    for (const track of this.set.tracks) {
      if (!sources.has(track.id)) continue;
      const previous = session.strips.get(track).group;
      if (track.group !== null) buses.add(this.set.groups[track.group]);
      if (previous === undefined || previous === track.group) continue;
      if (previous !== null) regrouped.add(this.set.groups[previous]);
      if (track.group !== null) regrouped.add(this.set.groups[track.group]);
    }
    for (const [channel, strip] of session.strips) {
      strip.history = sources.has(channel.id) || buses.has(channel);
      const group = this.set.groups[channel.group];
      const destination = group ? session.strips.get(group).input : session.level;
      route(strip, destination, now);
      const hadTexture = !!strip.nodes.texture;
      adjustStrip(strip, channel.params, session.mix.beatSeconds, stripEnabled(this.set, channel), strip.previous ? now : undefined);
      if (!hadTexture && strip.nodes.warpOrigin && session.when !== undefined) {
        strip.nodes.warpOrigin.value = session.when - session.offset;
      }
      // A held bus must release the old mix even when its last member leaves.
      if (regrouped.has(channel)) {
        const source = strip.nodes.texture?.parameters.get('cloudSource');
        if (source) source.value = source.value >= source.maxValue ? 0 : source.value + 1;
      }
      strip.group = channel.group;
      strip.solo = channel.solo;
      strip.mute = channel.mute;
    }
  }

  touch(channel) {
    const strip = this.session?.strips.get(channel);
    if (!strip) return;
    if (strip.group !== channel.group || strip.solo !== channel.solo || strip.mute !== channel.mute) this.sync();
    else adjustStrip(strip, channel.params, this.session.mix.beatSeconds, stripEnabled(this.set, channel), this.time);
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
      // A bank change is purely visual. Keep tracks and groups on separate
      // pre-EQ taps so a group can never feed back into its members.
      for (const channels of [this.set.groups, this.set.tracks]) {
        const source = channels[morphSourceIndex];
        const reference = source && context.createGain();
        for (const channel of channels) {
          const strip = createStrip(context);
          if (channel === source) {
            reference.connect(strip.input);
            strip.input = reference;
          } else strip.nodes.morphSource = reference;
          strip.output = strip.nodes.volumeGain.connect(meter(context));
          strips.set(channel, strip);
          mix.tracks.get(channel.id)?.volumeGain.connect(strip.input);
        }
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
    for (const {nodes} of session.strips.values()) {
      nodes.warpOrigin?.cancelScheduledValues(when);
      nodes.warpOrigin?.setValueAtTime(when - offset, when);
    }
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
