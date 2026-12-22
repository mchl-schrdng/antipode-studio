// Run with node --test test_recipes.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRecipeEditor } from '../web/recipes.js';

test('edits the selected layer, preserves the source on failure, and promotes a WAV only after editing', async () => {
  const controls = new Map();
  globalThis.Option = class {};
  const $ = id => {
    if (!controls.has(id)) controls.set(id, {
      replaceChildren() {}, contains() { return false; },
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return controls.get(id);
  };
  globalThis.document = { getElementById: $, activeElement: null };
  const recipe = {
    duration: 2, effects: { reverb_mix: 0.2 },
    layers: [{ preset: 'tone', duration: 2 }, { preset: 'glass', duration: 1, pan: 0.5, note: 'D3' }],
  };
  const track = { source: { kind: 'wav', path: 'glass.wav' } };
  let renders = 0;
  const render = createRecipeEditor({
    activeTrack: () => track, presets: () => ['tone', 'glass'], hasSidecar: () => true,
    loadSidecar: async () => recipe, status() {},
    apply: async (_, source) => {
      renders++;
      if (source.recipe.layers[1].duration > 2) throw new Error('duration');
      track.source = source;
      return true;
    },
  });
  const settled = () => new Promise(resolve => setImmediate(resolve));
  render();
  await $('recipe-load').onclick();
  $('recipe-open').onclick();
  $('recipe-apply').onclick();
  await settled();
  assert.equal(track.source.kind, 'wav');
  assert.equal(renders, 0);
  $('layer-picker').selectedIndex = 1;
  $('layer-picker').onchange();
  $('layer-duration').valueAsNumber = 3;
  $('layer-duration').onchange();
  await settled();
  assert.equal(track.source.kind, 'wav');
  assert.equal($('layer-error').textContent, 'duration');
  $('note').value = '330 Hz';
  $('note').onchange();
  await settled();
  assert.deepEqual(track.source.recipe.layers[1], { preset: 'glass', duration: 1, pan: 0.5, frequency: 330 });
  assert.deepEqual(track.source.recipe.layers[0], recipe.layers[0]);
  assert.deepEqual(track.source.recipe.effects, recipe.effects);
  $('layer-add').onclick();
  await settled();
  assert.equal($('layer-picker').selectedIndex, 2);
  $('layer-remove').onclick();
  await settled();
  assert.equal(track.source.recipe.layers.length, 2);
  $('recipe-open').onclick();
  $('recipe-json').value = '{';
  $('recipe-apply').onclick();
  assert.equal($('recipe-dialog').open, true);
  assert.ok($('recipe-error').textContent);
});

test('edits full Antipode recipe parameters: glide, fades, pan sweep, filters, seed, and master effects', async () => {
  const controls = new Map();
  globalThis.Option = class {};
  const $ = id => {
    if (!controls.has(id)) controls.set(id, {
      replaceChildren() {}, contains() { return false; },
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return controls.get(id);
  };
  globalThis.document = { getElementById: $, activeElement: null, querySelectorAll: () => [] };
  const track = {
    source: {
      kind: 'recipe',
      recipe: { duration: 4, seed: 10, peak_db: -4, layers: [{ preset: 'pad', note: 'D3', duration: 4 }] },
    },
  };
  const render = createRecipeEditor({
    activeTrack: () => track, presets: () => ['pad', 'kick', 'noise'], hasSidecar: () => false,
    loadSidecar: async () => null, status() {},
    apply: async (_, source) => { track.source = source; return true; },
  });
  const settled = () => new Promise(resolve => setImmediate(resolve));
  render();

  // Set glide end note, fades, pan sweep, layer filters, and master drive + reverb
  $('note-end').value = 'A3';
  $('note-end').onchange();
  await settled();
  assert.equal(track.source.recipe.layers[0].note_end, 'A3');

  $('layer-fade-in').value = '0.25';
  $('layer-fade-in').valueAsNumber = 0.25;
  $('layer-fade-in').onchange();
  await settled();
  assert.equal(track.source.recipe.layers[0].fade_in, 0.25);

  $('layer-pan').value = '-0.4';
  $('layer-pan').onchange();
  await settled();
  $('layer-pan-end').value = '0.6';
  $('layer-pan-end').onchange();
  await settled();
  assert.equal(track.source.recipe.layers[0].pan, -0.4);
  assert.equal(track.source.recipe.layers[0].pan_end, 0.6);

  $('layer-highpass').value = '120';
  $('layer-highpass').onchange();
  await settled();
  assert.equal(track.source.recipe.layers[0].highpass_hz, 120);

  $('rfx-drive').value = '2.5';
  $('rfx-drive').onchange();
  await settled();
  $('rfx-reverb-mix').value = '0.3';
  $('rfx-reverb-mix').onchange();
  await settled();
  assert.deepEqual(track.source.recipe.effects, { drive: 2.5, reverb_mix: 0.3 });

  // Duplicate layer and switch to kick -> automatically strips unsupported note_end
  $('layer-dup').onclick();
  await settled();
  assert.equal(track.source.recipe.layers.length, 2);
  $('preset').value = 'kick';
  $('preset').onchange();
  await settled();
  assert.equal(track.source.recipe.layers[1].preset, 'kick');
  assert.equal('note_end' in track.source.recipe.layers[1], false);

  // Reset master effects removes empty effects object
  $('rfx-reset').onclick();
  await settled();
  assert.equal('effects' in track.source.recipe, false);
});
