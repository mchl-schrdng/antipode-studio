function pcm(value) {
  return Math.max(-32768, Math.min(32767, Math.round(value * 32768)));
}

class StereoTap extends AudioWorkletProcessor {
  constructor({processorOptions}) {
    super();
    this.start = processorOptions.start;
    this.maxFrames = processorOptions.maxFrames;
    this.stop = Infinity;
    this.next = null;
    this.block = new DataView(new ArrayBuffer(8192 * 4));
    this.count = 0;
    this.port.onmessage = ({data}) => { this.stop = data; };
  }

  flush() {
    if (!this.count) return;
    // Structured clone snapshots the packet. Reuse its allocation on this thread.
    this.port.postMessage({frame: this.next - this.count, count: this.count, bytes: this.block.buffer});
    this.count = 0;
  }

  process(inputs, outputs) {
    // Some engines still pull a connected input before the main thread
    // handles the final packet and disconnects the node.
    if (this.finished) return false;
    const after = currentFrame + outputs[0][0].length;
    const first = Math.max(this.start, currentFrame);
    if (this.next === null) {
      this.next = first;
      this.limit = first + this.maxFrames;
    }
    if (this.next !== first) {
      this.flush();
      this.finished = true;
      this.port.postMessage({gap: true});
      return false;
    }
    const left = inputs[0][0], right = inputs[0][1] ?? left;
    const end = Math.min(this.stop, this.limit);
    const until = Math.min(end, after);
    while (this.next < until) {
      const i = this.next - currentFrame;
      this.block.setInt16(this.count * 4, left ? pcm(left[i]) : 0, true);
      this.block.setInt16(this.count * 4 + 2, right ? pcm(right[i]) : 0, true);
      this.next++;
      if (++this.count * 4 === this.block.byteLength) this.flush();
    }
    if (after < end) return true;
    this.flush();
    this.finished = true;
    this.port.postMessage({done: true, limit: this.limit <= this.stop});
    return false;
  }
}

registerProcessor('antipode-live-take-v1', StereoTap);
