// Stereo PCM s16le at 48 kHz. A 120 ms packet contains exactly five MP3 frames.
const PACKET_BYTES = 5760 * 4;

function pcm(sample) {
  return Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
}

class WiiMTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new DataView(new ArrayBuffer(PACKET_BYTES));
    this.offset = 0;
    this.port.onmessage = ({data}) => { if (data === 'stop') this.stopped = true; };
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    const left = inputs[0][0], right = inputs[0][1] ?? left;
    // The destination pulls a silent output, so the stream clock survives a pause.
    const frames = outputs[0][0].length;
    for (let i = 0; i < frames; i++) {
      if (left) {
        this.packet.setInt16(this.offset, pcm(left[i]), true);
        this.packet.setInt16(this.offset + 2, pcm(right[i]), true);
      }
      this.offset += 4;
      if (this.offset === PACKET_BYTES) {
        const {buffer} = this.packet;
        this.port.postMessage(buffer, [buffer]);
        this.packet = new DataView(new ArrayBuffer(PACKET_BYTES));
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('antipode-wiim-tap', WiiMTap);
