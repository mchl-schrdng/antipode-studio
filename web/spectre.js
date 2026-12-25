// Four overlapping Hann windows. One complex FFT carries both input channels.
const size = 512, half = size / 2, hop = size / 4, mask = size - 1;
const hann = new Float64Array(size);
const reversed = new Uint16Array(size);
const cosine = new Float64Array(half), sine = new Float64Array(half);
for (let i = 0; i < size; i++) {
  const phase = 2 * Math.PI * i / size;
  hann[i] = .5 - .5 * Math.cos(phase);
  reversed[i] = (reversed[i >> 1] >> 1) | ((i & 1) * half);
  if (i < half) {
    cosine[i] = Math.cos(phase);
    sine[i] = Math.sin(phase);
  }
}

// Input is written in bit-reversed order. The synthesis window folds in 1/N.
function transform(real, imag, sign) {
  for (let stride = 1; stride < size; stride *= 2) {
    const step = half / stride;
    for (let base = 0; base < size; base += 2 * stride) {
      for (let i = base, k = 0; i < base + stride; i++, k += step) {
        const j = i + stride;
        const c = cosine[k], s = sign * sine[k];
        const x = c * real[j] - s * imag[j], y = c * imag[j] + s * real[j];
        real[j] = real[i] - x;
        imag[j] = imag[i] - y;
        real[i] += x;
        imag[i] += y;
      }
    }
  }
}

function spread(power, position, energy) {
  const i = Math.floor(position), upper = energy * (position - i);
  power[i] += energy - upper;
  power[i + 1] += upper;
}

function soften(value) {
  const excess = Math.abs(value) - .68;
  return excess > 0 ? Math.sign(value) * (.68 + .3 * excess / (.3 + excess)) : value;
}

export class Spectre {
  constructor(rate) {
    this.rate = rate;
    this.slew = 1 / (.018 * rate);
    this.inL = new Float32Array(size);
    this.inR = new Float32Array(size);
    this.outL = new Float32Array(size);
    this.outR = new Float32Array(size);
    this.real = new Float64Array(size);
    this.imag = new Float64Array(size);
    this.power = new Float64Array(half);
    this.tail = new Float64Array(half);
    this.shift = new Float64Array(half);
    this.phase = new Float64Array(half);
    this.step = new Float64Array(half);
    // Inharmonic displacement and a slight independent drift per band.
    for (let k = 0; k < half; k++) {
      const skew = (k * .618033989) % 1;
      const shift = (186 + 117 * skew) * size / rate + Math.sqrt(k) * (.7 + 2.4 * skew);
      this.shift[k] = shift * Math.min(1, (half - 1 - k) / (.3 * half));
      this.step[k] = 2 * Math.PI * hop / size * ((k % 4) + .43 * (skew - .5));
    }
    this.reset();
  }

  reset() {
    this.write = this.mix = this.orbit = 0;
    this.inL.fill(0);
    this.inR.fill(0);
    this.outL.fill(0);
    this.outR.fill(0);
    this.tail.fill(0);
    for (let k = 0; k < half; k++) this.phase[k] = 2 * Math.PI * ((k * k * .414213562) % 1);
  }

  frame() {
    const {real, imag, power, tail, phase, write, mix} = this;
    for (let i = 0; i < size; i++) {
      const at = (write + i) & mask, bin = reversed[i];
      real[bin] = this.inL[at] * hann[i];
      imag[bin] = this.inR[at] * hann[i];
    }
    transform(real, imag, -1);

    // Fold mirrored bins for total stereo energy, then pull the two spectral
    // images apart. Interpolating power keeps sweeps smooth across bin edges.
    this.orbit += 2 * Math.PI * .19 * hop / this.rate;
    const bend = mix * mix * (.88 + .12 * Math.sin(this.orbit));
    power.fill(0);
    for (let k = 0; k < half; k++) {
      const mirror = k ? real[size - k] ** 2 + imag[size - k] ** 2 : 0;
      const energy = real[k] ** 2 + imag[k] ** 2 + mirror;
      const shift = this.shift[k] * bend;
      spread(power, Math.min(half - 2, Math.max(1, k + shift)), .72 * energy);
      spread(power, Math.min(half - 2, Math.max(1, k - .47 * shift)), .28 * energy);
    }

    // Diffuse the energy over time, retaining some of the attack. Positive
    // frequencies alone give a quadrature pair for the stereo side signal.
    const blend = .9 * mix;
    const follow = 1 - Math.exp(-hop / (this.rate * (.018 + .26 * mix ** 3)));
    real.fill(0);
    imag.fill(0);
    for (let k = 1; k < half; k++) {
      tail[k] += follow * (power[k] - tail[k]);
      if (tail[k] < 1e-18) tail[k] = 0;
      const magnitude = Math.sqrt((1 - blend) * power[k] + blend * tail[k]);
      phase[k] += this.step[k];
      const bin = reversed[k];
      real[bin] = magnitude * Math.cos(phase[k]);
      imag[bin] = magnitude * Math.sin(phase[k]);
    }
    transform(real, imag, 1);

    const pan = .16 * Math.sin(this.orbit);
    // Compensate for overlapping Hann windows and decorrelation with dry audio.
    const scale = (.61 + .8 * (1 - mix)) / size;
    for (let i = 0; i < size; i++) {
      const at = (write + i) & mask, gain = scale * hann[i];
      const mid = 1.16 * real[i], side = .8 * imag[i];
      this.outL[at] += gain * (mid + side) * (1 - pan);
      this.outR[at] += gain * (mid - side) * (1 + pan);
    }
  }

  process(left, right, amount) {
    if (!amount && !this.mix) return;
    for (let i = 0; i < left.length; i++) {
      this.mix += Math.max(-this.slew, Math.min(this.slew, amount - this.mix));
      if (!this.mix) {
        this.reset();
        return;
      }
      const at = this.write;
      this.inL[at] = left[i];
      this.inR[at] = right[i];
      left[i] += this.mix * (soften(this.outL[at]) - left[i]);
      right[i] += this.mix * (soften(this.outR[at]) - right[i]);
      this.outL[at] = this.outR[at] = 0;
      this.write = (at + 1) & mask;
      if (!(this.write % hop)) this.frame();
    }
  }
}
