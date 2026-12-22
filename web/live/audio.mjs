import {createMixOutput} from '../audio.js';
import {clamp, cutoffHz, gainDb, sourceId} from './session.mjs';
import {TakeRecorder} from './take.js';

const db = value => 10 ** (value / 20);
const fade = .012;
function gain(ctx, value = 1) {
  const node = ctx.createGain();
  node.gain.value = value;
  return node;
}
function filter(ctx, type, hz) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = hz;
  node.Q.value = -2.9;
  return node;
}
function envelope(param, value, ctx, immediate) {
  if (immediate) param.value = value;
  else param.setTargetAtTime(value, ctx.currentTime, .012);
}

// Deterministic stereo impulse with a short pre-delay. Both returns are high-passed.
function room(ctx, seconds) {
  const impulse = ctx.createBuffer(2, Math.round(ctx.sampleRate * seconds), ctx.sampleRate);
  let seed = 537;
  for (const channel of [0,1]) {
    const data = impulse.getChannelData(channel);
    for (let i = Math.floor(.028 * ctx.sampleRate); i < data.length; i++) {
      seed = Math.imul(1664525, seed) + 1013904223 >>> 0;
      data[i] = (seed / 2147483648 - 1) * Math.exp(-6 * i / data.length);
    }
  }
  return impulse;
}

function returnBus(ctx, buffer, mix) {
  const input = filter(ctx, 'highpass', 240);
  const convolution = ctx.createConvolver();
  convolution.buffer = buffer;
  input.connect(convolution).connect(filter(ctx, 'lowpass', 6900)).connect(mix);
  return input;
}

function meter(ctx) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  const samples = new Float32Array(analyser.fftSize);
  return {
    node:analyser,
    read() {
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
      return peak;
    }
  };
}

function strip(ctx, bus, i, tempo, values) {
  const a = gain(ctx), b = gain(ctx);
  const tone = filter(ctx, 'lowpass', 20000);
  const fader = gain(ctx), send = gain(ctx, 0), mainMeter = meter(ctx);
  a.connect(tone);
  b.connect(tone);
  let colour, echo, cathedral;
  if (!bus.automatic && (i === 3 || i === 4)) {
    colour = filter(ctx, 'highshelf', i === 3 ? 2300 : 185);
    tone.connect(colour).connect(fader);
  } else tone.connect(fader);
  fader.connect(mainMeter.node).connect(bus.mix);
  fader.connect(send).connect(bus.space);
  if (bus.automatic || i === 5) {
    echo = gain(ctx, 0);
    const delay = ctx.createDelay(2);
    delay.delayTime.value = .75 * 60 / tempo;
    const feedback = gain(ctx, .4);
    echo.connect(filter(ctx, 'highpass', 280)).connect(delay);
    delay.connect(filter(ctx, 'lowpass', 3200)).connect(feedback);
    feedback.connect(delay);
    delay.connect(bus.mix);
    bus.teardown.push(() => feedback.disconnect());
  }
  if (!bus.automatic && i === 7) {
    cathedral = gain(ctx, 0);
    fader.connect(cathedral).connect(bus.vault);
  }
  if (!bus.automatic && i < 3) fader.connect(bus.release);
  if (echo) fader.connect(echo);

  function update(settings, initial = false) {
    const set = (param, value) => envelope(param, value, ctx, initial);
    const amount = settings.gesture / 100;
    set(tone.frequency, cutoffHz(settings.filter));
    set(fader.gain, settings.mute ? 0 : db(gainDb(settings.level)));
    set(send.gain, settings.space / 100 * .67);
    if (!bus.automatic && (i < 3 || i === 6)) {
      set(a.gain, Math.cos(amount * Math.PI / 2));
      set(b.gain, Math.sin(amount * Math.PI / 2));
    }
    if (colour) set(colour.gain, (amount - .35) * (i === 3 ? 7 : 10));
    if (echo) set(echo.gain, .68 * amount);
    if (cathedral) set(cathedral.gain, .86 * amount);
  }
  update(values, true);
  return {a, b, update, meter:mainMeter.read};
}

/** One source group per live slot. Kept groups run through changes without retriggering. */
function voice(ctx, bank, slot, channel, at, bar) {
  const id = sourceId(slot);
  const pair = slot <= 3 ? id + 'b' : slot === 8 ? 'neb10' : null;
  const paths = [[id,channel.a]];
  if (pair) paths.push([pair,channel.b]);
  const loop = slot !== 9;
  const gates = [];
  const nodes = [];
  for (const [key, output] of paths) {
    const clip = bank.clips[key];
    const node = ctx.createBufferSource();
    node.buffer = clip.buffer;
    node.loop = loop;
    node.playbackRate.value = node.buffer.duration / (clip.bars * bar);
    const gate = gain(ctx,1);
    node.connect(gain(ctx,db(clip.gainDb))).connect(gate).connect(output);
    if (slot <= 3 || slot === 8) {
      gate.gain.setValueAtTime(0,at);
      gate.gain.linearRampToValueAtTime(1,at + .008);
    }
    node.start(at);
    nodes.push(node);
    gates.push(gate.gain);
  }
  return {
    slot, at, duration:bank.clips[id].bars * bar, loop,
    leave(boundary) {
      for (const param of gates) {
        param.setValueAtTime(1,boundary);
        param.linearRampToValueAtTime(0,boundary + fade);
      }
    },
    keep(boundary) {
      for (const param of gates) param.cancelScheduledValues(boundary);
    },
    stop(when) {
      for (const node of nodes) node.stop(when);
    }
  };
}

