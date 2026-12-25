import {grainHop} from './grains.js';
import {Morph} from './morph.js';
import {Rift} from './rift.js';
import {Gong} from './gong.js';
import {Spectre} from './spectre.js';
import {Warp} from './warp.js';

// Two overlapping Hann-windowed grains read a snapshot while the input history keeps rolling.
class GrainHold extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'freeze', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate'}];
  }

  constructor(options) {
    super();
    const channels = options.outputChannelCount[0];
    this.hop = grainHop(sampleRate);
    this.span = 3 * this.hop;
    const size = 2 ** Math.ceil(Math.log2(this.span + 128));
    this.mask = size - 1;
    this.history = Array.from({length: channels}, () => new Float32Array(size));
    this.snapshot = this.history.map(() => new Float32Array(size));
    this.window = Float32Array.from({length: this.hop}, (_, n) => .5 - .5 * Math.cos(Math.PI * n / this.hop));
    this.write = this.nextCheck = this.wet = 0;
    this.held = false;
    this.slew = 1 / (.012 * sampleRate);
    this.port.onmessage = ({data}) => {
      if (data === 'stop') this.stopped = true;
      else this.seedCapture = data;
    };
  }

  record(input, length) {
    const slot = this.write & this.mask, first = Math.min(length, this.mask + 1 - slot);
    for (let ch = 0; ch < this.history.length; ch++) {
      const source = input[ch], ring = this.history[ch];
      if (!source) {
        ring.fill(0, slot, slot + first);
        if (first < length) ring.fill(0, 0, length - first);
      } else if (first === length) {
        ring.set(source, slot);
      } else {
        ring.set(source.subarray(0, first), slot);
        ring.set(source.subarray(first));
      }
    }
    this.write += length;
  }

  capture() {
    if (this.write < this.nextCheck || this.write < this.span) return;
    this.nextCheck = this.write + Math.round(this.hop / 2);
    const start = this.write - this.span;
    // At a silent start, wait for a grain that contains an attack before latching.
    let heard = false;
    for (let i = start; i < start + this.hop && !heard; i++) {
      const slot = i & this.mask;
      heard = Math.abs(this.history[0][slot]) + Math.abs(this.history[1]?.[slot] ?? 0) > 1e-5;
    }
    if (!heard) return;
    for (let ch = 0; ch < this.history.length; ch++) this.snapshot[ch].set(this.history[ch]);
    this.latch(start);
  }

  latch(start) {
    this.start = this.head = start;
    this.previous = start + this.hop;
    this.phase = 0;
    this.seed = 71;
    this.held = true;
  }

  sample(channel) {
    const source = this.snapshot[channel];
    const a = source[(this.previous + this.phase) & this.mask];
    const b = source[(this.head + this.phase) & this.mask];
    return a + this.window[this.phase] * (b - a);
  }

  nextGrain() {
    this.previous = this.head + this.hop;
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    this.head = this.start + Math.floor(this.seed / 4294967296 * this.hop);
    this.phase = 0;
  }

  process(inputs, outputs, params) {
    if (this.stopped) return false;
    const input = inputs[0], output = outputs[0];
    const frames = output[0].length, amount = params.freeze[0];
    if (amount && this.seedCapture) {
      const {channels, age} = this.seedCapture;
      this.seedCapture = undefined;
      for (let ch = 0; ch < channels.length; ch++) this.snapshot[ch].set(channels[ch]);
      this.latch(0);
      for (let hops = Math.floor(age / this.hop); hops > 0; hops--) this.nextGrain();
      this.phase = age % this.hop;
      this.wet = Math.min(amount, age * this.slew);
    }
    if (amount && !this.held) this.capture();
    this.record(input, frames);
    if (!this.held) {
      for (let ch = 0; ch < output.length; ch++) {
        if (input[ch]) output[ch].set(input[ch]);
        else output[ch].fill(0);
      }
      return true;
    }
    for (let i = 0; i < frames; i++) {
      this.wet += Math.max(-this.slew, Math.min(this.slew, amount - this.wet));
      for (let ch = 0; ch < output.length; ch++) {
        const dry = input[ch]?.[i] ?? 0;
        output[ch][i] = dry + this.wet * (this.sample(ch) - dry);
      }
      if (++this.phase >= this.hop) this.nextGrain();
    }
    if (!amount && !this.wet) this.held = false;
    return true;
  }
}

