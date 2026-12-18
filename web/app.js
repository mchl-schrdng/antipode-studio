import { createLibrary } from './library.js';
import { createEffectsEditor } from './effects.js';
import { createRecipeEditor } from './recipes.js';
import { createSoundStudio } from './sound-studio.js';
import { StudioAudio, barSeconds, drawWave } from './audio.js';
import { trackCurves, curveHeight, formatCurveValue } from './timeline-curves.js';

const $ = id => document.getElementById(id);
const audio = new StudioAudio();
const number = (value, min, max) => Math.min(max, Math.max(min, Number(value)));
const toSeconds = (project, bars = project.bars) => barSeconds(project) * bars;
const TRACK_PALETTE = ['#eb4b36', '#8ebaa3', '#d4b383', '#8ca7cd', '#d97c66', '#89b7bb', '#c4b885', '#a9897b'];

function readPref(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function writePref(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

let selectedStart = null, dragClip = null, dragTrackId = null;
let renderLibrary, refreshTask, externalProject;
let auditionButton, auditionTimer, playRequest = 0;

let project, library, selected, playing = false, looping = false, opening = false, switching = false;
let position = 0, dirty = false, saveTask, timer, animation;
const sources = new Map();
const soloTracks = new Set();
let renderRecipeEditor, renderEffects, soundStudio;
let soloPlaying = false, auditionFrame;
let trackDensity = ['compact', 'normal', 'large'].includes(readPref('antipode.studio.density', 'normal'))
  ? readPref('antipode.studio.density', 'normal') : 'normal';
let showCurves = readPref('antipode.studio.curves', 'shown') !== 'hidden';

function status(message, error = false) {
  $('status').textContent = message;
  $('status').dataset.error = String(error);
  if ($('library-dialog').open) $('library-error').textContent = error ? message : '';
}

async function api(path, payload, method = 'POST') {
  const options = payload === undefined ? {} : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  };
  const response = await fetch('/api/' + path, options);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

function action(fn) {
  return (...args) => Promise.resolve().then(() => fn(...args)).catch(error => status(error.message, true));
}

function makeTrack(name, source, loopBars = 1, starts = [0], mix = {}) {
  return {
    id: crypto.randomUUID(), name, source, loopBars, starts,
    gainDb: -6, pan: 0, cutoff: 20000, offset: 0, reverse: false, muted: false, ...mix,
  };
}

function recipe(duration, layers, effects, seed = 43, peak_db = -8) {
  return { kind: 'recipe', recipe: { duration, seed, peak_db, layers, ...(effects && { effects }) } };
}

function demo() {
  const bar = 2.5;
  const nappe = recipe(10, [
    { preset: 'drone', note: 'D2', duration: 9.99, level_db: -13, fade_in: .6, fade_out: 1.05, lowpass_hz: 1150 },
    { preset: 'pad', note: 'A2', duration: 9.99, level_db: -20, pan: -.36, pan_end: .25, fade_in: 1.1, fade_out: 1.8 },
    { preset: 'choir', note: 'F3', start: 2.5, duration: 6.8, level_db: -23, pan: .35, fade_in: 1.5, fade_out: 1.7 },
  ], { lowpass_hz: 3900, reverb_mix: .15, reverb_seconds: 1.7 });
  const verre = recipe(5, [
    { preset: 'glass', note: 'D5', start: .32, duration: 2.2, level_db: -15, pan: -.35, pan_end: .14 },
    { preset: 'glass', note: 'A4', start: 1.92, duration: 2.2, level_db: -20, pan: .36 },
    { preset: 'pluck', note: 'C5', start: 3.44, duration: 1.35, level_db: -22, pan: .18 },
  ], { lowpass_hz: 4500, delay_seconds: .31, delay_mix: .14, reverb_mix: .24, reverb_seconds: 1.4 });
  const pulse = recipe(bar, [
    { preset: 'kick', frequency: 82, duration: .44, level_db: -13 },
    { preset: 'wood', note: 'D3', start: .935, duration: .22, level_db: -24, pan: -.25 },
    { preset: 'kick', frequency: 73, start: 1.25, duration: .38, level_db: -19 },
    { preset: 'wood', note: 'F3', start: 1.875, duration: .28, level_db: -22, pan: .21 },
  ], { lowpass_hz: 1700 });
  const grain = recipe(5, [
    { preset: 'wind', frequency: 760, duration: 4.98, level_db: -22, fade_in: .7, fade_out: .9, pan: -.28, pan_end: .31 },
    { preset: 'metal', frequency: 151, start: 1.5, duration: 2.6, level_db: -28, pan: .46 },
  ], { lowpass_hz: 3200, reverb_mix: .26, reverb_seconds: 1.3 }, 92);
  return {
    title: 'Marée basse', bpm: 96, bars: 8,
    tracks: [
      makeTrack('Nappe', nappe, 4, [0, 4], { gainDb: -7, cutoff: 3600 }),
      makeTrack('Verre', verre, 2, [2, 4, 6], { gainDb: -9, pan: .11, cutoff: 5200 }),
      makeTrack('Impulsion', pulse, 1, [2, 3, 4, 5, 6], { gainDb: -11, cutoff: 2400 }),
      makeTrack('Grain', grain, 2, [0, 6], { gainDb: -15, pan: -.19, cutoff: 4200 }),
    ],
  };
}

function maxTracks() {
  return library?.capabilities?.maxTracks ?? 24;
}

function activeTrack() {
  return project?.tracks.find(track => track.id === selected);
}

function effectiveTrack(track) {
  return soloTracks.size ? { ...track, muted: !soloTracks.has(track.id) } : track;
}

function effectiveProject(song = project) {
  return soloTracks.size ? { ...song, tracks: song.tracks.map(effectiveTrack) } : song;
}

function soloTrack(track) {
  return {...track, muted: false, starts: track.starts.length ? track.starts : [0]};
}

function monitorTrack(track) {
  try {
    audio.update(soloPlaying ? { ...track, muted: false } : effectiveTrack(track));
  } catch (error) {
    status(error.message, true);
  }
}

function syncSoloState() {
  if (!project) return;
  const valid = new Set(project.tracks.map(t => t.id));
  for (const id of [...soloTracks]) if (!valid.has(id)) soloTracks.delete(id);
  const anySolo = soloTracks.size > 0;
  $('solo-clear').hidden = !anySolo;
  $('solo-clear').textContent = soloTracks.size > 1 ? `Solo (${soloTracks.size}) ×` : 'Solo ×';
  for (const row of $('tracks').querySelectorAll('.track')) {
    const isSolo = soloTracks.has(row.dataset.id);
    row.classList.toggle('is-solo', isSolo);
    row.classList.toggle('is-solo-dimmed', anySolo && !isSolo);
    row.querySelector('.track-solo')?.setAttribute('aria-pressed', String(isSolo));
  }
  const active = activeTrack();
  $('solo')?.setAttribute('aria-pressed', String(Boolean(active && soloTracks.has(active.id))));
  if (playing) {
    for (const track of project.tracks) monitorTrack(track);
  }
}

function toggleSolo(trackId) {
  if (soloTracks.has(trackId)) soloTracks.delete(trackId);
  else soloTracks.add(trackId);
  syncSoloState();
}

function toggleMute(track) {
  if (!track) return;
  track.muted = !track.muted;
  const row = $('tracks').querySelector('.track[data-id="' + track.id + '"]');
  row?.classList.toggle('muted', track.muted);
  row?.querySelector('.track-mute')?.setAttribute('aria-pressed', String(track.muted));
  if (activeTrack() === track) $('mute').setAttribute('aria-pressed', String(track.muted));
  monitorTrack(track);
  changed();
}

function moveTrack(trackId, targetIndex) {
  const from = project.tracks.findIndex(track => track.id === trackId);
  if (from < 0) return;
  const to = Math.max(0, Math.min(project.tracks.length - 1, targetIndex));
  if (from === to) return;
  const [moved] = project.tracks.splice(from, 1);
  project.tracks.splice(to, 0, moved);
  renderTimeline();
  inspector();
  changed();
}

function duplicateTrack(trackId) {
  if (project.tracks.length >= maxTracks()) {
    status(`Ce projet contient déjà ${maxTracks()} pistes.`, true);
    return;
  }
  const index = project.tracks.findIndex(track => track.id === trackId);
  if (index < 0) return;
  stopAudition();
  const original = project.tracks[index];
  const copy = structuredClone(original);
  copy.id = crypto.randomUUID();
  copy.name = (original.name.slice(0, 92) + ' (copie)').slice(0, 100);
  project.tracks.splice(index + 1, 0, copy);
  selected = copy.id;
  selectedStart = copy.starts[0] ?? null;
  loadSources();
  renderTimeline();
  inspector();
  restart();
  changed();
  status('Piste dupliquée');
}

function applyTimelineView() {
  const timeline = $('timeline');
  timeline.dataset.density = trackDensity;
  timeline.dataset.curves = showCurves ? 'shown' : 'hidden';
  for (const btn of document.querySelectorAll('[data-density]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.density === trackDensity));
  }
  $('toggle-curves').setAttribute('aria-pressed', String(showCurves));
  writePref('antipode.studio.density', trackDensity);
  writePref('antipode.studio.curves', showCurves ? 'shown' : 'hidden');
  requestAnimationFrame(() => refreshWaveforms());
}

function selectOptions(select, items, value) {
  select.replaceChildren(...items.map(([value, label, group]) => {
    const option = new Option(label, value);
    if (group) option.dataset.group = group;
    return option;
  }));
  if (value && Array.from(select.options).some(option => option.value === value)) select.value = value;
}

let pendingRemote;

function arrangementWithoutEffects(song) {
  const tracks = song.tracks.map(({ fx, ...track }) => track);
  // Agents may serialize the same settings in a different property order.
  return JSON.stringify([song.title, song.bpm, song.bars, tracks], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

async function adoptTrackEffects(summary) {
  const current = project;
  if (dirty || saveTask || renderEffects.busy?.() || renderRecipeEditor.busy()) return false;
  if (pendingRemote?.id !== current.id || pendingRemote.revision !== summary.revision) {
    pendingRemote = await api('projects/' + current.id);
  }
  if (project !== current || switching || dirty || saveTask || current.revision >= pendingRemote.revision ||
      renderEffects.busy?.() || renderRecipeEditor.busy() ||
      arrangementWithoutEffects(current) !== arrangementWithoutEffects(pendingRemote)) return false;
  for (let index = 0; index < current.tracks.length; index++) {
    const track = current.tracks[index];
    const updated = pendingRemote.tracks[index].fx;
    if (JSON.stringify(track.fx) === JSON.stringify(updated)) continue;
    if (updated === undefined) delete track.fx;
    else track.fx = structuredClone(updated);
    updateTrackCurves(track, true);
    audio.update(soloPlaying && track.id === selected ? { ...track, muted: false } : track);
  }
  current.revision = pendingRemote.revision;
  pendingRemote = null;
  recordHistory();
  renderEffects();
  status('Réglages de pistes synchronisés');
  return true;
}

async function refreshLibrary(notify = false, projectsOnly = false) {
  if (refreshTask) {
    if (projectsOnly) return refreshTask;
    await refreshTask;
  }
  refreshTask = (async () => {
    const current = project;
    const data = await api(projectsOnly ? 'projects' : 'library');
    if (current !== project || switching) return;
    const previous = new Set(library.projects.map(item => item.id));
    const added = data.projects.find(item => !previous.has(item.id) && item.id !== project.id);
    const remote = data.projects.find(item => item.id === project.id);
    const projectsChanged = JSON.stringify(library.projects) !== JSON.stringify(data.projects);
    const soundsChanged = data.sounds && JSON.stringify(library.sounds) !== JSON.stringify(data.sounds);
    Object.assign(library, data);
    if (projectsChanged) fillProjects();
    if (soundsChanged || notify) {
      renderLibrary();
      if (soundsChanged) project.tracks.forEach(track => updateTrackCurves(track));
      if (!renderRecipeEditor.busy()) renderRecipeEditor();
      for (const [id, entry] of sources) if (entry.error) sources.delete(id);
      loadSources();
    }
    if (remote?.revision > project.revision && !saveTask) {
      const adopted = await adoptTrackEffects(remote);
      if (switching || current !== project) return;
      externalProject = adopted ? (added ?? null) : remote;
    }
    else if (added) externalProject = added;
    else if (externalProject?.id === project.id && remote?.revision <= project.revision) externalProject = null;
    const button = $('agent-update');
    button.hidden = !externalProject;
    if (externalProject) button.textContent = externalProject.id === project.id
      ? 'Charger la nouvelle version' : 'Ouvrir « ' + externalProject.title + ' »';
    if (notify) status('Bibliothèque actualisée');
  })().finally(() => { refreshTask = null; });
  return refreshTask;
}

function fillProjects() {
  selectOptions($('project-picker'), library.projects.map(({ id, title }) => [id, title]), project.id);
}

function rememberProject(result) {
  const url = new URL(location.href);
  if (url.searchParams.get('projet') !== result.id) {
    url.searchParams.set('projet', result.id);
    history.replaceState(null, '', url);
  }
  const existing = library.projects.find(entry => entry.id === result.id);
  if (existing) existing.revision = result.revision;
  if (existing?.title === result.title && $('project-picker').value === result.id) return;
  if (existing) existing.title = result.title;
  else library.projects.unshift({ id: result.id, title: result.title, revision: result.revision });
  fillProjects();
}

const undoStack = [], redoStack = [];
let currentDraft, sliderGesture;

function projectDraft() {
  const { title, bpm, bars, tracks } = project;
  return JSON.stringify({ title, bpm, bars, tracks });
}

function historyButtons() {
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
}

function resetHistory() {
  undoStack.length = redoStack.length = 0;
  currentDraft = projectDraft();
  sliderGesture = null;
  historyButtons();
}

function recordHistory(gesture) {
  const next = projectDraft();
  if (next !== currentDraft) {
    if (!gesture || gesture !== sliderGesture) {
      undoStack.push(currentDraft);
      if (undoStack.length > 40) undoStack.shift();
    }
    currentDraft = next;
    redoStack.length = 0;
    sliderGesture = gesture;
    historyButtons();
  }
}

function changed(gesture) {
  recordHistory(gesture);
  scheduleSave();
}

function restoreHistory(from, to) {
  if (!from.length || renderRecipeEditor?.busy() || document.querySelector('dialog[open]')) return;
  stopAudition();
  to.push(currentDraft);
  currentDraft = from.pop();
  sliderGesture = null;
  Object.assign(project, JSON.parse(currentDraft));
  selected = activeTrack()?.id ?? project.tracks[0]?.id;
  if (!activeTrack()?.starts.includes(selectedStart)) selectedStart = activeTrack()?.starts[0] ?? null;
  $('title').value = project.title;
  $('bpm').value = project.bpm;
  $('bars').value = project.bars;
  historyButtons();
  loadSources();
  renderTimeline();
  inspector();
  restart();
  scheduleSave();
}

function scheduleSave() {
  dirty = true;
  clearTimeout(timer);
  status('Modifications en cours…');
  timer = setTimeout(action(save), 400);
}

async function save() {
  await renderRecipeEditor?.settled();
  clearTimeout(timer);
  if (saveTask) return saveTask;
  if (!dirty || !project) return;
  saveTask = (async () => {
    while (dirty) {
      dirty = false;
      const snapshot = structuredClone(project);
      try {
        const saved = await api('projects/' + snapshot.id, snapshot, 'PUT');
        project.revision = saved.revision;
        rememberProject(saved);
        if (!dirty) status('Enregistré sur ce Mac');
      } catch (error) {
        if (error.status !== 409) {
          dirty = true;
          throw error;
        }
        try {
          const title = (project.title.slice(0, 92) + ' (copie)');
          const copy = await api('projects', { title, bpm: project.bpm, bars: project.bars, tracks: project.tracks });
          Object.assign(project, { id: copy.id, title, revision: copy.revision });
          resetHistory();
          $('title').value = title;
          rememberProject(copy);
          if (!dirty) status('Projet modifié ailleurs · tes changements sont dans une copie');
        } catch (copyError) {
          dirty = true;
          throw copyError;
        }
      }
    }
  })().finally(() => { saveTask = null; });
  return saveTask;
}

function buffers() {
  return new Map([...sources].filter(([, entry]) => entry.buffer).map(([id, entry]) => [id, entry.buffer]));
}

function loadSources() {
  const tracks = project.tracks;
  for (const id of sources.keys()) {
    if (!tracks.some(track => track.id === id)) sources.delete(id);
  }
  for (const track of tracks) {
    const key = JSON.stringify(track.source);
    if (sources.get(track.id)?.key === key) continue;
    const entry = { key };
    sources.set(track.id, entry);
    entry.promise = audio.buffer(track.source).then(buffer => {
      if (sources.get(track.id) !== entry) return;
      entry.buffer = buffer;
      refreshWaveforms(track.id);
      if (selected === track.id) updateOffsetLimit(activeTrack());
      if (playing || soloPlaying && selected === track.id) restart();
    }).catch(error => {
      if (sources.get(track.id) === entry) {
        entry.error = new Error(track.name + ' · ' + error.message);
        status(entry.error.message, true);
      }
    });
  }
}

async function ready() {
  loadSources();
  await Promise.all([...sources.values()].map(entry => entry.promise));
  for (const track of project.tracks) {
    const error = sources.get(track.id)?.error;
    if (error && track.starts.length && !track.muted) throw error;
  }
}

let fitArrangement = true;

function scaleTimeline() {
  if (!project) return;
  const timeline = $('timeline'), zoom = $('timeline-zoom');
  const available = timeline.parentElement.clientWidth - timeline.querySelector('.ruler-label').offsetWidth;
  const long = project.bars * 32 > available, overview = long && fitArrangement;
  timeline.classList.toggle('overview', overview);
  zoom.hidden = !long;
  zoom.previousElementSibling.hidden = long;
  zoom.setAttribute('aria-pressed', String(overview));
  zoom.title = overview ? 'Afficher les mesures en détail' : 'Voir le morceau en entier';
  const stride = overview ? 2 ** Math.max(0, Math.ceil(Math.log2(34 * project.bars / Math.max(1, available)))) : 1;
  timeline.style.setProperty('--grid-stride', stride);
  [...$('ruler').children].forEach((tick, i) => tick.classList.toggle('major', i % stride === 0));
}

const svgNS = 'http://www.w3.org/2000/svg';
const graphLanes = new WeakMap();
const curveY = (lane, value) => 27 - 22 * curveHeight(lane, value);

function laneGraph(track, lane, overlay) {
  const graph = document.createElementNS(svgNS, 'svg');
  graph.classList.add(overlay ? 'level-envelope' : 'lane-graph');
  graph.setAttribute('viewBox', '0 0 1000 32');
  graph.setAttribute('preserveAspectRatio', 'none');
  graph.setAttribute('role', 'img');
  graph.setAttribute('aria-label', track.name + ' · ' + lane.label + (lane.source === 'void' ? ' · VOID' : ' · Studio'));
  graphLanes.set(graph, lane);
  const paths = [], dots = [];
  for (const segment of lane.segments) {
    const coords = segment.map(point => (point.beat / (project.bars * 4) * 1000).toFixed(3) +
      ' ' + curveY(lane, point.value).toFixed(3));
    paths.push('M' + coords.join(' L'));
    for (const coordinate of coords) dots.push('M' + coordinate + 'l0 .001');
  }
  for (const [cls, data] of [['curve-line', paths], ['curve-points', dots]]) {
    const path = document.createElementNS(svgNS, 'path');
    path.classList.add(cls);
    path.setAttribute('d', data.join(' '));
    graph.append(path);
  }
  return graph;
}

function readCurvePoint(event) {
  const tip = $('curve-readout');
  const area = event.target.closest('.lane-graph, .track-grid');
  const graph = area?.matches('.lane-graph') ? area : area?.querySelector('.level-envelope');
  const lane = graphLanes.get(graph);
  if (!lane || event.pointerType === 'touch' || event.buttons) { tip.hidden = true; return; }
  const bounds = graph.getBoundingClientRect(), beats = project.bars * 4;
  const beat = (event.clientX - bounds.left) / bounds.width * beats;
  const reach = 9 * beats / bounds.width;
  let nearest, distance = 9;
  for (const segment of lane.segments) {
    if (beat + reach < segment[0].beat || beat - reach > segment.at(-1).beat) continue;
    for (const point of segment) {
      if (Math.abs(point.beat - beat) > reach) continue;
      const x = bounds.left + point.beat / beats * bounds.width;
      const y = bounds.top + curveY(lane, point.value) / 32 * bounds.height;
      const d = Math.hypot(x - event.clientX, y - event.clientY);
      if (d < distance) { distance = d; nearest = point; }
    }
  }
  if (!nearest) { tip.hidden = true; return; }
  const tenths = Math.round(600 * nearest.beat / project.bpm);
  const time = Math.floor(tenths / 600) + ':' + String(Math.floor(tenths / 10) % 60).padStart(2, '0') + ',' + tenths % 10;
  tip.textContent = lane.label + ' · ' + time + ' · ' + formatCurveValue(lane, nearest.value);
  tip.hidden = false;
  tip.style.left = Math.max(4, Math.min(event.clientX + 10, innerWidth - tip.offsetWidth - 4)) + 'px';
  tip.style.top = (event.clientY > tip.offsetHeight + 12 ? event.clientY - tip.offsetHeight - 8 : event.clientY + 12) + 'px';
}

function hasVolumeAutomation(track) {
  return Boolean(track?.fx?.automation?.volume?.length) || (track?.fx?.volume !== undefined && track.fx.volume < 0.999);
}

function openVolumeCurve(track) {
  selectTrack(track.id, selected === track.id ? selectedStart : null);
  $('effects-tab').click();
  renderEffects.selectLane('volume');
  $('fx-volume')?.focus();
}

function updateTrackCurves(track, studioOnly = false) {
  const row = $('tracks').querySelector('.track[data-id="' + track.id + '"]');
  if (!row) return;
  const volBtn = row.querySelector('.track-vol');
  if (volBtn) volBtn.setAttribute('aria-pressed', String(hasVolumeAutomation(track)));
  if (track.id === selected) $('mix-volume-curve')?.setAttribute('aria-pressed', String(hasVolumeAutomation(track)));
  const group = row.querySelector('.track-curves'), grid = row.querySelector('.track-grid');
  const focused = group.contains(document.activeElement) ? document.activeElement.dataset.laneKey : null;
  if (studioOnly) group.querySelectorAll('[data-source="studio"]').forEach(lane => lane.remove());
  else {
    group.replaceChildren();
    grid.querySelector('.level-envelope')?.remove();
    row.querySelector('.track-source-kind').textContent = track.source.kind === 'recipe' ? 'Recette' : 'WAV';
  }
  const original = !studioOnly && track.source.kind === 'wav'
    ? library.sounds.find(sound => sound.path === track.source.path)?.voidCurves : null;
  for (const lane of trackCurves(project, track, original)) {
    if (lane.source === 'void' && lane.key === 'level') {
      grid.append(laneGraph(track, lane, true));
      row.querySelector('.track-source-kind').textContent = 'WAV · Niveau VOID';
      continue;
    }
    const editable = lane.source === 'studio';
    const subrow = document.createElement('div');
    subrow.className = 'timeline-lane';
    subrow.dataset.source = lane.source;
    subrow.dataset.lane = lane.key;
    const label = document.createElement(editable ? 'button' : 'div');
    label.className = 'lane-label';
    const title = document.createElement('span'), range = document.createElement('small');
    title.textContent = lane.label;
    range.textContent = formatCurveValue(lane, lane.min) + (lane.min === lane.max ? '' : ' – ' + formatCurveValue(lane, lane.max));
    label.append(title, range);
    const graph = laneGraph(track, lane, false);
    if (editable) {
      label.type = 'button';
      label.dataset.track = track.id;
      label.dataset.laneKey = lane.key;
      label.setAttribute('aria-label', 'Modifier ' + lane.label + ' sur ' + track.name);
      label.title = 'Modifier cette automation dans Effets';
      graph.onclick = label.onclick = () => {
        selectTrack(track.id, selected === track.id ? selectedStart : null);
        $('effects-tab').click();
        renderEffects.selectLane(lane.key);
        $('fx-' + lane.key).focus();
      };
    } else {
      label.title = lane.label + ' · courbe VOID intégrée au WAV · ' + range.textContent;
    }
    subrow.append(label, graph);
    group.append(subrow);
  }
  if (focused) {
    (group.querySelector('[data-lane-key="' + focused + '"]') ?? row.querySelector('.track-name')).focus({preventScroll: true});
  }
}

function renderTimeline() {
  const focused = document.activeElement;
  const focusId = focused?.dataset.track;
  const focusBar = focused?.dataset.bar;
  const focusTimeline = $('tracks').contains(focused);
  $('timeline').style.setProperty('--bars', project.bars);
  const fullBars = Math.floor(project.bars), lastBar = project.bars - fullBars;
  $('timeline').style.setProperty('--bar-columns', 'repeat(' + fullBars + ', minmax(0, 1fr))' +
    (lastBar ? ' minmax(0, ' + lastBar + 'fr)' : ''));
  $('ruler').replaceChildren();
  const currentBar = Math.min(Math.ceil(project.bars) - 1, Math.floor(position / barSeconds(project)));
  for (let bar = 0; bar < project.bars; bar++) {
    const tick = document.createElement('button');
    tick.className = 'ruler-cell';
    tick.type = 'button';
    tick.tabIndex = bar === currentBar ? 0 : -1;
    const text = document.createElement('span');
    text.textContent = String(bar + 1).padStart(2, '0');
    tick.append(text);
    tick.setAttribute('aria-label', 'Aller à la mesure ' + (bar + 1));
    tick.addEventListener('click', () => seek(toSeconds(project, bar)));
    $('ruler').append(tick);
  }
  $('tracks').replaceChildren();
  const anySolo = soloTracks.size > 0;
  project.tracks.forEach((track, index) => {
    const isSolo = soloTracks.has(track.id);
    const row = document.createElement('div');
    row.className = 'track' + (track.muted ? ' muted' : '') + (selected === track.id ? ' is-selected' : '') +
      (isSolo ? ' is-solo' : '') + (anySolo && !isSolo ? ' is-solo-dimmed' : '');
    row.dataset.id = track.id;
    row.style.setProperty('--track-color', TRACK_PALETTE[index % TRACK_PALETTE.length]);

    const label = document.createElement('div');
    label.className = 'track-label';
    label.draggable = true;

    const grip = document.createElement('span');
    grip.className = 'track-grip';
    grip.setAttribute('aria-hidden', 'true');
    grip.title = 'Glisser pour réordonner · Alt+↑/↓';
    grip.textContent = '⋮⋮';

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'track-name';
    name.dataset.track = track.id;
    name.setAttribute('aria-pressed', String(selected === track.id));
    const indexLabel = document.createElement('span');
    indexLabel.className = 'track-number';
    indexLabel.textContent = String(index + 1).padStart(2, '0');
    const nameText = document.createElement('span');
    nameText.className = 'track-text';
    nameText.textContent = track.name;
    const sourceKind = document.createElement('span');
    sourceKind.className = 'track-source-kind';
    sourceKind.textContent = track.source.kind === 'recipe' ? 'Recette' : 'WAV';
    name.append(indexLabel, nameText, sourceKind);
    name.addEventListener('click', () => selectTrack(track.id));

    const quick = document.createElement('div');
    quick.className = 'track-quick';
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'track-quick-btn track-mute';
    muteBtn.textContent = 'M';
    muteBtn.title = 'Couper le son de la piste';
    muteBtn.setAttribute('aria-label', 'Muet · ' + track.name);
    muteBtn.setAttribute('aria-pressed', String(track.muted));
    muteBtn.addEventListener('click', event => { event.stopPropagation(); toggleMute(track); });

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button';
    soloBtn.className = 'track-quick-btn track-solo';
    soloBtn.textContent = 'S';
    soloBtn.title = 'Écouter cette piste seule';
    soloBtn.setAttribute('aria-label', 'Solo · ' + track.name);
    soloBtn.setAttribute('aria-pressed', String(isSolo));
    soloBtn.addEventListener('click', event => { event.stopPropagation(); toggleSolo(track.id); });

    const volBtn = document.createElement('button');
    volBtn.type = 'button';
    volBtn.className = 'track-quick-btn track-vol';
    volBtn.textContent = 'V';
    volBtn.title = 'Courbe Volume sur la timeline';
    volBtn.setAttribute('aria-label', 'Courbe Volume · ' + track.name);
    volBtn.setAttribute('aria-pressed', String(hasVolumeAutomation(track)));
    volBtn.addEventListener('click', event => { event.stopPropagation(); openVolumeCurve(track); });
    quick.append(volBtn, muteBtn, soloBtn);

    label.addEventListener('dragstart', event => {
      if (event.target.closest('.track-quick')) { event.preventDefault(); return; }
      dragTrackId = track.id;
      row.classList.add('is-dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-antipode-track', track.id);
    });
    label.addEventListener('dragend', () => {
      dragTrackId = null;
      for (const el of $('tracks').querySelectorAll('.track')) {
        el.classList.remove('is-dragging', 'drop-before', 'drop-after');
      }
    });

    row.addEventListener('dragover', event => {
      if (!dragTrackId || dragTrackId === track.id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = row.getBoundingClientRect();
      const before = event.clientY < rect.top + rect.height / 2;
      row.classList.toggle('drop-before', before);
      row.classList.toggle('drop-after', !before);
    });
    row.addEventListener('dragleave', event => {
      if (!row.contains(event.relatedTarget)) row.classList.remove('drop-before', 'drop-after');
    });
    row.addEventListener('drop', event => {
      if (!dragTrackId || dragTrackId === track.id) return;
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      const before = event.clientY < rect.top + rect.height / 2;
      const fromIndex = project.tracks.findIndex(item => item.id === dragTrackId);
      let targetIndex = before ? index : index + 1;
      if (fromIndex < targetIndex) targetIndex--;
      const movedId = dragTrackId;
      dragTrackId = null;
      row.classList.remove('drop-before', 'drop-after');
      moveTrack(movedId, targetIndex);
    });

    label.append(grip, name, quick);

    const grid = document.createElement('div');
    grid.className = 'track-grid';
    const focusStart = track.id === selected && track.starts.includes(selectedStart) ? selectedStart : track.starts[0] ?? 0;
    for (let start = 0; start < project.bars; start += track.loopBars) {
      const active = track.starts.includes(start);
      const clip = document.createElement('button');
      const length = Math.min(track.loopBars, project.bars - start);
      clip.type = 'button';
      clip.className = active ? 'clip' : 'clip empty';
      clip.tabIndex = start === focusStart ? 0 : -1;
      clip.dataset.track = track.id;
      clip.dataset.bar = start;
      clip.style.gridColumn = (start + 1) + ' / span ' + Math.ceil(length);
      clip.setAttribute('aria-pressed', String(active && track.id === selected && start === selectedStart));
      clip.setAttribute('aria-label', (active ? 'Sélectionner' : 'Placer') + ' la boucle « ' + track.name + ' » à la mesure ' + (start + 1));
      clip.title = active ? 'Sélectionner ou déplacer la boucle · Option pour copier' : 'Placer la boucle';
      clip.draggable = active;
      clip.classList.toggle('is-focused', active && track.id === selected && start === selectedStart);
      clip.addEventListener('dragstart', event => {
        dragClip = { track, start };
        event.dataTransfer.setData('text/plain', track.name);
        event.dataTransfer.effectAllowed = 'copyMove';
      });
      clip.addEventListener('dragend', () => { dragClip = null; });
      clip.addEventListener('dragover', event => {
        if (!active && dragClip?.track === track) {
          event.preventDefault();
          event.dataTransfer.dropEffect = event.altKey ? 'copy' : 'move';
        }
      });
      clip.addEventListener('drop', event => {
        if (active || dragClip?.track !== track) return;
        event.preventDefault();
        const positions = track.starts.filter(value => event.altKey || value !== dragClip.start);
        dragClip = null;
        placeClips(track, [...positions, start], start);
      });
      if (active) {
        const canvas = document.createElement('canvas');
        canvas.dataset.bars = length;
        canvas.setAttribute('aria-hidden', 'true');
        clip.append(canvas);
      }
      clip.addEventListener('click', () => {
        if (active) selectTrack(track.id, start);
        else placeClips(track, [...track.starts, start], start);
      });
      grid.append(clip);
    }
    const curves = document.createElement('div');
    curves.className = 'track-curves';
    row.append(label, grid, curves);
    $('tracks').append(row);
    updateTrackCurves(track);
  });
  if (!project.tracks.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-arrangement';
    empty.textContent = 'Choisis une source pour poser ta première boucle.';
    $('tracks').append(empty);
  }
  if (focusTimeline && focusId) {
    const targets = [...$('tracks').querySelectorAll('button[data-track]')];
    targets.find(button => button.dataset.track === focusId && button.dataset.bar === focusBar &&
      button.dataset.laneKey === focused.dataset.laneKey)?.focus({ preventScroll: true });
  }
  scaleTimeline();
  updateClipTools();
  syncSoloState();
  if ($('track-count')) {
    $('track-count').textContent = project.tracks.length + ' / ' + maxTracks() + (project.tracks.length > 1 ? ' pistes' : ' piste');
  }
  requestAnimationFrame(() => refreshWaveforms());
  paintTime();
}

function placeClips(track, starts, nextStart) {
  stopAudition();
  track.starts = starts.sort((a, b) => a - b);
  selected = track.id;
  selectedStart = nextStart;
  renderTimeline();
  inspector();
  restart();
  changed();
}

function updateClipTools() {
  const track = activeTrack();
  if (!track?.starts.includes(selectedStart)) selectedStart = null;
  const chosen = selectedStart !== null;
  $('clip-selection').textContent = chosen ? track.name + ' · mesure ' + (selectedStart + 1) : 'Sélectionne une boucle';
  $('remove-clip').disabled = !chosen;
  $('repeat-clip').disabled = !chosen || selectedStart + track.loopBars >= project.bars || track.starts.includes(selectedStart + track.loopBars);
}

function selectTrack(id, start = null) {
  if (selected !== id) stopAudition();
  selected = id;
  selectedStart = start;
  updateClipTools();
  for (const row of $('tracks').querySelectorAll('.track')) {
    const active = row.dataset.id === id;
    row.classList.toggle('is-selected', active);
    for (const clip of row.querySelectorAll('.clip:not(.empty)')) {
      const chosen = active && selectedStart === Number(clip.dataset.bar);
      clip.classList.toggle('is-focused', chosen);
      clip.setAttribute('aria-pressed', String(chosen));
    }
    row.querySelector('.track-name').setAttribute('aria-pressed', String(active));
  }
  inspector();
}

function refreshWaveforms(id) {
  if (!project) return;
  for (const row of $('tracks').querySelectorAll('.track')) {
    if (id && row.dataset.id !== id) continue;
    const track = project.tracks.find(track => track.id === row.dataset.id);
    const buffer = sources.get(track.id)?.buffer;
    for (const canvas of row.querySelectorAll('canvas')) {
      drawWave(canvas, buffer, {
        offset: track.offset, reverse: track.reverse, duration: toSeconds(project, Number(canvas.dataset.bars)),
      });
    }
  }
  const track = activeTrack();
  if (!id || id === track?.id) {
    drawWave($('waveform'), sources.get(track?.id)?.buffer, track && {
      offset: track.offset, reverse: track.reverse, duration: toSeconds(project, track.loopBars),
    });
  }
}

const mixFields = {
  gain: ['gainDb', value => value + ' dB'],
  pan: ['pan', value => value === 0 ? 'C' : Math.round(Math.abs(value) * 100) + (value < 0 ? ' G' : ' D')],
  cutoff: ['cutoff', value => value >= 1000 ? (value / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' kHz' : value + ' Hz'],
  offset: ['offset', value => value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' s'],
};

function inspector() {
  const track = activeTrack();
  const panel = $('inspector');
  panel.classList.toggle('is-empty', !track);
  $('selection').textContent = track?.name ?? 'Aucune piste';
  panel.querySelectorAll('input, select, button').forEach(control => { control.disabled = !track; });
  renderRecipeEditor();
  renderEffects();
  if (!track) {
    $('track-name').value = '';
    $('note').value = '';
    for (const name of Object.keys(mixFields)) $('' + name + '-value').textContent = '—';
    refreshWaveforms();
    return;
  }
  $('track-name').value = track.name;
  const lengths = [...new Set([1, 2, 4, 8, 16, 32, 64, 128, track.loopBars])].sort((a, b) => a - b);
  selectOptions($('loop-bars'), lengths.map(n => [n, n + (n === 1 ? ' mesure' : ' mesures')]), String(track.loopBars));
  updateOffsetLimit(track);
  for (const [name, [field, format]] of Object.entries(mixFields)) {
    $(name).value = track[field];
    $(name + '-value').textContent = format(track[field]);
  }
  $('reverse').setAttribute('aria-pressed', String(track.reverse));
  $('mute').setAttribute('aria-pressed', String(track.muted));
  $('solo')?.setAttribute('aria-pressed', String(soloTracks.has(track.id)));
  $('mix-volume-curve')?.setAttribute('aria-pressed', String(hasVolumeAutomation(track)));
  const trackIdx = project.tracks.indexOf(track);
  if ($('track-move-up')) $('track-move-up').disabled = trackIdx <= 0;
  if ($('track-move-down')) $('track-move-down').disabled = trackIdx < 0 || trackIdx >= project.tracks.length - 1;
  if ($('duplicate-track')) $('duplicate-track').disabled = project.tracks.length >= maxTracks();
  refreshWaveforms();
  soundStudio?.syncTrack(track);
}

function updateOffsetLimit(track) {
  const duration = sources.get(track.id)?.buffer?.duration ?? track.source.recipe?.duration ?? 300;
  $('offset').max = Math.max(track.offset, Math.min(300, Math.floor((duration - .02) * 100) / 100));
}

function activate(data) {
  pause(true);
  soundStudio?.stopPreview();
  soloTracks.clear();
  project = data;
  resetHistory();
  dirty = false;
  selected = data.tracks[0]?.id;
  $('title').value = data.title;
  $('bpm').value = data.bpm;
  $('bars').value = data.bars;
  rememberProject(data);
  fillProjects();
  externalProject = null;
  pendingRemote = null;
  $('agent-update').hidden = true;
  selectedStart = null;
  loadSources();
  renderTimeline();
  inspector();
  status('Enregistré sur ce Mac');
}

async function openProject(id) {
  if (switching) return;
  switching = true;
  const studio = document.querySelector('main'), actions = $('project-picker').parentElement;
  studio.inert = actions.inert = true;
  try {
    await save();
    const next = id ? await api('projects/' + id) :
      await api('projects', { title: 'Sans titre', bpm: 96, bars: 8, tracks: [] });
    activate(next);
  } finally {
    switching = studio.inert = actions.inert = false;
    $('project-picker').value = project.id;
    $('project-picker').focus({preventScroll: true});
  }
  if (!id) {
    $('title').focus();
    $('title').select();
  }
}

function paintTime() {
  if (!project) return;
  const beat = position * project.bpm / 60;
  renderEffects?.playhead(beat);
  const bar = Math.floor(beat / 4);
  const fraction = Math.floor((beat - Math.floor(beat)) * 960);
  $('time').textContent = [String(bar + 1).padStart(2, '0'), String(1 + Math.floor(beat % 4)).padStart(2, '0'), String(fraction).padStart(3, '0')].join('.');
  const progress = Math.min(1, position / toSeconds(project));
  $('playhead').style.left = 'calc(var(--track-label-width) + (100% - var(--track-label-width)) * ' + progress + ')';
}

function paintMeter(reset = false) {
  const box = $('master-meter');
  if (!box) return;
  const reading = reset ? null : audio.meter();
  if (!reading || reading.state === 'idle') {
    box.dataset.state = 'idle';
    $('meter-low').style.height = '12%';
    $('meter-mid').style.height = '12%';
    $('meter-high').style.height = '12%';
    $('meter-peak').style.width = '0%';
    $('meter-db').textContent = '—';
    return;
  }
  box.dataset.state = reading.state;
  const pct = value => Math.round(12 + Math.min(1, Math.max(0, value)) * 88) + '%';
  $('meter-low').style.height = pct(reading.lowPct);
  $('meter-mid').style.height = pct(reading.midPct);
  $('meter-high').style.height = pct(reading.highPct);
  const peakWidth = Math.round(Math.min(1, Math.max(0, (reading.peakDb + 48) / 48)) * 100);
  $('meter-peak').style.width = peakWidth + '%';
  $('meter-db').textContent = `${reading.peakDb.toFixed(0)} dB`;
}

function transportState() {
  $('play').setAttribute('aria-pressed', String(playing));
  $('play').setAttribute('aria-label', playing ? 'Mettre en pause' : 'Lire');
  $('play').title = playing ? 'Pause · espace' : 'Lire · espace';
}

function animate() {
  if (!playing) return;
  position = audio.position();
  paintTime();
  paintMeter();
  if (!looping && position >= toSeconds(project)) pause();
  else animation = requestAnimationFrame(animate);
}

function pause(reset = false) {
  playRequest++;
  stopAudition();
  if (playing) position = audio.position();
  audio.stop();
  playing = false;
  cancelAnimationFrame(animation);
  if (reset) position = 0;
  transportState();
  paintTime();
  paintMeter(true);
}

function restart() {
  if (!project) return;
  if (playing || soloPlaying) position = audio.position();
  seek(position >= toSeconds(project) ? 0 : position);
}

function seek(value) {
  position = value;
  if (playing) audio.play(effectiveProject(project), buffers(), position, looping);
  else if (soloPlaying) {
    audio.play({ ...project, tracks: [soloTrack(activeTrack())] }, buffers(), position, false);
  }
  paintTime();
}

async function togglePlay() {
  if (!project || opening || !project.tracks.length) return;
  if (playing) return pause();
  stopAudition();
  soundStudio?.stopPreview();
  opening = true;
  const request = ++playRequest;
  const current = project;
  try {
    await audio.wake();
    await ready();
    if (project !== current || request !== playRequest) return;
    if (position >= toSeconds(project)) position = 0;
    audio.play(effectiveProject(project), buffers(), position, looping);
    playing = true;
    transportState();
    animation = requestAnimationFrame(animate);
  } finally {
    opening = false;
  }
}

function addTrack(name, source, loopBars = 1) {
  if (project.tracks.length >= maxTracks()) throw new Error(`Ce projet contient déjà ${maxTracks()} pistes.`);
  stopAudition();
  const clampedLoop = Math.max(1, Math.min(Math.floor(project.bars), loopBars));
  const track = makeTrack(name.slice(0, 100), source, clampedLoop);
  project.tracks.push(track);
  selected = track.id;
  selectedStart = 0;
  loadSources();
  renderTimeline();
  inspector();
  restart();
  changed();
}

async function changeRecipe(track, source) {
  const previous = track.source;
  status('Rendu de la recette…');
  await audio.buffer(source);
  if (!project.tracks.includes(track) || track.source !== previous) return false;
  stopAudition();
  track.source = source;
  soundStudio?.invalidateAnalysis(source);
  loadSources();
  updateTrackCurves(track);
  if (activeTrack() === track) soundStudio?.syncTrack(track);
  changed();
  return true;
}

async function replaceTrackSource(track, source) {
  stopAudition();
  track.source = source;
  soundStudio?.invalidateAnalysis(source);
  loadSources();
  renderTimeline();
  inspector();
  restart();
  changed();
}

function stopAudition() {
  if (!auditionButton) return;
  clearTimeout(auditionTimer);
  cancelAnimationFrame(auditionFrame);
  const wasSolo = soloPlaying;
  if (wasSolo) position = audio.position();
  soloPlaying = false;
  audio.stop();
  auditionButton.setAttribute('aria-pressed', 'false');
  auditionButton = null;
  playRequest++;
  paintMeter(true);
  if (wasSolo) paintTime();
}

async function audition(track, button, seconds) {
  if (auditionButton === button) return stopAudition();
  soundStudio?.stopPreview();
  pause();
  const request = ++playRequest;
  auditionButton = button;
  button.setAttribute('aria-pressed', 'true');
  try {
    await audio.wake();
    const buffer = await audio.buffer(track.source);
    if (request !== playRequest) return;
    const inEffects = button === $('audition-track') && $('effects-tab').getAttribute('aria-selected') === 'true';
    const sampleBuffers = new Map([[track.id, buffer]]);
    if (inEffects) {
      const solo = soloTrack(track);
      const firstSound = toSeconds(project, Math.min(...solo.starts));
      const start = !track.starts.length || position >= toSeconds(project) ? firstSound : Math.max(firstSound, position);
      audio.play({ ...project, tracks: [solo] }, sampleBuffers, start, false);
      soloPlaying = true;
      const follow = () => {
        if (!soloPlaying) return;
        position = audio.position();
        paintTime();
        paintMeter();
        if (position >= toSeconds(project)) stopAudition();
        else auditionFrame = requestAnimationFrame(follow);
      };
      follow();
      return;
    }
    const preview = { ...track, starts: [0], muted: false };
    const sample = { bpm: project.bpm, bars: track.loopBars, tracks: [preview] };
    const offsetBeats = button === $('audition-track') ? (selectedStart ?? 0) * 4 : 0;
    audio.play(sample, sampleBuffers, 0, false, offsetBeats);
    const duration = Math.min(seconds, toSeconds(sample), Math.max(0, buffer.duration - track.offset));
    auditionTimer = setTimeout(stopAudition, duration * 1000 + 40);
  } catch (error) {
    if (request === playRequest) stopAudition();
    throw error;
  }
}

function setup() {
  $('undo').onclick = () => restoreHistory(undoStack, redoStack);
  $('redo').onclick = () => restoreHistory(redoStack, undoStack);
  document.addEventListener('keydown', event => {
    if (switching) return;
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z') return;
    if (event.target.closest('input, select, textarea, [contenteditable], dialog') || renderRecipeEditor?.busy()) return;
    const from = event.shiftKey ? redoStack : undoStack;
    if (!from.length) return;
    event.preventDefault();
    restoreHistory(from, event.shiftKey ? undoStack : redoStack);
  });
  renderEffects = createEffectsEditor({
    activeTrack, projectBars: () => project.bars,
    transport: () => ({
      playing, auditioning: soloPlaying,
      beat: (playing || soloPlaying ? audio.position() : position) * project.bpm / 60,
    }),
    onPreview: monitorTrack,
    onEdit(track, gesture) { changed(gesture); monitorTrack(track); updateTrackCurves(track, true); },
  });
  renderRecipeEditor = createRecipeEditor({
    activeTrack, presets: () => library.presets,
    presetDetails: () => library.presetDetails ?? {},
    capabilities: () => library.capabilities ?? {},
    getBarSeconds: () => barSeconds(project),
    apply: changeRecipe, status,
    hasSidecar: path => library.sounds.some(sound => sound.path === path && sound.hasRecipe),
    loadSidecar: path => api('sound-recipe?' + new URLSearchParams({ path })),
    onAudition: track => {
      if (track) void audition(track, $('audition-track'), Infinity).catch(error => status(error.message, true));
    },
    onSaveWav: async (track, recipeData) => {
      status('Sauvegarde WAV + recette dans la sonothèque…');
      const saved = await api('render-save', { recipe: recipeData, name: track.name });
      await refreshLibrary(false, false);
      status('Son sauvegardé : ' + saved.path);
    },
    onRender: () => soundStudio?.renderKeyboard(),
  });
  soundStudio = createSoundStudio({
    audio, api, activeTrack,
    getProject: () => project,
    getBarSeconds: () => barSeconds(project),
    getLibrary: () => library,
    getTrackBuffer: id => sources.get(id)?.buffer,
    recipeEditor: renderRecipeEditor,
    addTrack, replaceTrackSource, refreshLibrary, status,
    openDspTab: () => $('recipe-tab').click(),
  });
  applyTimelineView();
  for (const btn of document.querySelectorAll('[data-density]')) {
    btn.addEventListener('click', () => {
      trackDensity = btn.dataset.density;
      applyTimelineView();
    });
  }
  $('toggle-curves').addEventListener('click', () => {
    showCurves = !showCurves;
    applyTimelineView();
  });
  $('solo-clear').addEventListener('click', () => {
    soloTracks.clear();
    syncSoloState();
  });
  $('solo').addEventListener('click', () => {
    const track = activeTrack();
    if (track) toggleSolo(track.id);
  });
  $('mix-volume-curve')?.addEventListener('click', () => {
    const track = activeTrack();
    if (track) openVolumeCurve(track);
  });
  $('track-move-up').addEventListener('click', () => {
    const track = activeTrack();
    if (!track) return;
    moveTrack(track.id, project.tracks.indexOf(track) - 1);
  });
  $('track-move-down').addEventListener('click', () => {
    const track = activeTrack();
    if (!track) return;
    moveTrack(track.id, project.tracks.indexOf(track) + 1);
  });
  $('duplicate-track').addEventListener('click', () => {
    const track = activeTrack();
    if (track) duplicateTrack(track.id);
  });
  renderLibrary = createLibrary({
    catalogue: () => library, refresh: refreshLibrary, add: addTrack, stopAudition,
    report: error => status(error.message, true),
    sourceForPreset: preset => {
      const duration = toSeconds(project, 1);
      return recipe(duration, [{ preset, duration, note: 'D3' }]);
    },
    audition: source => audition(makeTrack('Écoute', source, 8, [0], { gainDb: 0 }), $('audition-sound'), 8),
  });
  $('audition-track').addEventListener('click', action(() => {
    const track = activeTrack();
    if (track) return audition(track, $('audition-track'), Infinity);
  }));
  $('repeat-clip').addEventListener('click', () => {
    const track = activeTrack();
    const start = selectedStart + track.loopBars;
    placeClips(track, [...track.starts, start], start);
  });
  $('remove-clip').addEventListener('click', () => {
    const track = activeTrack();
    placeClips(track, track.starts.filter(value => value !== selectedStart), null);
  });
  $('agent-update').addEventListener('click', action(async () => {
    const id = externalProject?.id;
    if (!id || renderRecipeEditor.busy()) return;
    await openProject(id);
  }));
  let lastLibraryCheck = 0;
  const checkAgent = () => {
    if (document.hidden || !project || switching) return;
    const full = Date.now() - lastLibraryCheck >= 6000;
    if (!full && !playing && !soloPlaying) return;
    if (full) lastLibraryCheck = Date.now();
    refreshLibrary(false, !full).catch(() => {});
  };
  window.addEventListener('focus', checkAgent);
  setInterval(checkAgent, 1200);
  $('loop').setAttribute('aria-pressed', String(looping));
  $('master-toggle').setAttribute('aria-pressed', String(audio.masterEnabled));
  $('master-toggle').addEventListener('click', () => {
    audio.setMaster(!audio.masterEnabled);
    $('master-toggle').setAttribute('aria-pressed', String(audio.masterEnabled));
  });
  $('play').addEventListener('click', action(togglePlay));
  $('stop').addEventListener('click', () => pause(true));
  $('loop').addEventListener('click', () => {
    looping = !looping;
    $('loop').setAttribute('aria-pressed', String(looping));
    restart();
  });
  $('timeline').addEventListener('focusin', event => {
    const cell = event.target;
    if (!cell.matches('.clip, .ruler-cell')) return;
    const previous = cell.parentElement.querySelector('button[tabindex="0"]');
    if (previous && previous !== cell) previous.tabIndex = -1;
    cell.tabIndex = 0;
  });
  $('timeline').addEventListener('keydown', event => {
    const cell = event.target;
    if (!cell.matches('.clip, .ruler-cell') || event.altKey || event.metaKey || event.ctrlKey) return;
    const row = cell.parentElement;
    const next = { ArrowLeft: cell.previousElementSibling, ArrowRight: cell.nextElementSibling,
      Home: row.querySelector('button'), End: row.querySelector('button:last-of-type') }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (next?.matches('button')) next.focus();
  });
  document.addEventListener('keydown', event => {
    if (switching || event.target.closest('dialog[open]')) return;
    if (['Backspace', 'Delete'].includes(event.key) && selectedStart !== null && event.target.closest('.clip, .timeline-scroll') && !event.repeat) {
      event.preventDefault();
      $('remove-clip').click();
      return;
    }
    if (event.code === 'Space' && !event.repeat && (event.target.matches('.clip, .ruler-cell, .track-name') ||
        !event.target.closest('input, select, textarea, button, [contenteditable]'))) {
      event.preventDefault();
      action(togglePlay)();
      return;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
        !event.target.closest('input, select, textarea, [contenteditable]')) {
      const track = activeTrack();
      if (!track) return;
      event.preventDefault();
      const idx = project.tracks.indexOf(track);
      moveTrack(track.id, idx + (event.key === 'ArrowUp' ? -1 : 1));
      return;
    }
    if (!event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !event.target.closest('input, select, textarea, [contenteditable]')) {
      const key = event.key.toLowerCase();
      if (key === 'm') {
        const track = activeTrack();
        if (track) { event.preventDefault(); toggleMute(track); }
      } else if (key === 's') {
        const track = activeTrack();
        if (track) { event.preventDefault(); toggleSolo(track.id); }
      }
    }
  });
  $('project-picker').addEventListener('change', action(event => openProject(event.target.value)));
  $('new-project').addEventListener('click', action(() => openProject()));
  $('title').addEventListener('change', () => {
    project.title = $('title').value.trim().slice(0, 100) || project.title;
    $('title').value = project.title;
    changed();
  });
  for (const name of ['bpm', 'bars']) {
    $(name).addEventListener('change', () => {
      const input = $(name), step = Number(input.step);
      if (input.value) project[name] = Math.round(number(input.value, Number(input.min), Number(input.max)) / step) * step;
      $(name).value = project[name];
      if (name === 'bars') {
        for (const track of project.tracks) track.starts = track.starts.filter(bar => bar < project.bars);
      }
      renderTimeline();
      renderEffects();
      restart();
      changed();
    });
  }
  $('import-recipe').addEventListener('change', action(async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const current = project;
    if (file.size > 64 * 1024) throw new Error('Cette recette JSON dépasse 64 Kio.');
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw new Error('Ce fichier ne contient pas de JSON valide.'); }
    const source = { kind: 'recipe', recipe: data };
    status('Rendu de la recette…');
    await audio.buffer(source);
    if (project !== current) return;
    addTrack(file.name.replace(/\.json$/i, ''), source);
    $('library-dialog').close();
  }));
  $('track-name').addEventListener('change', () => {
    const track = activeTrack();
    if (!track) return;
    track.name = $('track-name').value.trim().slice(0, 100) || track.name;
    renderTimeline();
    inspector();
    changed();
  });
  $('loop-bars').addEventListener('change', () => {
    const track = activeTrack();
    if (!track) return;
    track.loopBars = Number($('loop-bars').value);
    track.starts = [...new Set(track.starts.map(bar => Math.floor(bar / track.loopBars) * track.loopBars))];
    renderTimeline();
    restart();
    changed();
  });
  for (const [name, [field, format]] of Object.entries(mixFields)) {
    $(name).addEventListener('input', () => {
      const track = activeTrack();
      if (!track) return;
      track[field] = Number($(name).value);
      $(name + '-value').textContent = format(track[field]);
      if (field === 'offset') {
        refreshWaveforms(track.id);
        updateTrackCurves(track);
        restart();
      } else monitorTrack(track);
      changed(track.id + ':' + field);
    });
    $(name).addEventListener('change', () => { sliderGesture = null; });
    $(name).addEventListener('dblclick', () => {
      const fallback = $(name).dataset.default;
      if (fallback === undefined) return;
      $(name).value = fallback;
      $(name).dispatchEvent(new Event('input', { bubbles: true }));
      sliderGesture = null;
    });
  }
  $('reverse').addEventListener('click', () => {
    const track = activeTrack();
    if (!track) return;
    track.reverse = !track.reverse;
    $('reverse').setAttribute('aria-pressed', String(track.reverse));
    refreshWaveforms(track.id);
    updateTrackCurves(track);
    restart();
    changed();
  });
  $('mute').addEventListener('click', () => {
    const track = activeTrack();
    if (track) toggleMute(track);
  });
  $('remove-track').addEventListener('click', () => {
    const index = project.tracks.findIndex(track => track.id === selected);
    if (index < 0) return;
    stopAudition();
    project.tracks.splice(index, 1);
    selected = project.tracks[Math.min(index, project.tracks.length - 1)]?.id;
    loadSources();
    renderTimeline();
    inspector();
    restart();
    changed();
  });
  $('export').addEventListener('click', action(async () => {
    const button = $('export');
    button.disabled = true;
    status('Export WAV en cours…');
    try {
      await renderRecipeEditor.settled();
      const snapshot = structuredClone(project);
      const active = snapshot.tracks.filter(track => !track.muted && track.starts.length);
      if (!active.length) throw new Error('Place une boucle audible avant d’exporter.');
      const mixBuffers = new Map(await Promise.all(active.map(async track => [track.id, await audio.buffer(track.source)])));
      const file = await audio.export(snapshot, mixBuffers);
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = snapshot.title.replace(/[/:\\]/g, '-').trim() + '.wav';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      status('WAV stéréo exporté');
    } finally {
      button.disabled = false;
    }
  }));
  $('tracks').addEventListener('pointermove', readCurvePoint);
  const hideReadout = () => { $('curve-readout').hidden = true; };
  $('tracks').addEventListener('pointerleave', hideReadout);
  $('tracks').addEventListener('pointerdown', hideReadout);
  window.addEventListener('scroll', hideReadout, true);
  $('timeline-zoom').onclick = () => {
    fitArrangement = !fitArrangement;
    scaleTimeline();
    refreshWaveforms();
    paintTime();
  };
  window.addEventListener('resize', () => {
    scaleTimeline();
    refreshWaveforms();
    paintTime();
  });
  window.addEventListener('beforeunload', event => {
    if (dirty || saveTask || renderRecipeEditor.unsaved()) event.preventDefault();
  });
}

action(async () => {
  library = await api('bootstrap');
  const requested = new URLSearchParams(location.search).get('projet');
  const id = library.projects.find(project => project.id === requested)?.id ?? library.projects[0]?.id;
  const data = id ? await api('projects/' + id) : await api('projects', demo());
  setup();
  activate(data);
})();
