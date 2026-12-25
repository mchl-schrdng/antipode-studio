// Eight formant followers reshape a target using a stereo reference.
// Each band is a constant peak gain band-pass (Q = 2) shared by both signals.
class Formant {
  constructor(rate, hz) {
    const w = 2 * Math.PI * hz / rate;
    const a = Math.sin(w) / 4;
    this.c = a / (1 + a);
    this.x = 2 * Math.cos(w) / (1 + a);
    this.y = (a - 1) / (1 + a);
    this.reset();
  }

  reset() {
    this.a1 = this.a2 = this.b1 = this.b2 = this.power = 0;
    this.l1 = this.l2 = this.r1 = this.r2 = 0;
  }

  colour(block, n) {
    const {c, x, y} = this;
    const {refL, refR, highL, highR, wetL, wetR, energy, follow} = block;
    // Keep filter state in registers for a full render quantum.
    let {a1, a2, b1, b2, l1, l2, r1, r2, power} = this;
    for (let i = 0; i < n; i++) {
      const a = c * refL[i], b = c * refR[i];
      const l = c * highL[i], r = c * highR[i];
      const fa = a + a1, fb = b + b1, fl = l + l1, fr = r + r1;
      a1 = x * fa + a2; a2 = y * fa - a;
      b1 = x * fb + b2; b2 = y * fb - b;
      l1 = x * fl + l2; l2 = y * fl - l;
      r1 = x * fr + r2; r2 = y * fr - r;

      // Stereo power is independent of phase and overall reference level.
      power += follow * (.5 * (fa * fa + fb * fb) - power);
      const gain = .7 * (power - .09 * energy[i]) / (power + .16 * energy[i] + 1e-12);
      wetL[i] += gain * fl;
      wetR[i] += gain * fr;
    }
    this.a1 = a1; this.a2 = a2; this.b1 = b1; this.b2 = b2;
    this.l1 = l1; this.l2 = l2; this.r1 = r1; this.r2 = r2;
    this.power = power;
  }
}

const size = 128;

function blend(dry, difference, mix) {
  const wet = dry + difference;
  const excess = Math.abs(wet) - .75;
  if (excess <= 0) return dry + mix * difference;
  const capped = Math.sign(wet) * (.75 + .25 * excess / (.25 + excess));
  return dry + mix * (capped - dry);
}

export class Morph {
  constructor(rate) {
    this.slew = 1 / (.015 * rate);
    this.hold = .002 * rate;
    this.follow = 1 - Math.exp(-1 / (.009 * rate));
    this.split = 1 - Math.exp(-2 * Math.PI * 170 / rate);
    this.bank = [210, 350, 560, 900, 1450, 2350, 3900, 6800].map(hz => new Formant(rate, hz));
    for (const key of ['refL', 'refR', 'highL', 'highR', 'wetL', 'wetR', 'energy', 'depth']) {
      this[key] = new Float32Array(size);
    }
    this.reset();
  }

  reset() {
    this.mix = this.power = this.quiet = 0;
    this.lowL = this.lowR = this.crossL = this.crossR = 0;
    for (let i = 0; i < this.bank.length; i++) this.bank[i].reset();
  }

  process(left, right, sourceLeft, sourceRight, amount) {
    if (!sourceLeft?.length) sourceLeft = sourceRight;
    if (!sourceRight?.length) sourceRight = sourceLeft;
    if (!sourceLeft?.length) amount = 0;
    if (!amount && !this.mix) {
      if (this.quiet || this.power) this.reset();
      return;
    }
    const {bank, slew, follow, split, highL, highR, wetL, wetR, depth} = this;
    for (let start = 0; start < left.length; start += size) {
      const n = Math.min(size, left.length - start);
      for (let i = 0; i < n; i++) {
        const k = start + i;
        const a = this.refL[i] = sourceLeft?.[k] ?? 0;
        const b = this.refR[i] = sourceRight?.[k] ?? 0;
        const l = left[k], r = right[k];
        this.power += follow * (.5 * (a * a + b * b) - this.power);
        this.energy[i] = this.power;
        // Let the dry signal take over as the reference fades into noise.
        this.quiet = a || b ? 0 : this.quiet + 1;
        const target = this.quiet > this.hold ? 0 : amount * Math.max(0, Math.min(1, (this.power - 8e-10) * 5e7));
        this.mix += Math.max(-slew, Math.min(slew, target - this.mix));
        depth[i] = this.mix;

        // Protect the bass in the direct path.
        this.lowL += split * (l - this.lowL);
        this.lowR += split * (r - this.lowR);
        highL[i] = l - this.lowL;
        highR[i] = r - this.lowR;

        // At higher depth, use bounded cross-modulation to imprint moving
        // partials even on a narrow tone. No reference signal passes alone.
        const norm = 1 / Math.sqrt(this.power + 2e-8);
        const u = (.85 * a + .15 * b) * norm, v = (.85 * b + .15 * a) * norm;
        const modL = l * u / Math.sqrt(1 + .35 * u * u);
        const modR = r * v / Math.sqrt(1 + .35 * v * v);
        this.crossL += split * (modL - this.crossL);
        this.crossR += split * (modR - this.crossR);
        wetL[i] = this.mix * (.77 * (modL - this.crossL) - .29 * highL[i]);
        wetR[i] = this.mix * (.77 * (modR - this.crossR) - .29 * highR[i]);
      }

      for (let j = 0; j < bank.length; j++) bank[j].colour(this, n);
      for (let i = 0; i < n; i++) {
        if (!depth[i]) continue;
        left[start + i] = blend(left[start + i], wetL[i], depth[i]);
        right[start + i] = blend(right[start + i], wetR[i], depth[i]);
      }
      if (!amount && !this.mix) {
        this.reset();
        return;
      }
    }
  }
}
