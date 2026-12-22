import test from 'node:test';
import assert from 'node:assert/strict';
import {editGroups} from '../web/live/groups.mjs';
import {createSet} from '../web/live/set.mjs';

function panel(t, set) {
  const downloads = [];
  const element = tag => ({
    isConnected: true, click() { if (tag === 'a') downloads.push(this); },
    children: [], get options() { return this.children; },
    append(...items) { this.children.push(...items); },
    setAttribute(key, value) { this[key] = value; },
  });
  const editor = {replaceChildren(...items) { this.children = items; }};
  const dialog = {showModal() { this.open = true; }, close() { this.open = false; }};
  const root = {getElementById: id => ({groups: dialog, 'group-editor': editor})[id]};
  globalThis.document = {createElement: element};
  globalThis.Option = class { constructor(text, value) { this.textContent = text; this.value = value; } };
  t.after(() => { delete globalThis.document; delete globalThis.Option; });
  const apply = t.mock.fn();
  editGroups(root, set, apply, 'demo');
  const [names, tools, tracks, actions] = editor.children;
  const [files, cancel, confirm] = actions.children;
  const [load, picker, save] = files.children;
  function read(file) {
    picker.files = [file];
    return picker.onchange();
  }
  const controls = list => list.children.map(label => label.children[1]);
  return {dialog, apply, inputs: controls(names), selects: controls(tracks), suggest: tools.children[1],
    cancel, confirm, downloads, read, load, picker, save, status: tools.children[0]};
}

const fixture = () => createSet({tracks: [
  '01 Ink — Rise', '02 INK – Return', '03 Kick', '04 Halo — A', '05 Halo — B', '06 Ink',
].map((name, i) => ({id: 'p' + i, name}))});

test('family suggestions spare named buses, assigned tracks, singletons and the active mix until applied', t => {
  const set = fixture();
  const bus = set.groups[2], track = set.tracks[0];
  set.groups[0].name = 'Breath';
  set.tracks[5].group = 1;
  const before = structuredClone(set);
  const {dialog, apply, inputs, selects, suggest, confirm} = panel(t, set);
  assert.ok(dialog.open);
  suggest.onclick();
  assert.deepEqual(set, before);
  assert.deepEqual(selects.map(s => s.value), ['2', '2', '', '3', '3', '1']);
  assert.deepEqual(inputs.slice(0, 4).map(n => n.value), ['Breath', 'Group 2', 'Ink', 'Halo']);
  assert.equal(selects[0].options[3].textContent, '3 · Ink');
  confirm.onclick();
  assert.equal(apply.mock.callCount(), 1);
  assert.equal(dialog.open, false);
  assert.equal(set.tracks[0], track);
  assert.equal(set.groups[2], bus);
  assert.equal(bus.name, 'Ink');
  assert.deepEqual(set.tracks.map(t => t.group), [2, 2, null, 3, 3, 1]);
});

test('custom names and manual routing update the draft, with cancellation or no free bus', t => {
  const set = fixture();
  set.groups.forEach((g, i) => { g.name = 'Bus ' + i; });
  const before = structuredClone(set);
  const {dialog, apply, inputs, selects, suggest, cancel} = panel(t, set);
  inputs[0].value = ' Mist ';
  inputs[0].oninput();
  assert.equal(selects[4].options[1].textContent, '1 · Mist');
  selects[0].value = '0';
  selects[0].onchange();
  suggest.onclick();
  assert.deepEqual(selects.map(s => s.value), ['0', '', '', '', '', '']);
  cancel.onclick();
  assert.equal(dialog.open, false);
  assert.equal(apply.mock.callCount(), 0);
  assert.deepEqual(set, before);
});

function plan(set) {
  const knobs = ['pitch', 'freeze', 'delay'];
  return {
    version: 1, id: 'demo',
    tracks: set.tracks.map(({id}, i) => ({id, knobs, group: i === 0 ? 7 : null})).reverse(),
    groups: set.groups.map(({id}, i) => ({id, knobs, name: 'Bus ' + i})).reverse(),
  };
}

