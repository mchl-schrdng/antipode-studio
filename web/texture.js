import {grainHop} from './grains.js';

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

class AntipodeTexture extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      ...['phaser', 'filter', 'flanger', 'cloud'].map(name => ({name, defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate'})),
      {name: 'cloudSize', defaultValue: .14, minValue: .015, maxValue: .5, automationRate: 'k-rate'},
      {name: 'cloudDensity', defaultValue: 20, minValue: 2, maxValue: 48, automationRate: 'k-rate'},
      {name: 'cloudSpray', defaultValue: .35, minValue: 0, maxValue: 1, automationRate: 'k-rate'},
      {name: 'cloudJitter', defaultValue: 0, minValue: 0, maxValue: 12, automationRate: 'k-rate'},
      {name: 'clockOffset', defaultValue: 0, automationRate: 'k-rate'},
    ];
  }

  constructor() {
    super();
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
    this.grains = Array.from({length: 32}, () => ({left: 0, total: 1, pos: 0, rate: 1, gL: 0, gR: 0}));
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
    const [left, right] = inputs[0], [outLeft, outRight] = outputs[0];
    const frames = outLeft.length;
    const phaser = params.phaser[0], filter = params.filter[0], flanger = params.flanger[0];
    const cloud = params.cloud?.[0] ?? 0;

    if (!phaser && !filter && !flanger && !cloud && !this.filterWet && !this.phaseWet && !this.flangeWet && !this.cloudWet) {
      this.recordCloudBlock(left, right, frames);
      if (left) outLeft.set(left); else outLeft.fill(0);
      if (right) outRight.set(right); else outRight.fill(0);
      return true;
    }

    const time = currentTime + params.clockOffset[0];
    const cloudActive = cloud > 0 || this.cloudWet > 0;
    const cloudSize = Math.max(.015, Math.min(.5, params.cloudSize?.[0] ?? .14));
    const cloudDensity = Math.max(2, Math.min(48, params.cloudDensity?.[0] ?? 20));
    const cloudSpray = Math.max(0, Math.min(1, params.cloudSpray?.[0] ?? .35));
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
      const cSlot = this.cloudWrite & this.cloudMask;
      this.cloudRing[0][cSlot] = inL;
      this.cloudRing[1][cSlot] = inR;
      this.cloudWrite++;
      if (this.cloudFilled < this.cloudMask - 256) this.cloudFilled++;
      if (cloudActive) {
        cloudWet += cloudStep;
        if (cloud > 0 && this.cloudFilled >= 32 && --this.cloudSpawn <= 0) {
          this.cloudSpawn = sampleRate / cloudDensity;
          const grain = this.grains.find(item => item.left <= 0);
          if (grain) {
            const total = Math.max(32, Math.round(cloudSize * sampleRate));
            const semi = cloudJitter ? (this.random() * 2 - 1) * cloudJitter : 0;
            const rate = 2 ** (semi / 12);
            const minBack = Math.ceil(Math.max(0, (rate - 1) * total)) + 8;
            const maxAvail = Math.max(2, this.cloudFilled - 4);
            const back = Math.min(maxAvail, minBack + this.random() * sampleRate * (.012 + cloudSpray * 1.15));
            const pan = (this.random() * 2 - 1) * (.25 + .65 * cloudSpray);
            grain.left = grain.total = total;
            grain.pos = this.cloudWrite - 1 - back;
            grain.rate = rate;
            grain.gL = Math.sqrt(.5 * (1 - pan)) * cloudLevel * Math.SQRT2;
            grain.gR = Math.sqrt(.5 * (1 + pan)) * cloudLevel * Math.SQRT2;
          }
        }
        let wetL = 0, wetR = 0;
        const ringL = this.cloudRing[0], ringR = this.cloudRing[1], cMask = this.cloudMask;
        const latest = this.cloudWrite - 2;
        for (let k = 0; k < this.grains.length; k++) {
          const grain = this.grains[k];
          if (grain.left <= 0) continue;
          const env = CLOUD_WINDOW[Math.floor((grain.total - grain.left) * CLOUD_WINDOW_LEN / grain.total)];
          const rPos = grain.pos > latest ? latest : grain.pos;
          const idx = Math.floor(rPos), frac = rPos - idx;
          const i0 = idx & cMask, i1 = (idx + 1) & cMask;
          const sL = ringL[i0] + frac * (ringL[i1] - ringL[i0]);
          const sR = ringR[i0] + frac * (ringR[i1] - ringR[i0]);
          wetL += sL * env * grain.gL;
          wetR += sR * env * grain.gR;
          grain.pos += grain.rate;
          grain.left--;
        }
        inL += cloudWet * (wetL - inL);
        inR += cloudWet * (wetR - inR);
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
    this.g = targetG;
    this.phaseWet = targetPhase;
    this.filterWet = targetFilter;
    this.flangeWet = flanger;
    this.cloudWet = cloud;
    if (cloudActive && !cloud) {
      for (const grain of this.grains) grain.left = 0;
      this.cloudSpawn = 0;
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
    return true;
  }
}

registerProcessor('antipode-texture', AntipodeTexture);