function decode64(data) {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i=0; i<raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

// Decode before the first MIDI note, including when autoplay is blocked.
export async function decodeClips(bank, signal) {
  const decoder = new OfflineAudioContext(2, 1, 48000);
  await Promise.all(Object.values(bank.clips).map(async clip => {
    const buffer = await decoder.decodeAudioData(decode64(clip.audio));
    signal.throwIfAborted();
    if (Math.abs(buffer.duration - clip.duration) > .005) throw Error('Cannot read clip · ' + clip.label);
    clip.buffer = buffer;
    delete clip.audio;
  }));
}

export class Mixer {
  constructor(bank, limit, audio) {
    this.audio = audio;
    this.bank = bank;
    this.onLimit = limit;
    this.monitor = .72;
    this.live = null;
  }
  get time() { return this.ctx?.currentTime ?? 0; }

  async prepare() {
    await this.audio.wake();
    if (this.disposed) return;
    if (!this.ctx) {
      const ctx = this.ctx = this.audio.context;
      const {level, limiter} = createMixOutput(ctx, this.audio.masterEnabled);
      this.input = level;
      this.output = gain(ctx);
      limiter.connect(this.output);
      this.listen = gain(ctx, this.monitor);
      this.master = meter(ctx);
      this.output.connect(this.master.node).connect(this.listen).connect(this.audio.liveBus());
      this.recorder = new TakeRecorder(ctx, this.output, this.onLimit);
      this.space = room(ctx,3.8);
      if (!this.bank.automatic) this.vault = room(ctx,8.4);
    }
  }
  dispose() {
    this.disposed = true;
    this.stop(true);
    this.listen?.disconnect();
    this.output?.disconnect();
  }
  monitorAt(volume) {
    this.monitor = clamp(volume);
    if (this.listen) envelope(this.listen.gain,this.monitor,this.ctx,false);
  }
  begin(session, at) {
    const ctx = this.ctx;
    this.output.gain.setValueAtTime(1, at);
    const mix = gain(ctx);
    mix.connect(this.input);
    const bus = {mix, scenes:session.scenes, automatic:this.bank.automatic, teardown:[], bar:session.bar,
      space:returnBus(ctx,this.space,mix), voices:[], next:null};
    // Only the prepared bank has a second send for its finale.
    if (!bus.automatic) {
      bus.vault = returnBus(ctx,this.vault,mix);
      bus.release = gain(ctx,0);
      bus.release.connect(bus.vault);
    }
    this.live = bus;
    bus.channels = session.controls.map((v,i) => strip(ctx,bus,i,this.bank.bpm,v));
    this.schedule({scene:session.scene, at});
    this.commit();
  }
  touch(index, values) { this.live?.channels[index].update(values); }

  // Schedule audible changes immediately on the audio thread. Painting and
  // JS timers only reconcile references and dispose of the previous voices.
  schedule(pending) {
    const bus = this.live;
    if (!bus) return;
    if (bus.next) {
      for (const v of bus.next) if (v && !bus.voices.includes(v)) v.stop(this.time);
      for (const v of bus.voices) v?.keep(bus.boundary);
      bus.release?.gain.cancelScheduledValues(bus.boundary);
      bus.next = null;
    }
    if (!pending) return;
    const {scene,at} = pending;
    bus.boundary = at;
    bus.release?.gain.setTargetAtTime(scene === 4 ? .68 : 0, at, .24);
    bus.next = bus.scenes[scene].slots.map((slot,i) => {
      const old = bus.voices[i];
      if (old?.slot === slot) return old;
      old?.leave(at);
      if (!slot) return null;
      return voice(this.ctx, this.bank, slot, bus.channels[i], at, bus.bar);
    });
  }
  commit() {
    const bus = this.live;
    if (!bus?.next) return;
    for (const v of bus.voices) if (v && !bus.next.includes(v)) v.stop(bus.boundary + fade);
    bus.voices = bus.next;
    bus.next = null;
  }
  stop(panic) {
    const bus = this.live;
    const end = this.time + (panic ? 0 : fade);
    if (panic && this.output) {
      this.output.gain.cancelScheduledValues(this.time);
      this.output.gain.setValueAtTime(0,this.time);
    }
    if (!bus) return end;
    this.live = null;
    bus.mix.gain.setValueAtTime(bus.mix.gain.value, this.time);
    bus.mix.gain.linearRampToValueAtTime(0,end);
    for (const v of new Set([...bus.voices,...(bus.next ?? [])])) v?.stop(end);
    const disconnect = () => {
      bus.mix.disconnect();
      bus.teardown.forEach(release => release());
    };
    if (panic) disconnect();
    else setTimeout(disconnect,80);
    return end;
  }
}