registerProcessor('antipode-hold', GrainHold);

const CLOUD_WINDOW_LEN = 1024;
const CLOUD_WINDOW = Float32Array.from(
  {length: CLOUD_WINDOW_LEN + 1},
  (_, i) => Math.sin(Math.PI * i / CLOUD_WINDOW_LEN) ** 2,
);

function ease(from, to, value) {
  const x = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return x * x * (3 - 2 * x);
}

// The Live dial moves the grain heads over dry history. At the top the writer
// stops, but the grains and the transport keep running independently.
class CloudMotion {
  constructor() {
    this.source = this.settle = 0;
    this.reset();
  }

  reset() {
    this.held = false;
    this.phase = this.ready = 0;
    this.anchor = this.onset = -1;
    this.strength = this.mean = 0;
    this.holdGain = 1;
  }

  // Track energy once per quantum, including during bypass. Prefer a recent
  // attack over a silent gap. No ring scan or buffer copy on the audio thread.
  listen(left, right, frames, write) {
    if (this.held) return;
    if (write - this.anchor > 1.25 * sampleRate) {
      this.anchor = this.onset = -1;
      this.strength = 0;
    }
    let power = 0;
    if (left) {
      right ??= left;
      for (let i = 0; i < frames; i++) power += left[i] * left[i] + right[i] * right[i];
      power /= 2 * frames;
    }
    const decay = Math.exp(-frames / (.8 * sampleRate));
    this.mean += (power - this.mean) * (1 - decay);
    this.strength *= decay;
    // Let quiet reverb tails pass without latching them as a new attack.
    if (power < 1e-5) return;
    if (this.onset < 0) this.onset = write - frames;
    if (power >= this.strength) {
      this.anchor = write - frames / 2;
      this.strength = power;
    }
  }

  prepare(amount, beat, write, filled, frames, size, density, spread) {
    this.beat = beat * sampleRate;
    this.chop = ease(.12, .36, amount) * (1 - ease(.46, .69, amount));
    this.drag = ease(.32, .68, amount);
    this.scatter = ease(.54, .87, amount);
    this.spread = spread + (1 - spread) * .82 * ease(.08, .84, amount);
    const stretch = size + (.46 - size) * .5 * this.scatter;
    this.size = stretch + (Math.min(.22 * beat, .03 + size * .35) - stretch) * this.chop;
    this.density = density + (46 - density) * (.48 * this.chop + .64 * this.drag);
    const age = this.onset < 0 ? 0 : (write - this.onset) / sampleRate;
    if (amount < .86) this.held = false;
    else if (!this.held && amount >= .91 && age >= .32) {
      this.held = true;
      // Trim short, loud attacks once at capture. Account for the shorter
      // averaging window when playback started with Cloud already engaged.
      const history = 1 - Math.exp(-filled / (.8 * sampleRate));
      this.holdGain = Math.min(1, Math.sqrt(2.8 * this.mean / (history * this.strength)));
    }
    // Let the first windows open before fading the dry signal out. Keep a
    // trace of fresh attacks until the user actually holds a fragment.
    this.ready = Math.min(1, this.ready + frames / (.55 * this.size * sampleRate));
    const wet = this.held ? 1 : Math.min(.95, .95 * amount + .27 * ease(.16, .57, amount));
    return wet * Math.min(this.ready, .23 + .77 * ease(.015, .16, age));
  }

  // The repeated slice is a sixteenth, timed from the gesture.
  advance() {
    if (++this.phase >= this.beat * 2) this.phase -= this.beat * 2;
    if (!this.chop) return 1;
    const t = (this.phase * 4 / this.beat) % 1;
    const gap = ease(.42, .64, t) * (1 - ease(.90, 1, t));
    return 1 + this.chop * (.17 - 1.03 * gap);
  }

