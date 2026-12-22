import assert from 'node:assert/strict';
import test from 'node:test';
import {buildTemplates, createSoundStudio} from '../web/sound-studio.js';

test('all built-in sounds fit the recipe at every Studio tempo', () => {
  for (let bpm = 40; bpm <= 200; bpm++) {
    for (const {title, recipe} of buildTemplates(240 / bpm)) {
      for (const layer of recipe.layers) {
        assert.ok(layer.duration >= .02 && (layer.start ?? 0) + layer.duration <= recipe.duration + 1e-9,
          title + ' at ' + bpm + ' BPM');
      }
    }
  }
});

function editor(t, options) {
  const elements = new Map();
  function get(id) {
    if (!elements.has(id)) elements.set(id, {value: '', addEventListener() {}});
    return elements.get(id);
  }
  globalThis.document = {getElementById: get, querySelectorAll: () => []};
  t.after(() => { delete globalThis.document; });
  get('creator-dialog').open = true;
  get('creator-preset').value = 'pad';
  get('creator-note').value = 'D3';
  const studio = createSoundStudio({
    getBarSeconds: () => 2, status() {}, refreshLibrary: async () => {},
    addTrack: t.mock.fn(), replaceTrackSource: t.mock.fn(), ...options,
  });
  return {studio, get};
}

test('rejected recipes stay in the creator and cannot block autosave', async t => {
  const addTrack = t.mock.fn();
  const audio = {async buffer() { throw Error('Render rejected'); }};
  const {get} = editor(t, {addTrack, audio});
  await get('creator-add').onclick();
  assert.equal(addTrack.mock.callCount(), 0);
  assert.equal(get('creator-error').textContent, 'Render rejected');
  assert.equal(get('creator-dialog').open, true);
});

test('a late audition cannot play after the Studio stops or enters Live', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const start = t.mock.fn();
  const audio = {
    async wake() {}, buffer: () => pending,
    context: {createBufferSource: start},
  };
  const {studio, get} = editor(t, {audio});
  const preview = get('creator-audition').onclick();
  await Promise.resolve();
  studio.stopPreview();
  finish({});
  await preview;
  assert.equal(start.mock.callCount(), 0);
});

test('processing a WAV cannot mutate another project or overwrite a replaced source', async t => {
  const track = {source: {kind: 'wav', path: 'input.wav'}};
  let project = {tracks: [track]};
  const addTrack = t.mock.fn(), replaceTrackSource = t.mock.fn();
  const {get} = editor(t, {
    activeTrack: () => track, getProject: () => project, addTrack, replaceTrackSource,
    api: async () => ({name: 'output', path: 'output.wav'}),
  });
  const insert = get('proc-new-track').onclick();
  project = {tracks: []};
  await insert;
  assert.equal(addTrack.mock.callCount(), 0);
  project = {tracks: [track]};
  const replace = get('proc-apply').onclick();
  track.source = {kind: 'wav', path: 'replacement.wav'};
  await replace;
  assert.equal(replaceTrackSource.mock.callCount(), 0);
  await get('proc-apply').onclick();
  assert.equal(replaceTrackSource.mock.callCount(), 1);
});