test('import previews reordered IDs, exports pending edits, and applies knobs without touching sound controls', async t => {
  const set = fixture();
  const track = set.tracks[0], bus = set.groups[7];
  track.solo = true;
  track.params.pitch = 32;
  bus.mute = true;
  bus.params.level = 50;
  const before = structuredClone(set);
  const ui = panel(t, set);
  const data = plan(set);
  await ui.read(new Blob([JSON.stringify(data)]));
  assert.equal(ui.selects[0].value, '7');
  assert.equal(ui.inputs[7].value, 'Bus 7');
  assert.equal(ui.selects[3].options[8].textContent, '8 · Bus 7');
  ui.inputs[7].value = 'Café';
  ui.inputs[7].oninput();
  assert.match(ui.status.textContent, /reassign.*knobs/);
  assert.deepEqual(set, before);

  t.mock.timers.enable({apis: ['setTimeout']});
  const url = t.mock.method(URL, 'createObjectURL', () => 'blob:demo');
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  ui.save.onclick();
  assert.equal(ui.downloads[0].download, 'demo.live.json');
  const exported = JSON.parse(await url.mock.calls[0].arguments[0].text());
  data.tracks.reverse();
  data.groups.reverse();
  data.groups[7].name = 'Café';
  assert.deepEqual(exported, data);
  t.mock.timers.tick(15000);
  assert.deepEqual(revoke.mock.calls[0].arguments, ['blob:demo']);
  assert.deepEqual(set, before);
  ui.confirm.onclick();
  assert.equal(set.tracks[0], track);
  assert.equal(set.groups[7], bus);
  for (const kind of ['tracks', 'groups']) {
    before[kind].forEach((channel, i) => Object.assign(channel, data[kind][i]));
  }
  assert.deepEqual(set, before);
});

test('legacy placeholders still allow grouping while custom names stay intact', async t => {
  const set = fixture();
  const ui = panel(t, set);
  const data = plan(set);
  data.groups.find(g => g.id === 'group:0').name = 'Groupe 1';
  data.groups.find(g => g.id === 'group:1').name = 'Groupe 2 · Synths';
  await ui.read(new Blob([JSON.stringify(data)]));
  assert.equal(ui.inputs[0].value, 'Group 1');
  ui.suggest.onclick();
  assert.equal(ui.inputs[0].value, 'INK');
  assert.equal(ui.inputs[1].value, 'Groupe 2 · Synths');
});

test('invalid, oversized or incompatible plans cannot change even the pending draft', async t => {
  const set = fixture();
  const before = structuredClone(set);
  const ui = panel(t, set);
  for (const change of [
    p => p.version++, p => p.id = 'other', p => p.monitor = .5,
    p => p.tracks.pop(), p => p.groups.push(p.groups[0]),
    p => p.tracks[0].id = p.tracks[1].id, p => p.groups[2].id = 'group:9',
    p => p.tracks[0].mute = false, p => p.groups[0].solo = true, p => p.groups[0].params = {},
    p => p.tracks[1].group = 8, p => p.tracks[2].group = '3',
    p => p.groups[0].name = '   ', p => p.groups[1].name = 'x'.repeat(33),
    p => p.tracks[0].knobs = ['dub', 'dub', 'pitch'], p => p.groups[0].knobs = ['level', 'dub', 'pitch'],
    p => p.groups[0].knobs = ['dub', 'space'], p => p.tracks[0] = null,
  ]) {
    const data = plan(set);
    change(data);
    await ui.read(new Blob([JSON.stringify(data)]));
    assert.match(ui.status.textContent, /Invalid/, String(change));
    assert.equal(ui.inputs[7].value, 'Group 8');
    assert.equal(ui.selects[0].value, '');
  }
  await ui.read(new Blob(['{']));
  assert.match(ui.status.textContent, /Invalid/);
  await ui.read({size: 32769, text: assert.fail});
  assert.match(ui.status.textContent, /32 KiB/);
  ui.confirm.onclick();
  assert.deepEqual(set, before);
});

test('cancel discards imports and a late read cannot update a closed or reopened dialog', async t => {
  const set = fixture();
  const before = structuredClone(set);
  const ui = panel(t, set);
  const file = new Blob([JSON.stringify(plan(set))]);
  await ui.read(file);
  ui.cancel.onclick();
  assert.deepEqual(set, before);
  ui.dialog.showModal();
  const late = ui.read(new Blob(['{']));
  assert.equal(ui.confirm.disabled, true);
  ui.cancel.onclick();
  ui.picker.isConnected = false;
  ui.dialog.showModal();
  await late;
  assert.match(ui.status.textContent, /reassign/);
  assert.equal(ui.apply.mock.callCount(), 0);
  assert.deepEqual(set, before);
});
