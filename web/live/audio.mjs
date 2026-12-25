import {createMixOutput, hasWorklets, releaseFx} from '../audio.js';
import {clamp, cutoffHz, gainDb, initialParams, morphSourceIndex, sourceId} from './session.mjs';
import {adjustStrip, createStrip} from './strip.mjs';
import {TakeRecorder} from './take.js';

const db = value => 10 ** (value / 20);
const fade = .012;
const inserts = Object.keys(initialParams).filter(key => !['level', 'filter', 'space', 'dub'].includes(key));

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
  // Fade both paths independently of any last-second fader moves.
  const dry = gain(ctx), wet = gain(ctx);
  const gates = [dry, wet];
  // Use one stable reference across partial recalls. The old and new
  // sources follow the voice gates, independent of mute, FX and fader 8.
  const reference = i === morphSourceIndex ? gain(ctx) : null;
  if (reference) {
    a.connect(reference);
    b.connect(reference);
    reference.connect(bus.morphSource);
    gates.push(reference);
  }
  fader.connect(mainMeter.node).connect(dry).connect(bus.mix);
  fader.connect(wet).connect(send).connect(bus.space);
  let feedback;
  if (bus.automatic || i === 5) {
    echo = gain(ctx, 0);
    const delay = ctx.createDelay(2);
    delay.delayTime.value = .75 * 60 / tempo;
    feedback = gain(ctx, .4);
    echo.connect(filter(ctx, 'highpass', 280)).connect(delay);
    delay.connect(filter(ctx, 'lowpass', 3200)).connect(feedback);
    feedback.connect(delay);
    delay.connect(dry);
  }
  if (!bus.automatic && i === 7) {
    cathedral = gain(ctx, 0);
    wet.connect(cathedral).connect(bus.vault);
  }
  if (!bus.automatic && i < 3) wet.connect(bus.release);
  if (echo) fader.connect(echo);

  // Keep the original filter, level and post-fader sends. Insert the extra
  // processors once, before the fader, without touching any running voice.
  let insert;
  function configureInsert(initial, history = false) {
    if (!insert) {
      insert = createStrip(ctx);
      if (!reference) insert.nodes.morphSource = bus.morphSource;
      const source = colour ?? tone;
      source.disconnect(fader);
      source.connect(insert.input);
      insert.nodes.volumeGain.connect(fader);
    }
    if (history) insert.history = true;
    const params = {...values, filter: initialParams.filter, level: initialParams.level, space: 0};
    if (echo) params.dub = 0;
    const dsp = adjustStrip(insert, params, 60 / tempo, true, initial ? undefined : ctx.currentTime);
    envelope(tone.Q, params.q ? dsp.q : -2.9, ctx, initial);
  }
  function update(settings, initial = false) {
    values = settings;
    const set = (param, value) => envelope(param, value, ctx, initial);
    const amount = settings.gesture / 100;
    if (insert || (!echo && settings.dub) || inserts.some(key => settings[key] !== initialParams[key])) {
      configureInsert(initial);
    }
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
  function dispose() {
    dry.disconnect();
    wet.disconnect();
    reference?.disconnect();
    feedback?.disconnect();
    if (insert) releaseFx(insert.nodes);
  }
  try { update(values, true); }
  catch (error) {
    dispose();
    throw error;
  }
  return {
    a, b, update, dispose, meter: mainMeter.read,
    arm(origin) {
      if (!insert?.history && hasWorklets(ctx)) configureInsert(true, true);
      if (insert?.nodes.warpOrigin) insert.nodes.warpOrigin.value = origin;
    },
    get cloudSource() { return insert?.nodes.texture?.parameters.get('cloudSource'); },
    leave(at) {
      for (const gate of gates) {
        gate.gain.setValueAtTime(1, at - fade);
        gate.gain.linearRampToValueAtTime(0, at);
      }
    },
    keep(at) {
      for (const gate of gates) gate.gain.cancelScheduledValues(at - fade);
    }
  };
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
export async function decodeClips(bank, signal, fetchClip) {
  const decoder = new OfflineAudioContext(2, 1, 48000);
  const entries = Object.entries(bank.clips);
  // Limit concurrent transfers and decoding. Only decoded buffers stay resident.
  async function decode([key, clip]) {
    signal.throwIfAborted();
    const bytes = bank.version === 2 ? await fetchClip(key, clip.sha256) : decode64(clip.audio);
    const buffer = await decoder.decodeAudioData(bytes);
    signal.throwIfAborted();
    if (Math.abs(buffer.duration - clip.duration) > .005) throw Error('Cannot read clip · ' + clip.label);
    clip.buffer = buffer;
    delete clip.audio;
  }
  for (let i = 0; i < entries.length; i += 4) await Promise.all(entries.slice(i,i+4).map(decode));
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
    this.output.gain.setValueAtTime(1, at);
    this.live = this.#startBus(session, at);
  }

  #startBus({scenes,bar,scene,controls,slots}, at) {
    const ctx = this.ctx;
    const mix = gain(ctx);
    mix.connect(this.input);
    const bus = {mix, scenes, automatic:this.bank.automatic, channels:[], bar, origin:at,
      morphSource:gain(ctx), space:returnBus(ctx,this.space,mix), voices:[], next:null};
    if (!bus.automatic) {
      bus.vault = returnBus(ctx,this.vault,mix);
      bus.release = gain(ctx,0);
      bus.release.connect(bus.vault);
    }
    try {
      controls.forEach((v,i) => bus.channels.push(strip(ctx,bus,i,this.bank.bpm,v)));
      this.#queue(bus,{scene,at,slots});
      bus.voices = bus.next;
      bus.next = null;
      return bus;
    } catch (error) {
      this.#release(bus,this.time,true);
      throw error;
    }
  }
  touch(index, values) { this.live?.channels[index].update(values); }

  #queue(bus,{scene,at,slots = bus.scenes[scene].slots,controls,locked}) {
    bus.boundary = at;
    bus.release?.gain.setTargetAtTime(scene === 4 ? .68 : 0, at, .24);
    bus.next = [];
    // A partial recall keeps the shared room and the entire graph of each
    // held strip. Only the unlocked channels need clean inserts and sends.
    bus.nextChannels = controls ? bus.channels.slice() : null;
    for (const [i,slot] of slots.entries()) {
      const old = bus.voices[i];
      if (locked?.[i] || (!controls && (old?.slot ?? 0) === slot)) {
        bus.next.push(old ?? null);
        continue;
      }
      let channel = bus.channels[i];
      if (controls) {
        channel = strip(this.ctx,bus,i,this.bank.bpm,controls[i]);
        bus.nextChannels[i] = channel;
        bus.channels[i].leave(at);
      } else {
        old?.leave(at);
      }
      if (slot) channel.arm(bus.origin);
      bus.next.push(slot ? voice(this.ctx, this.bank, slot, channel, at, bus.bar) : null);
      // A fresh strip has no outgoing grain memory. Reused strips change
      // source at the audible boundary, never while a launch is just queued.
      const source = channel.cloudSource;
      if (source) {
        if (controls || !bus.voices.length) source.value = slot;
        else source.setValueAtTime(slot, at);
      }
    }
  }

  #cancel(bus) {
    if (bus.replacement) {
      bus.mix.gain.cancelScheduledValues(bus.boundary - fade);
      this.#release(bus.replacement,this.time,true);
      bus.replacement = null;
    }
    if (bus.next) {
      for (const [i, voice] of bus.next.entries()) {
        if (voice === bus.voices[i]) continue;
        if (!bus.nextChannels) bus.channels[i].cloudSource?.cancelScheduledValues(bus.boundary);
        voice?.stop(this.time);
      }
      if (bus.nextChannels) {
        bus.nextChannels.forEach((channel, i) => {
          if (channel === bus.channels[i]) return;
          bus.channels[i].keep(bus.boundary);
          channel.dispose();
        });
        bus.nextChannels = null;
      }
      for (const v of bus.voices) v?.keep(bus.boundary);
      bus.release?.gain.cancelScheduledValues(bus.boundary);
      bus.next = null;
    }
  }

  // A fresh bus keeps outgoing edits, Freeze and delay tails out of the original mix.
  schedule(pending) {
    const bus = this.live;
    if (!bus) return;
    this.#cancel(bus);
    if (!pending) return;
    const {scene,at,controls,slots,locked} = pending;
    if (controls && !locked?.some(Boolean)) {
      bus.replacement = this.#startBus({scenes:bus.scenes, bar:bus.bar, scene, controls, slots},at);
      bus.boundary = at;
      // End the old signal just before the new attack to avoid doubling a shared kick.
      bus.mix.gain.setValueAtTime(1,at - fade);
      bus.mix.gain.linearRampToValueAtTime(0,at);
    } else {
      try { this.#queue(bus,pending); }
      catch (error) {
        this.#cancel(bus);
        throw error;
      }
    }
  }
  commit() {
    const bus = this.live;
    if (bus?.replacement) {
      this.live = bus.replacement;
      this.#release(bus,bus.boundary,true);
    } else if (bus?.next) {
      if (bus.nextChannels) {
        bus.channels.forEach((channel, i) => {
          if (channel !== bus.nextChannels[i]) channel.dispose();
        });
        bus.channels = bus.nextChannels;
        bus.nextChannels = null;
      }
      for (const v of bus.voices) if (v && !bus.next.includes(v)) v.stop(bus.boundary + fade);
      bus.voices = bus.next;
      bus.next = null;
    }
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
    this.#cancel(bus);
    bus.mix.gain.setValueAtTime(bus.mix.gain.value, this.time);
    bus.mix.gain.linearRampToValueAtTime(0,end);
    this.#release(bus,end,panic);
    return end;
  }
  #release(bus,end,immediate) {
    for (const v of new Set([...bus.voices,...(bus.next ?? [])])) v?.stop(end);
    const disconnect = () => {
      bus.mix.disconnect();
      bus.channels.forEach(channel => channel.dispose());
    };
    if (immediate) disconnect();
    else setTimeout(disconnect,80);
  }
}
