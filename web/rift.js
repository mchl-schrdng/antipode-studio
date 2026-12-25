// Fold the body and saturate the attack independently, keeping the sub dry.
// This smooth periodic transfer has no corners at the fold points.
function fold(x) {
  x -= 4 * Math.floor((x + 1) * .25);
  if (x > 1) x = 2 - x;
  return x * (1.5 - .5 * x * x);
}

function clear(c) {
  c.delay.fill(0);
  c.sub = c.mid = c.damp = c.peak = c.last = c.dc = c.amount = c.write = 0;
}

export class Rift {
  constructor(rate) {
    this.slew = 1 / (.012 * rate);
    const pole = hz => 1 - Math.exp(-2 * Math.PI * hz / rate);
    this.low = pole(105);
    this.high = pole(2700);
    this.damping = pole(4100);
    this.release = Math.exp(-1 / (.026 * rate));
    const period = Math.round(rate / 187);
    this.left = {delay: new Float32Array(period)};
    this.right = {delay: new Float32Array(period)};
    this.reset();
  }

  reset() {
    clear(this.left);
    clear(this.right);
  }

  channel(c, samples, amount) {
    let {sub, mid, damp, peak, last, dc, delay, amount: a, write} = c;
    for (let i = 0; i < samples.length; i++) {
      a += Math.max(-this.slew, Math.min(this.slew, amount - a));
      if (!a) return clear(c);
      const mix = a * (2 - a);
      const drive = .8 + 5.2 * a * a;
      const feedback = .72 * a * a;
      const x = samples[i];
      sub += this.low * (x - sub);
      const upper = x - sub;
      mid += this.high * (upper - mid);
      const air = upper - mid;

      // Damped comb *before* the fold, so increasing drive cannot destabilize it.
      damp += this.damping * (delay[write] - damp);
      const body = mid + feedback * damp;
      delay[write] = Math.abs(body) < 1e-16 ? 0 : body;
      peak = Math.max(Math.abs(body), Math.abs(air), peak * this.release);
      const scale = peak + .004;
      const edge = (1 + 4 * mix) * air / scale;
      const bend = drive * body / scale;
      // Include the midpoint to soften aliasing when the body folds repeatedly.
      const shaped = .5 * (fold(bend) + fold(.5 * (bend + last)));
      last = bend;
      const wet = scale * (.49 * shaped + .57 * edge / (1 + Math.abs(edge)));
      const residual = wet - upper;
      dc += this.low * (residual - dc);
      const result = x + residual - dc;
      const excess = Math.abs(result) - .68;
      const limited = excess > 0 ? Math.sign(result) * (.68 + .3 * excess / (.3 + excess)) : result;
      samples[i] = x + mix * (limited - x);
      if (++write === delay.length) write = 0;
    }
    c.sub = sub;
    c.mid = mid;
    c.damp = damp;
    c.peak = peak;
    c.last = last;
    c.dc = dc;
    c.amount = a;
    c.write = write;
  }

  process(left, right, amount) {
    if (!amount && !this.left.amount) return;
    this.channel(this.left, left, amount);
    this.channel(this.right, right, amount);
  }
}
