// Inharmonic bending modes of a suspended plate. Close pairs beat against
// each other and radiate to opposite sides of the stereo image.
const modes = [137, 204, 209, 328, 473, 654, 667, 1083, 1573, 2130, 3252, 4820];
const count = modes.length;

export class Gong {
  constructor(rate) {
    this.rate = rate;
    this.slew = 1 / (.018 * rate);
    this.fall = Math.exp(-1 / (.065 * rate));
    this.follow = 1 - Math.exp(-1 / (.24 * rate));
    this.low = 1 - Math.exp(-2 * Math.PI * 82 / rate);
    this.x = new Float64Array(count);
    this.y = new Float64Array(count);
    this.real = new Float64Array(count);
    this.imag = new Float64Array(count);
    this.gain = new Float64Array(count);
    this.reset();
  }

  reset() {
    this.amount = this.clock = this.tension = 0;
    this.source = this.ring = 0;
    this.lowL = this.lowR = this.contact = 0;
    this.x.fill(0);
    this.y.fill(0);
  }

  // Re-tune without interrupting the ringing. Each rotation is contractive,
  // even when the last part of the dial lets the close pairs howl.
  tune(mix) {
    const bend = .17 * mix * this.tension / (.08 + this.tension);
    const howl = Math.max(0, 5 * mix - 4);
    for (let k = 0; k < count; k++) {
      const pair = k === 1 || k === 2 || k === 5 || k === 6;
      const hz = modes[k] * (1 + bend * (1 - .06 * k));
      const angle = 2 * Math.PI * hz / this.rate;
      const seconds = (.14 + 2.8 * mix * mix + (pair ? 2 * howl : 0)) / (1 + .0007 * hz);
      const r = Math.exp(-6.91 / (seconds * this.rate));
      this.real[k] = r * Math.cos(angle);
      this.imag[k] = r * Math.sin(angle);
      this.gain[k] = Math.sqrt((1 - r * r) / count) * (pair ? 1 + .85 * howl : 1);
    }
  }

  process(left, right, amount) {
    if (!amount && !this.amount) return;
    const {real, imag, gain, x, y} = this;
    for (let i = 0; i < left.length; i++) {
      this.amount += Math.max(-this.slew, Math.min(this.slew, amount - this.amount));
      if (!this.amount) {
        this.reset();
        return;
      }
      const mix = this.amount;
      const l = left[i], r = right[i];
      this.lowL += this.low * (l - this.lowL);
      this.lowR += this.low * (r - this.lowR);
      const a = l - this.lowL, b = r - this.lowR;
      const hit = Math.max(Math.abs(a), Math.abs(b));
      this.tension = Math.max(hit, this.tension * this.fall);
      if (!(this.clock++ & 31)) this.tune(mix);

      // Chain contact: only changes in pressure above the moving threshold
      // excite the short, bright modes. No noise generator or free oscillator.
      const pressure = Math.max(0, hit - .42 * this.tension);
      const chain = 5 * mix * mix * (pressure - this.contact);
      this.contact = pressure;
      let odd = 0, even = 0;
      for (let k = 0; k < count; k++) {
        const input = (k & 1 ? b : a) + (k >= 7 ? chain : 0);
        const next = real[k] * x[k] - imag[k] * y[k] + gain[k] * input;
        y[k] = imag[k] * x[k] + real[k] * y[k];
        x[k] = next;
        if (k & 1) odd += next;
        else even += next;
      }
      const wetL = even + .38 * odd, wetR = odd + .38 * even;
      // Link both channels and let sustained excitation gently back off as
      // the plate fills up. The power window preserves the initial strike.
      this.source += this.follow * (l * l + r * r - this.source);
      this.ring += this.follow * (wetL * wetL + wetR * wetR - this.ring);
      const level = mix * Math.sqrt(this.source / (this.ring + .14 * this.source + 1e-10));
      const dry = 1 - .54 * mix * mix;
      const outL = dry * l + level * wetL, outR = dry * r + level * wetR;
      const peak = Math.max(Math.abs(outL), Math.abs(outR));
      // Linked soft knee narrows to zero on the way back to dry.
      const width = .25 * mix, excess = peak + width - 1;
      const guard = excess > 0 ? 1 - excess * excess / (peak * (width + excess)) : 1;
      left[i] = outL * guard;
      right[i] = outR * guard;
    }
  }
}
