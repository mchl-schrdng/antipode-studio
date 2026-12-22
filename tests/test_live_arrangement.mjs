import assert from 'node:assert/strict';
import test from 'node:test';
import {arrange, planRegions, preparedLabels} from '../web/live/arrangement.mjs';
import {sourceId} from '../web/live/session.mjs';

test('prepared banks use local clip labels for their eight channels and both alternate routes', () => {
  const clips = Object.fromEntries(Array.from({length:10}, (_, i) =>
    [sourceId(i+1), {label:'Channel ' + (i+1) + ' — Variation'}]));
  const {names, sources} = preparedLabels(clips);
  assert.deepEqual(names, ['Channel 1', 'Channel 2', 'Channel 3', 'Channel 4', 'Channel 5',
    'Channel 6 / Channel 7', 'Channel 8 / Channel 10', 'Channel 9']);
  assert.equal(sources[5], 'Channel 6 — Variation / Channel 7 — Variation');
  assert.equal(sources[6], 'Channel 8 — Variation / Channel 10 — Variation');
});

function fixture(count, bars = 4, bpm = 120) {
  const starts = Array.from({length: Math.ceil(bars / 4)}, (_, i) => i * 4);
  const tracks = Array.from({length: count}, (_, i) => ({
    id: 'id' + i, name: (i + 1) + ' Track ' + (i + 1) + ' — Sound',
    starts: [...starts], offset: 0, loopBars: 4, muted: false, gainDb: -6,
  }));
  const buffers = new Map(tracks.map(track => [track.id, {duration: 4 * 240 / bpm}]));
  return {project: {bpm, bars, tracks}, buffers};
}

// Small stereo buffers keep the largest test lightweight. The frames at
// 48 kHz are counted separately to check the real memory budget.
function stereo(seconds, level = .5) {
  const sampleRate = 1000;
  const length = Math.round(seconds * sampleRate);
  const channels = [new Float32Array(length).fill(level), new Float32Array(length).fill(-level)];
  return {sampleRate, length, numberOfChannels: 2, getChannelData: c => channels[c]};
}

function prepare({project, buffers}, overrides = {}) {
  const calls = [];
  const task = arrange(project, buffers, {
    signal: new AbortController().signal,
    progress() {},
    async render(region, input, start, bars) {
      assert.equal(input, buffers);
      for (const track of region.tracks) {
        assert.deepEqual(track, project.tracks.find(t => t.id === track.id));
      }
      calls.push({start, bars, tracks: region.tracks.map(track => track.id)});
      return stereo(bars * 240 / region.bpm);
    },
    ...overrides,
  });
  return {task, calls};
}

test('one track keeps its mix, has a single playable column and leaves the arrangement untouched', async () => {
  const input = fixture(1);
  const track = input.project.tracks[0];
  track.fx = {automation: {delay: [{beat: 4, value: .4}]}};
  track.reverse = true;
  const before = structuredClone(input);
  const {task, calls} = prepare(input);
  const bank = await task;
  assert.deepEqual(input, before);
  assert.deepEqual(calls, [{start: 0, bars: 4, tracks: ['id0']}]);
  assert.equal(bank.scenes.length, 1);
  assert.equal(bank.names[0], 'Track 1');
  assert.equal(bank.sources[0], track.name);
  assert.equal(bank.previews.length, 8);
  assert.deepEqual(bank.previews, bank.scenes[0].slots);
  assert.deepEqual(bank.previews.slice(1), Array(7).fill(0));
  const clip = bank.clips[sourceId(bank.previews[0])];
  assert.equal(clip.gainDb, 0, 'rendered track gain is not applied twice');
  assert.equal(clip.peaks.length, 96);
  assert.equal(Math.max(...clip.peaks), 1);
  for (const channel of [0, 1]) {
    const samples = clip.buffer.getChannelData(channel);
    assert.equal(samples.length, 8000);
    assert.equal(Math.abs(samples[0]), 0);
    assert.equal(Math.abs(samples.at(-1)), 0);
    assert.equal(samples[100], channel ? -.5 : .5);
  }
});

for (const [count, bpm] of [[20, 96], [24, 40]]) {
  test(count + ' concurrent tracks stay on eight fixed columns within the memory budget', async () => {
    const input = fixture(count, 256, bpm);
    const {task, calls} = prepare(input);
    const bank = await task;
    assert.equal(bank.scenes.length, 5);
    assert.equal(calls.length, 40);
    assert.equal(Object.keys(bank.clips).length, 40);
    const expected = input.project.tracks.map(t => t.id).sort();
    const columns = calls.slice(0, 8).map(c => c.tracks);
    let bytes = 0;
    for (const [index, scene] of bank.scenes.entries()) {
      const row = calls.slice(index * 8, (index + 1) * 8);
      assert.deepEqual(row.flatMap(c => c.tracks).sort(), expected);
      assert.deepEqual(row.map(c => c.tracks), columns);
      assert.ok(row.every(c => c.start === row[0].start && c.bars === bank.bars));
      assert.ok(row[0].start + bank.bars <= input.project.bars);
      if (index) assert.ok(row[0].start > calls[(index - 1) * 8].start);
      assert.equal(scene.slots.length, 8);
      for (const slot of scene.slots) {
        const {buffer, bars} = bank.clips[sourceId(slot)];
        const duration = buffer.length / buffer.sampleRate;
        assert.equal(duration, bars * 240 / bpm);
        assert.ok(duration <= 10);
        bytes += Math.round(duration * 48000) * 2 * Float32Array.BYTES_PER_ELEMENT;
      }
    }
    const maxBytes = 5 * 8 * 10 * 48000 * 2 * Float32Array.BYTES_PER_ELEMENT;
    assert.ok(bytes <= maxBytes);
    if (bpm === 96) assert.equal(bytes, maxBytes);
  });
}

