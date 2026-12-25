import {barSeconds} from './audio.js';
import {CurveSelection, describeTrack, origins, trackSummary, TraceStore, updateMix} from './track-details.js';
import {formatCurveValue, laneValueAt} from './timeline-curves.js';
import {curveGraph} from './curve-graph.js';

const $ = id => document.getElementById(id);
function element(tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function button(cls, title, action, text) {
  const node = element('button', cls, text);
  node.type = 'button';
  node.title = title;
  node.setAttribute('aria-label', title);
  node.onclick = action;
  return node;
}

function field(name, value) {
  const row = element('div', 'detail-field');
  row.append(element('span', '', name), element('span', '', value));
  return row;
}

const keyOf = line => line.source + ':' + line.key;

export function createTimeline({fetchTrace, openSource, edit, seek, resize, initialMode, saveMode}) {
  const panel = $('track-details'), menu = $('source-list'), mode = $('curve-mode');
  const tip = $('curve-readout'), small = matchMedia('(max-width: 1110px)');
  const models = new Map(), rows = new Map(), graphs = new WeakMap();
  const traces = new TraceStore(fetchTrace, path => {
    for (const track of project.tracks) {
      if (track.source.path === path) describe(track);
    }
    updateSources();
    render();
  });
  let project, catalogue, activeId, beat = 0, selection = new CurveSelection(initialMode);
  const view = $('timeline').parentElement, map = $('arrangement-map');
  let sources = [], readings = [], panelReadings = [], panelModel, panelKey;
  const active = () => models.get(activeId);

  function locate(seconds) {
    const total = project.bars * barSeconds(project);
    const label = view.querySelector('.ruler-label').offsetWidth;
    const x = seconds / total * ($('timeline').offsetWidth - label);
    if (x < view.scrollLeft || x > view.scrollLeft + view.clientWidth - label) {
      view.scrollLeft = x - (view.clientWidth - label) / 2;
    }
    seek(seconds);
  }

  map.onclick = event => {
    const rect = map.getBoundingClientRect();
    const ratio = event.detail ? (event.clientX - rect.left) / rect.width : beat / (project.bars * 4);
    locate(Math.max(0, Math.min(1, ratio)) * project.bars * barSeconds(project));
  };

  function updateWindow() {
    if (!project) return;
    const label = view.querySelector('.ruler-label').offsetWidth;
    const span = Math.max(1, $('timeline').offsetWidth - label);
    const left = Math.max(0, view.scrollLeft / span);
    const width = Math.min(1, (view.clientWidth - label) / span);
    $('map-window').style.left = left * 100 + '%';
    $('map-window').style.width = width * 100 + '%';
    const from = 1 + Math.floor(left * project.bars);
    const to = Math.ceil(Math.min(1, left + width) * project.bars);
    $('measure-range').textContent = 'Bars ' + from + ' – ' + to;
  }
  view.addEventListener('scroll', updateWindow, {passive: true});

  function overview() {
    const svg = map.querySelector('svg');
    const height = 24 / Math.max(1, project.tracks.length);
    svg.replaceChildren(...project.tracks.map((track, i) => {
      const strip = document.createElementNS(svg.namespaceURI, 'path');
      strip.setAttribute('stroke', rows.get(track.id).node.style.getPropertyValue('--track-color'));
      strip.setAttribute('stroke-width', height * .77);
      const pieces = track.starts.map(start => {
        const length = Math.min(project.bars - start, track.loopBars);
        return 'M' + (1000 * start / project.bars) + ',' + ((i + .5) * height) + 'h' + (1000 * length / project.bars);
      });
      strip.setAttribute('d', pieces.join(''));
      return strip;
    }));
    updateWindow();
  }

  function showPanel(show) {
    if (panel.hidden === !show) return;
    panel.hidden = !show;
    $('detail-toggle').setAttribute('aria-expanded', String(show));
    resize();
  }
  $('detail-toggle').onclick = () => showPanel(panel.hidden);
  $('detail-close').onclick = () => {
    showPanel(false);
    $('detail-toggle').focus({preventScroll: true});
  };
  small.addEventListener('change', () => showPanel(!small.matches));
  showPanel(!small.matches);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden && !document.querySelector('dialog[open]') &&
        (panel.contains(event.target) || event.target.closest('.timeline-body'))) {
      showPanel(false);
      rows.get(activeId)?.node.querySelector('.track-name').focus({preventScroll: true});
    }
  });
  window.addEventListener('scroll', () => { tip.hidden = true; }, true);
  mode.onchange = () => {
    selection.mode = mode.value;
    const current = selection.focus(active());
    if (mode.value === 'pins' && !selection.pins.length && current) selection.pins.push(current.id);
    saveMode(mode.value === 'off' ? 'off' : 'auto');
    render();
  };
  menu.onchange = () => {
    const source = sources[menu.value];
    menu.value = '';
    if (source) openSource(source);
  };

  function updateSources() {
    const entries = new Map();
    for (const model of models.values()) {
      for (const source of model.sources) entries.set(source.path ?? model.track.id, source);
    }
    sources = [...entries.values()];
    menu.replaceChildren(new Option('Sources', ''));
    menu.options[0].disabled = true;
    sources.forEach((source, i) => menu.add(new Option(source.name, String(i))));
    menu.value = '';
    menu.disabled = !sources.length;
    menu.title = sources.length ? 'Explore this project’s Antipode sources' : 'No verified recipes in this project';
  }

  function describe(track) {
    const sound = catalogue.get(track.source.path);
    models.set(track.id, describeTrack(project, track, sound, traces.get(sound)));
  }

  function reset() {
    traces.clear();
    selection = new CurveSelection(selection.mode === 'off' ? 'off' : 'auto');
    beat = 0;
    panelModel = null;
    panelKey = null;
    view.scrollTo(0, 0);
  }

  function rebuild(song, sounds, selected, rescan = false) {
    if (rescan) traces.clear();
    project = song;
    catalogue = new Map(sounds.map(sound => [sound.path, sound]));
    activeId = selected;
    rows.clear();
    models.clear();
    for (const node of $('tracks').querySelectorAll('.track')) rows.set(node.dataset.id, {node});
    project.tracks.forEach(describe);
    overview();
    updateSources();
    render();
  }

  function refreshMix(track) {
    const model = models.get(track.id);
    if (!model) return;
    models.set(track.id, updateMix(project, model));
    render();
  }

  function refresh(track) {
    if (!rows.has(track.id)) return;
    const previous = models.get(track.id);
    describe(track);
    if (previous.sources.length || models.get(track.id).sources.length) updateSources();
    render();
  }

  function select(id) {
    if (activeId !== id) {
      activeId = id;
      render();
    }
  }

  function pinButton(model, line) {
    const pinned = selection.pins.includes(line.id);
    const title = (pinned ? 'Unpin ' : 'Pin ') + line.label + ' · ' + model.track.name;
    const pin = button('pin-curve', title, () => {
      selection.toggle(line, active());
      render();
    });
    pin.dataset.focus = 'pin:' + keyOf(line);
    pin.setAttribute('aria-pressed', String(pinned));
    pin.append($('pin-icon').content.cloneNode(true));
    return pin;
  }

  function renderLane(model, line, row) {
    const lane = element('div', 'timeline-lane');
    lane.dataset.source = line.source;
    const label = element('div', 'lane-label');
    const editable = line.source === 'studio';
    const title = (editable ? 'Edit ' : 'Inspect ') + line.label + ' · ' + model.track.name;
    const name = button('curve-name', title, () => edit(model.track, editable ? 'effects' : 'details', line.key));
    name.dataset.track = model.track.id;
    name.dataset.laneKey = name.dataset.focus = keyOf(line);
    name.append(element('small', '', origins[line.source] + (line.estimated ? ' · estimated' : '')),
      element('span', '', line.label));
    const value = element('span', 'curve-value');
    label.append(name, value, pinButton(model, line));
    let chart = graphs.get(line);
    if (!chart) {
      chart = curveGraph({lane: line, project, tip, seek});
      graphs.set(line, chart);
    }
    const {graph, paint} = chart;
    lane.append(label, graph);
    row.readings.push({line, value, paint});
    return lane;
  }

  function renderRow(model, row, lines) {
    const pinned = model.lanes.filter(line => selection.pins.includes(line.id));
    const summary = [...new Set([...pinned.map(line => line.label), ...model.summary])];
    const diagnostic = row.node.querySelector('.track-source-kind');
    const count = model.lanes.length;
    diagnostic.textContent = trackSummary(model, pinned[0] ?? selection.focus(model));
    const badge = row.node.querySelector('.track-curve-count');
    badge.hidden = !count;
    badge.textContent = (pinned.length ? '⌖ ' : '∿ ') + count;
    badge.title = count + (count > 1 ? ' curves' : ' curve');
    badge.dataset.origin = new Set(model.lanes.map(line => line.source)).size > 1 ? 'both' : model.lanes[0]?.source;
    const title = summary.join(' · ');
    diagnostic.title = title;
    const name = row.node.querySelector('.track-name');
    name.title = model.track.name + ' · ' + title;
    name.setAttribute('aria-description', (count ? badge.title + ' · ' : '') + title);
    row.node.querySelector('.track-mix').textContent = model.mix.map(item => item.value).join(' · ');
    row.node.classList.toggle('has-pin', pinned.length > 0);
    row.readings = [];
    row.node.querySelector('.track-curves').replaceChildren(...lines.map(line => renderLane(model, line, row)));
  }

  function inspect(model) {
    if (panelModel?.track.id !== model?.track.id) panel.scrollTop = 0;
    panelReadings = [];
    panelModel = model;
    const content = $('detail-content');
    content.replaceChildren();
    if (!model) {
      content.append(element('p', 'detail-note', 'Select a track to view its settings.'));
      return;
    }
    const {track, trace, sound} = model;
    const source = track.source;
    const title = element('h3', '', track.name);
    const filename = source.path?.split('/').at(-1) ?? 'Antipode recipe';
    const meta = [filename];
    if (track.reverse) meta.push('Reversed');
    if (track.offset) meta.push('Starts at ' + formatCurveValue({unit: 's'}, track.offset));
    const file = element('p', 'detail-file', meta.join(' · '));
    file.title = source.path ?? filename;
    content.append(title, file);
    if (model.sources.length) {
      content.append(element('h4', '', 'Antipode sources'));
      for (const item of model.sources) {
        const link = button('detail-link', 'Explore ' + item.name, () => openSource(item), item.name);
        link.append(element('span', '', item.recipe.layers.length + (item.recipe.layers.length === 1 ? ' layer ↗' : ' layers ↗')));
        content.append(link);
      }
    }
    if (sound?.hasRecipe || source.recipe) {
      const label = source.recipe ? 'Open in Antipode DSP' : 'Linked recipe · unverified';
      content.append(button('detail-link', label, () => edit(track, 'recipe'), label + ' ↗'));
    }
    const printed = element('section', 'detail-section');
    const mix = element('section', 'detail-section studio-detail');
    printed.append(element('h4', '', 'Baked in · Read only'));
    mix.append(element('h4', '', 'Studio mix'));
    if (model.warning) printed.append(element('p', 'detail-note', model.warning));
    if (source.recipe && !model.fixed.length && !model.lanes.some(line => line.source === 'recipe')) {
      printed.append(element('p', 'detail-note', 'Open the Antipode source to see layer settings.'));
    }
    for (const line of model.lanes) {
      const isMix = line.source === 'studio';
      const box = element('div', 'detail-line');
      const action = button('show-line', 'Show ' + line.label, () => {
        selection.choose(model, line);
        if (small.matches) showPanel(false);
        render();
        revealTrack();
      });
      const value = element('span', 'curve-value');
      action.dataset.focus = 'show:' + keyOf(line);
      action.setAttribute('aria-pressed', String(selection.visible(model, model).includes(line)));
      action.append(element('span', '', (line.source === 'void' ? origins.void + ' · ' : '') + line.label), value);
      panelReadings.push({line, value});
      box.append(action, pinButton(model, line));
      (isMix ? mix : printed).append(box);
    }
    for (const [name, value] of model.fixed) printed.append(field(name, value));
    if (trace?.note) printed.append(element('p', 'detail-note', trace.note));
    if (model.lanes.some(line => line.estimated)) printed.append(element('p', 'detail-note', 'Timing is approximate after stretching.'));
    for (const item of model.mix) {
      const link = button('detail-link', 'Adjust ' + item.label, () => edit(track, item.effect ? 'effects' : 'mix', item.key), item.label);
      link.append(element('span', '', item.value + ' ↗'));
      mix.append(link);
    }
    const focused = selection.focus(model);
    const key = focused?.source === 'studio' ? focused.key : 'volume';
    mix.append(button('detail-edit', 'Edit Studio effects', () => edit(track, 'effects', key), 'Edit effects ↗'));
    content.append(printed, mix);
  }

  function revealTrack() {
    const node = rows.get(activeId)?.node;
    if (!node) return;
    const clip = node.getBoundingClientRect(), frame = view.getBoundingClientRect();
    const top = frame.top + $('ruler').offsetHeight;
    if (clip.top < top || clip.height > frame.bottom - top) view.scrollTop += clip.top - top;
    else if (clip.bottom > frame.bottom) view.scrollTop += clip.bottom - frame.bottom;
  }

  function render() {
    const focused = document.activeElement;
    const container = focused.closest('.track, #track-details');
    const focus = focused.dataset.focus;
    const current = active();
    selection.reconcile([...models.values()], current);
    mode.value = selection.mode;
    mode.querySelector('[value="pins"]').disabled = !selection.pins.length && !current?.lanes.length;
    tip.hidden = true;
    readings = [];
    for (const model of models.values()) {
      const row = rows.get(model.track.id);
      const lines = selection.visible(model, current);
      const key = lines.map(line => keyOf(line) + selection.pins.includes(line.id)).join('|');
      if (row.model !== model || row.key !== key) {
        renderRow(model, row, lines);
        row.model = model;
        row.key = key;
      }
      readings.push(...row.readings);
    }
    const key = [selection.mode, selection.focus(current)?.id, ...selection.pins].join('|');
    if (panelModel !== current || panelKey !== key) {
      inspect(current);
      panelKey = key;
    }
    readings.push(...panelReadings);
    paint(beat);
    if (container && focus && !focused.isConnected) {
      const next = [...container.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === focus);
      (next ?? container.querySelector('.track-name'))?.focus({preventScroll: true});
    }
  }

  function paint(at) {
    beat = at;
    if (project) $('map-cursor').style.left = beat / (4 * project.bars) * 100 + '%';
    for (const reading of readings) {
      const value = laneValueAt(reading.line, beat);
      const label = formatCurveValue(reading.line, value);
      if (label !== reading.value.textContent) reading.value.textContent = label;
      reading.paint?.(beat, value);
    }
  }
  return {reset, rebuild, refresh, refreshMix, select, paint, showPanel, revealTrack, updateWindow, locate};
}