  place(grain, write, filled, direction, pitch, drift, offset) {
    const octave = pitch < .12 ? -1 : pitch < .32 ? 0 : pitch < .8 ? 1 : 2;
    const rate = 2 ** (this.scatter * (octave + (drift - .5) * .045));
    grain.rate = direction < .54 * this.scatter ? -rate : rate;
    const available = filled - 5;
    grain.left = grain.total = Math.min(Math.round(this.size * sampleRate), Math.floor(available / rate));
    const distance = (grain.total - 1) * rate;
    const last = write - 2;
    const first = last - available;
    let start;
    if (this.held) {
      // Reflect at the edges so even the first or last attack can land in
      // the middle of the Hann window.
      const centre = this.anchor + (offset - .5) * this.spread * Math.min(.26 * sampleRate, distance);
      start = Math.max(first, Math.min(last, centre)) - distance / 2;
      grain.low = write - filled;
      grain.high = last;
    } else {
      const chop = (this.phase % (this.beat / 4)) * this.chop;
      const width = (.014 + this.spread * .28) * (1 - .9 * this.chop);
      const span = Math.max(0, available - distance - sampleRate * width);
      const lag = this.phase * Math.min(.84, span / (2 * this.beat)) * this.drag;
      start = Math.max(first, last - distance - lag - chop - offset * sampleRate * width);
      grain.low = -Infinity;
      grain.high = Infinity;
    }
    grain.pos = grain.rate > 0 ? start : start + distance;
    const trim = this.held ? this.holdGain : 1;
    return trim / Math.sqrt(Math.max(.5, .375 * grain.total * this.density / sampleRate));
  }
}

