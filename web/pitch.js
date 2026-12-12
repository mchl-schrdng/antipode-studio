import './texture.js';

// Overlap-add pitch shifting with waveform-matched grain starts. The source clock stays at 1×.
class AntipodePitch extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'semitones', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'a-rate' }];
  }

  constructor(options) {
    super();
    this.hop = Math.round(sampleRate * .016);
    this.search = Math.round(sampleRate * .010);
    this.referenceLength = Math.round(sampleRate * .006);
    this.latency = 2 * this.hop + this.search + 2 * this.referenceLength + 8;
    // A processor inserted mid-note needs a little input history before its wet signal is audible.
    this.fadeInAt = options.processorOptions?.liveInsertion ? this.latency + this.search + this.hop : 0;
    const size = 2 ** Math.ceil(Math.log2(2 * this.latency + this.search + 8));
    this.mask = size - 1;
    this.rings = Array.from({ length: options.outputChannelCount[0] }, () => new Float32Array(size));
    this.window = Float32Array.from({ length: this.hop }, (_, n) => .5 - .5 * Math.cos(Math.PI * n / this.hop));
    this.reference = new Float32Array(Math.ceil(this.referenceLength / 6));
    this.offsets = new Int32Array(this.reference.length);
    this.write = 0;
    this.phase = -1;
    this.stopped = false;
    this.port.onmessage = () => { this.stopped = true; };
  }

  sample(ring, position) {
    const index = Math.floor(position);
    const first = ring[index & this.mask];
    return first + (position - index) * (ring[(index + 1) & this.mask] - first);
  }

  match(nominal, rate) {
    let loudest = 0, channel = this.rings[0];
    for (let i = 0; i < this.offsets.length; i++) this.offsets[i] = Math.round(6 * i * rate);
    for (const ring of this.rings) {
      let energy = 0;
      for (let i = 0; i < this.reference.length; i++) {
        const s = ring[(Math.round(this.previous) + this.offsets[i]) & this.mask];
        energy += s * s;
      }
      if (energy > loudest) { loudest = energy; channel = ring; }
    }
    if (loudest < 1e-8) return nominal;
    for (let i = 0; i < this.reference.length; i++) {
      this.reference[i] = channel[(Math.round(this.previous) + this.offsets[i]) & this.mask];
    }
    let best = nominal, bestScore = -Infinity;
    for (let lag = -this.search; lag <= this.search; lag += 2) {
      let sum = 0, energy = 1e-12;
      for (let i = 0; i < this.reference.length; i++) {
        const s = channel[(nominal + lag + this.offsets[i]) & this.mask];
        sum += this.reference[i] * s;
        energy += s * s;
      }
      const score = sum / Math.sqrt(loudest * energy) - .012 * Math.abs(lag) / this.search;
      if (score > bestScore) { bestScore = score; best = nominal + lag; }
    }
    return best;
  }

  process(inputs, outputs, parameters) {
    if (this.stopped) return false;
    const input = inputs[0], output = outputs[0], pitches = parameters.semitones;
    for (let i = 0; i < output[0].length; i++, this.write++) {
      const slot = this.write & this.mask;
      const pitch = pitches.length === 1 ? pitches[0] : pitches[i];
      for (let ch = 0; ch < output.length; ch++) this.rings[ch][slot] = input[ch]?.[i] ?? 0;
      if (Math.abs(pitch) < 1e-5) {
        this.phase = -1;
        for (let ch = 0; ch < output.length; ch++) output[ch][i] = this.rings[ch][slot];
        continue;
      }
      const rate = 2 ** (pitch / 12);
      if (this.phase < 0) {
        this.previous = this.head = this.write - this.latency;
        this.phase = 0;
      } else if (this.phase === this.hop) {
        this.previous = this.head;
        this.head = this.match(this.write - this.latency, rate);
        this.phase = 0;
      }
      const crossfade = this.window[this.phase++];
      let wet = Math.min(1, Math.abs(pitch) * 8);
      if (this.fadeInAt) {
        wet *= Math.max(0, Math.min(1, (this.write - this.fadeInAt) / this.hop));
        if (this.write >= this.fadeInAt + this.hop) this.fadeInAt = 0;
      }
      for (let ch = 0; ch < output.length; ch++) {
        const ring = this.rings[ch];
        const a = this.sample(ring, this.previous), b = this.sample(ring, this.head);
        output[ch][i] = ring[slot] * (1 - wet) + wet * (a + crossfade * (b - a));
      }
      this.previous += rate;
      this.head += rate;
    }
    return true;
  }
}

registerProcessor('antipode-pitch', AntipodePitch);
