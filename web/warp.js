// A tempo-locked tape rewind. Each head reads the preceding slice backwards,
// bending its speed without touching the source playback rate or transport.
export class Warp {
  constructor(rate, beatSeconds) {
    this.beat = rate * beatSeconds;
    this.fade = .005 * rate;
    this.slew = 1 / (.012 * rate);
    this.dc = 1 - Math.exp(-2 * Math.PI * 18 / rate);
    const size = 2 ** Math.ceil(Math.log2(2 * this.beat + 4 * this.fade + 4));
    this.mask = size - 1;
    this.left = new Float32Array(size);
    this.right = new Float32Array(size);
    this.reset();
  }

  reset() {
    // The priming envelope makes samples before this write head unreachable.
    this.write = this.amount = 0;
    this.lowL = this.lowR = 0;
  }

  // Both channels use the same fractional positions.
  read(position, gain) {
    const index = Math.floor(position);
    const f = position - index;
    const i = index & this.mask, j = (index + 1) & this.mask;
    this.wetL += gain * (this.left[i] + f * (this.left[j] - this.left[i]));
    this.wetR += gain * (this.right[i] + f * (this.right[j] - this.right[i]));
  }

  tap(phase, length, bend, gain) {
    if (gain <= 0) return;
    const ready = this.write - 2 * length - 4 * this.fade - 4;
    if (ready <= 0) return;
    gain *= Math.min(1, ready / (2 * this.fade));
    this.wet += gain;
    const start = this.write - 4 - phase;
    const t = phase / length;
    // The long sweep decelerates from 3x to a stop. At the splice the
    // outgoing head coasts for 5 ms while the next one fades in.
    const curve = bend === 1 ? 1 - (1 - t) ** 3 : t + bend * t * (1 - t);
    if (phase < this.fade) {
      const x = phase / this.fade;
      const fadeIn = x * x * (3 - 2 * x);
      this.read(start - 2 * length - phase * (1 - bend), gain * (1 - fadeIn));
      gain *= fadeIn;
    }
    const position = start - length * curve;
    const speed = bend === 1 ? 3 * (1 - t) ** 2 : 1 + bend * (1 - 2 * t);
    if (speed > 1) {
      // Average across the sample footprint to soften foldback at high speed.
      const step = (speed - 1) * .5;
      this.read(position - step, gain / 3);
      this.read(position + step, gain / 3);
      gain /= 3;
    }
    this.read(position, gain);
  }

  process(left, right, amount, transportFrame) {
    const beat = this.beat;
    let phase = ((transportFrame % beat) + beat) % beat;
    for (let i = 0; i < left.length; i++) {
      // A replacement strip can be scheduled several bars in advance.
      if (!this.write && !left[i] && !right[i]) {
        if (++phase >= beat) phase -= beat;
        continue;
      }
      const slot = this.write & this.mask;
      this.left[slot] = left[i];
      this.right[slot] = right[i];
      if (this.amount !== amount) {
        this.amount += Math.max(-this.slew, Math.min(this.slew, amount - this.amount));
      }
      const drive = this.amount;
      if (drive > 0) {
        // Crossfade sixteenths, eighths and full beats instead of switching
        // buffer lengths abruptly while the player is moving the dial.
        const short = Math.max(0, Math.min(1, (.58 - drive) / .32));
        const long = Math.max(0, (drive - .62) / .38);
        const mix = .94 * drive * (2 - drive);
        this.wetL = this.wetR = this.wet = 0;
        this.tap(phase % (beat / 4), beat / 4, 0, mix * short);
        this.tap(phase % (beat / 2), beat / 2, -.82, mix * (1 - short - long));
        this.tap(phase, beat, 1, mix * long);
        const dry = 1 - this.wet;
        const gain = 1 + 1.25 * dry * this.wet;
        // Remove the subsonic drift of a slowing tape head from the wet path.
        this.lowL += this.dc * (this.wetL - this.lowL);
        this.lowR += this.dc * (this.wetR - this.lowR);
        left[i] = gain * (dry * left[i] + this.wetL - this.lowL);
        right[i] = gain * (dry * right[i] + this.wetR - this.lowR);
      } else this.lowL = this.lowR = 0;
      this.write++;
      if (++phase >= beat) phase -= beat;
    }
  }
}