class AntipodeTexture extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      ...['phaser', 'filter', 'flanger', 'cloud', 'cloudMacro', 'morph', 'rift', 'gong', 'spectre', 'warp'].map(name =>
        ({name, defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate'})),
      {name: 'warpOrigin', defaultValue: 0, automationRate: 'k-rate'},
      {name: 'cloudBeat', defaultValue: .5, minValue: .3, maxValue: 1.5, automationRate: 'k-rate'},
      {name: 'cloudSource', defaultValue: 0, minValue: 0, maxValue: 65535, automationRate: 'k-rate'},
      {name: 'cloudSize', defaultValue: .14, minValue: .015, maxValue: .5, automationRate: 'k-rate'},
      {name: 'cloudDensity', defaultValue: 20, minValue: 2, maxValue: 48, automationRate: 'k-rate'},
      {name: 'cloudSpray', defaultValue: .35, minValue: 0, maxValue: 1, automationRate: 'k-rate'},
      {name: 'cloudJitter', defaultValue: 0, minValue: 0, maxValue: 12, automationRate: 'k-rate'},
      {name: 'clockOffset', defaultValue: 0, automationRate: 'k-rate'},
    ];
  }

  constructor({processorOptions} = {}) {
    super();
    if (processorOptions?.liveBeat) {
      this.morph = new Morph(sampleRate);
      this.rift = new Rift(sampleRate);
      this.gong = new Gong(sampleRate);
      this.spectre = new Spectre(sampleRate);
      this.warp = new Warp(sampleRate, processorOptions.liveBeat);
      this.liveEffects = [this.morph, this.rift, this.gong, this.spectre, this.warp];
      this.release = 0;
    }
    this.allpass = [new Float64Array(6), new Float64Array(6)];
    this.feedback = [0, 0];
    this.integrator1 = [0, 0];
    this.integrator2 = [0, 0];
    this.filterWet = this.phaseWet = 0;
    const size = 2 ** Math.ceil(Math.log2(sampleRate * .007 + 2));
    this.flangeRing = [new Float32Array(size), new Float32Array(size)];
    this.mask = size - 1;
    this.write = this.flangeWet = 0;
    this.delaySamples = [0, 0];
    this.delaySlope = [0, 0];
    this.g = Math.tan(Math.PI * Math.min(18000, sampleRate * .43) / sampleRate);
    const cloudSpan = 2 ** Math.ceil(Math.log2(sampleRate * 1.8 + 256));
    this.cloudMask = cloudSpan - 1;
    this.cloudRing = [new Float32Array(cloudSpan), new Float32Array(cloudSpan)];
    this.cloudWrite = this.cloudFilled = this.cloudWet = this.cloudSpawn = 0;
    this.cloudSeed = 23717;
    this.motion = new CloudMotion();
    this.grainLimit = 0;
    this.grains = Array.from({length: 32}, () => ({
      left: 0, total: 1, pos: 0, rate: 1, gL: 0, gR: 0, low: -Infinity, high: Infinity,
    }));
    this.port.onmessage = () => { this.stopped = true; };
  }

  random() {
    this.cloudSeed = (Math.imul(1664525, this.cloudSeed) + 1013904223) >>> 0;
    return this.cloudSeed / 4294967296;
  }

  recordCloudBlock(left, right, frames) {
    const slot = this.cloudWrite & this.cloudMask;
    const first = Math.min(frames, this.cloudMask + 1 - slot);
    for (let ch = 0; ch < 2; ch++) {
      const source = ch ? right : left, ring = this.cloudRing[ch];
      if (!source) {
        ring.fill(0, slot, slot + first);
        if (first < frames) ring.fill(0, 0, frames - first);
      } else if (first === frames) {
        ring.set(source, slot);
      } else {
        ring.set(source.subarray(0, first), slot);
        ring.set(source.subarray(first));
      }
    }
    this.cloudWrite += frames;
    this.cloudFilled = Math.min(this.cloudMask - 256, this.cloudFilled + frames);
  }

  process(inputs, outputs, params) {
    if (this.stopped) return false;
    const changed = (params.cloudSource?.[0] ?? 0) !== this.motion.source;
    if (changed && this.cloudWrite && this.liveEffects) this.release = Math.ceil(.022 * sampleRate);
    this.texture(inputs, outputs, params);
    if (!this.liveEffects) return true;

    // The second input is analysis-only. It never enters the channel mix.
    const [left, right] = outputs[0], source = inputs[1];
    const position = (currentTime - params.warpOrigin[0]) * sampleRate;
    const active = this.release ? 0 : 1;
    this.morph.process(left, right, source?.[0], source?.[1], active * params.morph[0]);
    this.rift.process(left, right, active * params.rift[0]);
    this.gong.process(left, right, active * params.gong[0]);
    this.spectre.process(left, right, active * params.spectre[0]);
    this.warp.process(left, right, active * params.warp[0], position);
    // Only replaced channels shed their history after the crossfade.
    if (this.release > 0) {
      this.release = Math.max(0, this.release - left.length);
      if (!this.release) for (const effect of this.liveEffects) effect.reset();
    }
    return true;
  }

  texture(inputs, outputs, params) {
    const [left, right] = inputs[0], [outLeft, outRight] = outputs[0];
    const frames = outLeft.length;
    const phaser = params.phaser[0], filter = params.filter[0], flanger = params.flanger[0];
    const motion = this.motion;
    const live = params.cloudMacro?.[0] > .5;
    const source = params.cloudSource?.[0] ?? 0;
    if (source !== motion.source) {
      motion.source = source;
      motion.reset();
      // The departing scene fades for 12 ms. Do not pin its last samples.
      motion.settle = live && this.cloudWrite ? Math.ceil(.015 * sampleRate) : 0;
      if (live) this.cloudFilled = 0;
    }
    let cloud = params.cloud?.[0] ?? 0;
    const settling = motion.settle > 0;
    if (settling) {
      motion.settle -= frames;
      cloud = 0;
    }

    if (!phaser && !filter && !flanger && !cloud && !this.filterWet && !this.phaseWet && !this.flangeWet && !this.cloudWet) {
      if (!settling) {
        this.recordCloudBlock(left, right, frames);
        if (live) motion.listen(left, right, frames, this.cloudWrite);
      }
      if (left) outLeft.set(left); else outLeft.fill(0);
      if (right) outRight.set(right); else outRight.fill(0);
      return;
    }

    const time = currentTime + params.clockOffset[0];
    const cloudActive = cloud > 0 || this.cloudWet > 0;
    const cloudSize = Math.max(.015, Math.min(.5, params.cloudSize?.[0] ?? .14));
    let cloudDensity = Math.max(2, Math.min(48, params.cloudDensity?.[0] ?? 20));
    let cloudSpray = Math.max(0, Math.min(1, params.cloudSpray?.[0] ?? .35));
    if (live && cloudActive) {
      cloud = motion.prepare(cloud, params.cloudBeat?.[0] ?? .5,
        this.cloudWrite, this.cloudFilled, frames, cloudSize, cloudDensity, cloudSpray);
      cloudDensity = motion.density;
      cloudSpray = motion.spread;
    }
    const cloudJitter = Math.max(0, Math.min(12, params.cloudJitter?.[0] ?? 0));
    const cloudStep = (cloud - this.cloudWet) / frames;
    let cloudWet = this.cloudWet;
    const phaseActive = phaser > 0 || this.phaseWet > 0;
    const filterActive = filter > 0 || this.filterWet > 0;
    const flangeActive = flanger > 0 || this.flangeWet > 0;
    if (flangeActive) {
      for (let ch = 0; ch < 2; ch++) {
        const phase = 2 * Math.PI * .29 * time + ch * .36;
        const next = phase + 2 * Math.PI * .29 * frames / sampleRate;
        this.delaySamples[ch] = sampleRate * (.0034 + .0031 * Math.sin(phase));
        this.delaySlope[ch] = sampleRate * .0031 * (Math.sin(next) - Math.sin(phase)) / frames;
      }
    }
    let phaseL = 0, phaseR = 0;
    if (phaseActive) {
      const phase = time * 2 * Math.PI / 6.8;
      const coefficient = angle => {
        const g = Math.tan(Math.PI * 140 * 18 ** (.5 + .5 * Math.sin(angle)) / sampleRate);
        return (g - 1) / (g + 1);
      };
      phaseL = coefficient(phase);
      phaseR = coefficient(phase + Math.PI / 2);
    }
    let g = this.g, targetG = g;
    if (filterActive) {
      const octaves = 6.4 + 1.1 * Math.sin(time * 2 * Math.PI / 7.2);
      const hz = Math.min(18000, sampleRate * .43) * 2 ** (-filter * octaves);
      targetG = Math.tan(Math.PI * hz / sampleRate);
    }
    const dg = (targetG - g) / frames, damping = 1 / (.707 + filter * 2.8);
    const targetPhase = phaser * .54, targetFilter = Math.min(1, 8 * filter);
    const df = (targetFilter - this.filterWet) / frames, dp = (targetPhase - this.phaseWet) / frames;
    const flangeStep = (flanger - this.flangeWet) / frames;
    let fw = this.filterWet, pw = this.phaseWet, flangeWet = this.flangeWet;
    const cloudLevel = cloudActive ? 1 / Math.sqrt(Math.max(.375, .375 * cloudSize * cloudDensity)) : 0;
    for (let i = 0; i < frames; i++) {
      fw += df; pw += dp; g += dg; flangeWet += flangeStep;
      let inL = left?.[i] ?? 0, inR = right?.[i] ?? 0;
      if (!settling && (!live || !motion.held)) {
        const cSlot = this.cloudWrite & this.cloudMask;
        this.cloudRing[0][cSlot] = inL;
        this.cloudRing[1][cSlot] = inR;
        this.cloudWrite++;
        if (this.cloudFilled < this.cloudMask - 256) this.cloudFilled++;
      }
      if (cloudActive) {
        cloudWet += cloudStep;
        if (cloud > 0 && this.cloudFilled >= 32 && --this.cloudSpawn <= 0) {
          this.cloudSpawn = sampleRate / cloudDensity;
          let slot = 0;
          while (slot < this.grainLimit && this.grains[slot].left > 0) slot++;
          const grain = this.grains[slot];
          if (grain) {
            this.grainLimit = Math.max(this.grainLimit, slot + 1);
            let gain = cloudLevel;
            if (live) {
              gain = motion.place(grain, this.cloudWrite, this.cloudFilled,
                this.random(), this.random(), this.random(), this.random());
            } else {
              const total = Math.max(32, Math.round(cloudSize * sampleRate));
              const semi = cloudJitter ? (this.random() * 2 - 1) * cloudJitter : 0;
              const rate = 2 ** (semi / 12);
              const minBack = Math.ceil(Math.max(0, (rate - 1) * total)) + 8;
              const maxAvail = Math.max(2, this.cloudFilled - 4);
              const back = Math.min(maxAvail, minBack + this.random() * sampleRate * (.012 + cloudSpray * 1.15));
              grain.left = grain.total = total;
              grain.pos = this.cloudWrite - 1 - back;
              grain.rate = rate;
            }
            const pan = (this.random() * 2 - 1) * (.25 + .65 * cloudSpray);
            grain.gL = Math.sqrt(.5 * (1 - pan)) * gain * Math.SQRT2;
            grain.gR = Math.sqrt(.5 * (1 + pan)) * gain * Math.SQRT2;
          }
        }
        let wetL = 0, wetR = 0;
        const ringL = this.cloudRing[0], ringR = this.cloudRing[1], cMask = this.cloudMask;
        const latest = this.cloudWrite - 2;
        // Skip unused voices, preserving the original summation order.
        for (let k = 0; k < this.grainLimit; k++) {
          const grain = this.grains[k];
          if (grain.left <= 0) continue;
          const env = CLOUD_WINDOW[Math.floor((grain.total - grain.left) * CLOUD_WINDOW_LEN / grain.total)];
          let rPos = grain.pos;
          if (live) {
            if (rPos < grain.low) rPos = 2 * grain.low - rPos;
            if (rPos > grain.high) rPos = 2 * grain.high - rPos;
          }
          if (rPos > latest) rPos = latest;
          const idx = Math.floor(rPos), frac = rPos - idx;
          const i0 = idx & cMask, i1 = (idx + 1) & cMask;
          const sL = ringL[i0] + frac * (ringL[i1] - ringL[i0]);
          const sR = ringR[i0] + frac * (ringR[i1] - ringR[i0]);
          wetL += sL * env * grain.gL;
          wetR += sR * env * grain.gR;
          grain.pos += grain.rate;
          grain.left--;
        }
        // Compensate for decorrelation at the midpoint without touching the fader.
        const blend = live ? (1 + 1.21 * cloudWet * (1 - cloudWet)) * motion.advance() : 1;
        inL = (inL + cloudWet * (wetL - inL)) * blend;
        inR = (inR + cloudWet * (wetR - inR)) * blend;
      }
      const a1 = filterActive ? 1 / (1 + g * (g + damping)) : 0;
      for (let ch = 0; ch < 2; ch++) {
        let value = ch ? inR : inL;
        if (filterActive) {
          const v1 = a1 * (this.integrator1[ch] + g * (value - this.integrator2[ch]));
          const v2 = this.integrator2[ch] + g * v1;
          this.integrator1[ch] = 2 * v1 - this.integrator1[ch];
          this.integrator2[ch] = 2 * v2 - this.integrator2[ch];
          value += fw * (v2 - value);
        }
        if (phaseActive) {
          const a = ch ? phaseR : phaseL, stages = this.allpass[ch];
          let y = value + .3 * this.feedback[ch];
          for (let s = 0; s < stages.length; s++) {
            const next = a * y + stages[s];
            stages[s] = y - a * next;
            y = next;
          }
          this.feedback[ch] = y;
          value += pw * (y - value);
        }
        if (flangeActive) {
          const ring = this.flangeRing[ch];
          const position = this.write - this.delaySamples[ch];
          const index = Math.floor(position), first = ring[index & this.mask];
          const delayed = first + (position - index) * (ring[(index + 1) & this.mask] - first);
          ring[this.write] = value + .38 * delayed;
          value += flangeWet * (.82 * delayed - .28 * value);
          this.delaySamples[ch] += this.delaySlope[ch];
        }
        (ch ? outRight : outLeft)[i] = value;
      }
      if (flangeActive) this.write = (this.write + 1) & this.mask;
    }
    if (live && !settling) motion.listen(left, right, frames, this.cloudWrite);
    this.g = targetG;
    this.phaseWet = targetPhase;
    this.filterWet = targetFilter;
    this.flangeWet = flanger;
    this.cloudWet = cloud;
    while (this.grainLimit && !this.grains[this.grainLimit - 1].left) this.grainLimit--;
    if (cloudActive && !cloud) {
      this.grainLimit = 0;
      this.cloudSpawn = 0;
      motion.held = false;
      motion.phase = motion.ready = 0;
    }
    if (flangeActive && !flanger) {
      for (const ring of this.flangeRing) ring.fill(0);
    }
    if (phaseActive && !phaser) {
      this.feedback.fill(0);
      for (const stages of this.allpass) stages.fill(0);
    }
    if (filterActive && !filter) {
      this.integrator1.fill(0);
      this.integrator2.fill(0);
    }
  }
}

registerProcessor('antipode-texture', AntipodeTexture);
