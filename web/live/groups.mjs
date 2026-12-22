import {shortName} from './arrangement.mjs';
import {groupName, validKnobs} from './set.mjs';

const normalized = name => name.normalize().toLocaleLowerCase('en-US');

function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// Import is all-or-nothing. Resolve IDs in the current order before showing any changes.
function readPlan(data, id, set) {
  if (!exact(data, ['version', 'id', 'tracks', 'groups']) || data.version !== 1 || data.id !== id) return;
  for (const kind of ['tracks', 'groups']) {
    const bank = data[kind];
    if (!Array.isArray(bank) || bank.length !== set[kind].length) return;
    const keys = ['id', 'knobs', kind === 'tracks' ? 'group' : 'name'];
    const ordered = set[kind].map(channel => bank.find(c => c?.id === channel.id));
    if (!ordered.every(c => exact(c, keys) && validKnobs(c.knobs))) return;
    data[kind] = ordered;
  }
  for (const {group} of data.tracks) {
    if (group !== null && !(Number.isInteger(group) && group >= 0 && group < data.groups.length)) return;
  }
  for (const [i, group] of data.groups.entries()) {
    const {name} = group;
    if (typeof name !== 'string' || !name.trim() || name.length > 32 || /\p{Cc}/u.test(name)) return;
    group.name = groupName(i, name);
  }
  return data;
}

// Only suggest repeated titles. A named or occupied bus is already part of the set.
function families(tracks, draft) {
  const free = draft.groups.flatMap(({name}, i) =>
    name === groupName(i) && !draft.tracks.some(t => t.group === i) ? [i] : []);
  const pending = new Map();
  tracks.forEach(({name}, i) => {
    if (draft.tracks[i].group !== null) return;
    const title = shortName(name);
    const key = normalized(title);
    if (!pending.has(key)) pending.set(key, {name: title.slice(0, 32), members: []});
    pending.get(key).members.push(draft.tracks[i]);
  });
  let count = 0;
  for (const {name, members} of pending.values()) {
    if (!free.length) break;
    if (members.length < 2 || draft.groups.some(g => normalized(g.name) === normalized(name))) continue;
    const group = free.shift();
    draft.groups[group].name = name;
    for (const track of members) track.group = group;
    count += members.length;
  }
  return count;
}

export function editGroups(root, set, apply, projectId) {
  const dialog = root.getElementById('groups');
  const editor = root.getElementById('group-editor');
  let imported = false;
  let draft = {
    version: 1, id: projectId,
    tracks: set.tracks.map(({id, group, knobs}) => ({id, group, knobs: [...knobs]})),
    groups: set.groups.map(({id, name, knobs}) => ({id, name, knobs: [...knobs]})),
  };
  function element(tag, className = '', text = '') {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  }
  function row(container, title, control) {
    const label = element('label');
    const span = element('span', '', title);
    span.title = title;
    label.append(span, control);
    container.append(label);
  }

  const fields = element('div', 'group-names');
  const tools = element('div', 'group-tools');
  const tracks = element('div', 'group-tracks');
  const actions = element('div', 'group-actions');
  const status = element('span');
  status.setAttribute('role', 'status');
  const suggest = element('button', 'box', 'Group by name');
  suggest.title = 'Group unassigned tracks that share the same name before the dash';
  tools.append(status, suggest);

  const inputs = draft.groups.map(({name}, i) => {
    const input = element('input');
    input.value = name;
    input.maxLength = 32;
    input.placeholder = groupName(i);
    input.setAttribute('aria-label', 'Name of group ' + (i + 1));
    input.oninput = () => {
      draft.groups[i].name = input.value.trim() || groupName(i);
      updateOptions(i);
      summary();
    };
    row(fields, String(i + 1), input);
    return input;
  });

  function optionName(i) {
    const {name} = draft.groups[i];
    return name === groupName(i) ? name : (i + 1) + ' · ' + name;
  }
  function updateOptions(i) {
    for (const select of selects) select.options[i + 1].textContent = optionName(i);
  }
  function summary(message) {
    const count = draft.tracks.filter(t => t.group !== null).length;
    const total = draft.tracks.length;
    const progress = count + ' / ' + total + (total === 1 ? ' track grouped' : ' tracks grouped');
    status.textContent = (message || progress) + (imported ? ' · Apply will also reassign the knobs.' : '');
  }
  const selects = set.tracks.map((track, i) => {
    const select = element('select');
    select.append(new Option('Ungrouped', ''));
    draft.groups.forEach((_, j) => select.append(new Option(optionName(j), String(j))));
    select.value = String(draft.tracks[i].group ?? '');
    select.onchange = () => {
      draft.tracks[i].group = select.value === '' ? null : Number(select.value);
      summary();
    };
    row(tracks, track.name, select);
    return select;
  });

  function preview() {
    inputs.forEach((input, i) => {
      input.value = draft.groups[i].name;
      updateOptions(i);
    });
    selects.forEach((select, i) => { select.value = String(draft.tracks[i].group ?? ''); });
    summary();
  }
  suggest.onclick = () => {
    if (families(set.tracks, draft)) preview();
    else summary('No matching tracks or available groups');
  };
  const cancel = element('button', 'box', 'Cancel');
  const confirm = element('button', 'box primary', 'Apply');
  cancel.onclick = () => dialog.close();
  confirm.onclick = () => {
    set.groups.forEach((g, i) => { g.name = draft.groups[i].name; });
    set.tracks.forEach((t, i) => { t.group = draft.tracks[i].group; });
    if (imported) {
      for (const kind of ['tracks', 'groups']) {
        set[kind].forEach((channel, i) => { channel.knobs = draft[kind][i].knobs; });
      }
    }
    apply();
    dialog.close();
  };
  const files = element('div', 'group-files');
  const load = element('button', 'box', 'Import');
  const picker = element('input');
  picker.type = 'file';
  picker.accept = '.json,application/json';
  picker.hidden = true;
  const save = element('button', 'box', 'Export');
  load.disabled = save.disabled = !projectId;
  load.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file || !projectId || load.disabled) return;
    if (file.size > 32 * 1024) return summary('This file exceeds 32 KiB.');
    const controls = [load, save, confirm, suggest, ...inputs, ...selects];
    for (const control of controls) control.disabled = true;
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { /* Invalid JSON is rejected like any other incompatible plan. */ }
    if (!dialog.open || !picker.isConnected) return;
    for (const control of controls) control.disabled = false;
    const plan = readPlan(data, projectId, set);
    if (!plan) return summary('Invalid plan or incompatible song.');
    draft = plan;
    imported = true;
    preview();
  };
  save.onclick = () => {
    const blob = new Blob([JSON.stringify(draft, null, 2)], {type: 'application/json'});
    const link = element('a');
    link.download = projectId + '.live.json';
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
  };
  files.append(load, picker, save);
  actions.append(files, cancel, confirm);
  summary();
  editor.replaceChildren(fields, tools, tracks, actions);
  dialog.showModal();
}
