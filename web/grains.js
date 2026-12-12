export const grainHop = rate => Math.round(rate * .045);

// Recover the dry input to the original capture, including clip fades and simultaneous clips.
function readWindow(clips, at, frames, rate, channelCount) {
  const channels = Array.from({length: channelCount}, () => new Float32Array(frames));
  for (const clip of clips) {
    const start = Math.round(clip.start * rate) - at;
    const length = Math.round(clip.duration * rate);
    const first = Math.max(0, start), end = Math.min(frames, start + length);
    if (first >= end) continue;
    const fade = Math.min(clip.fade * rate, length / 2);
    const ratio = clip.buffer.sampleRate / rate;
    for (let ch = 0; ch < channelCount; ch++) {
      const source = clip.buffer.getChannelData(ch);
      for (let i = first; i < end; i++) {
        const index = (i - start) * ratio + clip.offset * clip.buffer.sampleRate;
        const lo = Math.floor(index), a = source[lo] ?? 0;
        const sample = a + (index - lo) * ((source[lo + 1] ?? a) - a);
        channels[ch][i] += sample * Math.min(1, (i - start) / fade, (start + length - i) / fade);
      }
    }
  }
  return channels;
}

export function freezeSeed(clips, onset, position, rate, channelCount, hasSound) {
  const hop = grainHop(rate), span = 3 * hop;
  const last = Math.round(position * rate);
  const first = 128 * Math.ceil(Math.max(span, onset * rate) / 128);
  const stride = 128 * Math.ceil(hop / 2 / 128);
  let at = first;
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    // Skip gaps: the oldest hop of a usable snapshot must intersect a sounding clip.
    const earliest = clip.start * rate + 2 * hop;
    at = Math.max(at, first + Math.max(0, Math.ceil((earliest - first) / stride)) * stride);
    const until = Math.min(last, (clip.start + clip.duration) * rate + span);
    for (; at <= until; at += stride) {
      const from = (at - span) / rate, to = from + hop / rate;
      if (!clips.some(c => hasSound(c, from, to))) continue;
      const channels = readWindow(clips, at - span, span, rate, channelCount);
      const audible = channels.some(channel => channel.subarray(0, hop).some(value => Math.abs(value) > 1e-5));
      if (audible) return {channels, age: last - at};
    }
  }
}