test('loops use whole bars within ten seconds even at tempo boundaries', () => {
  for (const [length, bpm, width] of [[8, 40, 1], [8, 48, 2], [8, 95, 2], [8, 96, 4],
                                     [8, 200, 4], [3, 120, 2], [1, 120, 1]]) {
    const {project, buffers} = fixture(1, length, bpm);
    const {regions, bars} = planRegions(project, buffers);
    assert.equal(bars, width);
    assert.ok(regions.every(r => r.end - r.start === width));
    assert.ok(regions.length <= 5 && regions.every(r => r.start >= 0 && r.end <= length));
    if (length <= 5 * width) assert.equal(regions.at(-1).end, length);
  }
});

test('a project ending on a partial bar still launches its last loop on a downbeat', async () => {
  const {task, calls} = prepare(fixture(1, 8.5));
  const bank = await task;
  assert.deepEqual(calls.map(c => c.start), [0, 4, 5]);
  assert.ok(calls.every(c => c.bars === 4));
  assert.deepEqual(bank.scenes.map(s => s.name), ['Bar 001', 'Bar 005', 'Bar 006']);
});

test('placements obey offsets and exclusive ends, ignoring muted, absent and exhausted clips', async () => {
  const input = fixture(5, 20);
  const [early, late, muted, empty, exhausted] = input.project.tracks;
  Object.assign(early, {starts: [0], loopBars: 8, offset: 3});
  input.buffers.set(early.id, {duration: 11}); // After offset, exactly four bars.
  late.starts = [16];
  late.name = '02 Track 1 — Return';
  muted.muted = true;
  empty.starts = [];
  input.buffers.delete(muted.id);
  input.buffers.delete(empty.id);
  exhausted.offset = input.buffers.get(exhausted.id).duration;
  const {task, calls} = prepare(input);
  const bank = await task;
  assert.deepEqual(calls, [{start: 0, bars: 4, tracks: [early.id]}, {start: 16, bars: 4, tracks: [late.id]}]);
  assert.deepEqual(bank.scenes.map(s => s.name), ['Bar 001', 'Bar 017']);
  assert.ok(bank.scenes.every(s => s.slots[0] && s.slots.slice(1).every(slot => !slot)));
  assert.equal(bank.previews[0], bank.scenes[0].slots[0]);
});

test('a newly heard family can outrank a denser section of already represented tracks', () => {
  const {project, buffers} = fixture(3, 40);
  for (const track of project.tracks.slice(0, 2)) track.starts = track.starts.filter(n => n !== 12);
  project.tracks[2].starts = [12];
  const {regions} = planRegions(project, buffers);
  assert.deepEqual(regions.map(r => r.start), [0, 12, 16, 24, 32]);
});

test('silent renders never leave empty scenes, dangling previews or missing shortcuts', async () => {
  const input = fixture(1, 16);
  const bank = await prepare(input, {
    render: async (_, buffers, start) => stereo(8, start === 4 || start === 12 ? .1 : 0),
  }).task;
  assert.deepEqual(bank.scenes.map(s => s.name), ['Bar 005', 'Bar 013']);
  assert.deepEqual(bank.scenes.map(s => s.key), ['O', 'F']);
  assert.equal(bank.previews[0], bank.scenes[0].slots[0]);
  assert.equal(Object.keys(bank.clips).length, 2);
  for (const scene of bank.scenes) assert.ok(bank.clips[sourceId(scene.slots[0])]);
  await assert.rejects(prepare(input, {render: async () => stereo(8, 0)}).task, /No audible clips/);
  input.buffers.clear();
  await assert.rejects(prepare(input).task, /Missing audio/);
  input.project.tracks[0].muted = true;
  await assert.rejects(prepare(input).task, /audible clip/);
});

test('cancellation before or during a render prevents further rendering and discards the result', async () => {
  for (const phase of ['before', 'progress', 'render']) {
    const controller = new AbortController();
    const rendered = stereo(8);
    let renders = 0;
    if (phase === 'before') controller.abort();
    const {task} = prepare(fixture(8, 20), {
      signal: controller.signal,
      progress() { if (phase === 'progress') controller.abort(); },
      async render() {
        renders++;
        controller.abort();
        return rendered;
      },
    });
    await assert.rejects(task, {name: 'AbortError'});
    assert.equal(renders, phase === 'render' ? 1 : 0);
    assert.equal(rendered.getChannelData(0)[0], .5, 'no taper runs after cancellation');
  }
});
