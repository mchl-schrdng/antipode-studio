import { createModeSwitch } from './shell.js';
import { createLibrary } from './library.js';
import { setupWiiM } from './wiim.js';
import { createEffectsEditor } from './effects.js';
import { createRecipeEditor } from './recipes.js';
import { createSoundStudio } from './sound-studio.js';
import { StudioAudio, barSeconds, drawWave } from './audio.js';
import { createTimeline } from './timeline.js';
import { createSourceView } from './source-view.js';

const $ = id => document.getElementById(id);
const audio = new StudioAudio();
let navigation;
const number = (value, min, max) => Math.min(max, Math.max(min, Number(value)));
const toSeconds = (project, bars = project.bars) => barSeconds(project) * bars;
const TRACK_PALETTE = ['#ec876a', '#87cbbb', '#d9be80', '#8caecf', '#df9478', '#91bdb5', '#dfbc84', '#99b7d9', '#d88873', '#7fb7ad'];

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
let timelineView, sourceView;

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
  const pad = recipe(10, [
    { preset: 'drone', note: 'D2', duration: 9.99, level_db: -13, fade_in: .6, fade_out: 1.05, lowpass_hz: 1150 },
    { preset: 'pad', note: 'A2', duration: 9.99, level_db: -20, pan: -.36, pan_end: .25, fade_in: 1.1, fade_out: 1.8 },
    { preset: 'choir', note: 'F3', start: 2.5, duration: 6.8, level_db: -23, pan: .35, fade_in: 1.5, fade_out: 1.7 },
  ], { lowpass_hz: 3900, reverb_mix: .15, reverb_seconds: 1.7 });
  const glass = recipe(5, [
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
    title: 'Low Tide', bpm: 96, bars: 8,
    tracks: [
      makeTrack('Pad', pad, 4, [0, 4], { gainDb: -7, cutoff: 3600 }),
      makeTrack('Glass', glass, 2, [2, 4, 6], { gainDb: -9, pan: .11, cutoff: 5200 }),
      makeTrack('Pulse', pulse, 1, [2, 3, 4, 5, 6], { gainDb: -11, cutoff: 2400 }),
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
    status(`This project already has ${maxTracks()} tracks.`, true);
    return;
  }
  const index = project.tracks.findIndex(track => track.id === trackId);
  if (index < 0) return;
  stopAudition();
  const original = project.tracks[index];
  const copy = structuredClone(original);
  copy.id = crypto.randomUUID();
  copy.name = (original.name.slice(0, 92) + ' (copy)').slice(0, 100);
  project.tracks.splice(index + 1, 0, copy);
  selected = copy.id;
  selectedStart = copy.starts[0] ?? null;
  loadSources();
  renderTimeline();
  inspector();
  restart();
  changed();
  status('Track duplicated');
}

function applyTimelineView() {
  const timeline = $('timeline');
  timeline.dataset.density = trackDensity;
  for (const btn of document.querySelectorAll('[data-density]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.density === trackDensity));
  }
  writePref('antipode.studio.density', trackDensity);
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

function adoptTrackEffects(latest) {
  const current = project;
  if (current.id !== latest.id || dirty || saveTask || renderEffects.busy() || renderRecipeEditor.busy() ||
      latest.revision <= current.revision ||
      arrangementWithoutEffects(current) !== arrangementWithoutEffects(latest)) return false;
  for (let index = 0; index < current.tracks.length; index++) {
    const track = current.tracks[index];
    const updated = latest.tracks[index].fx;
    if (JSON.stringify(track.fx) === JSON.stringify(updated)) continue;
    if (updated === undefined) delete track.fx;
    else track.fx = updated;
    updateTrackEffects(track);
    monitorTrack(track);
  }
  current.revision = latest.revision;
  pendingRemote = null;
  recordHistory();
  renderEffects();
  status('Track settings synced');
  return true;
}

async function refreshLibrary(notify = false, projectsOnly = false) {
  if (switching) return;
  while (refreshTask) {
    if (projectsOnly) return refreshTask;
    await refreshTask;
    if (switching) return;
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
      timelineView.rebuild(project, library.sounds, selected, notify);
      if (!renderRecipeEditor.busy()) renderRecipeEditor();
      for (const [id, entry] of sources) if (entry.error) sources.delete(id);
      loadSources();
    }
    if (remote?.revision > project.revision && !saveTask) {
      if (pendingRemote?.id !== remote.id || pendingRemote.revision !== remote.revision) {
        const latest = await api('projects/' + remote.id);
        if (switching || current !== project || remote.id !== project.id) return;
        pendingRemote = latest;
      }
      externalProject = adoptTrackEffects(pendingRemote) ? (added ?? null) : remote;
    }
    else if (added) externalProject = added;
    else if (externalProject?.id === project.id && remote?.revision <= project.revision) externalProject = null;
    const button = $('agent-update');
    button.hidden = !externalProject;
    if (externalProject) button.textContent = externalProject.id === project.id
      ? 'Load latest version' : 'Open “' + externalProject.title + '”';
    if (notify) status('Library refreshed');
  })().finally(() => { refreshTask = null; });
  return refreshTask;
}

function fillProjects() {
  selectOptions($('project-picker'), library.projects.map(({ id, title }) => [id, title]), project.id);
}

function rememberProject(result) {
  const url = new URL(location.href);
  if (url.searchParams.get('project') !== result.id) {
    url.searchParams.delete('projet');
    url.searchParams.set('project', result.id);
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
  status('Saving changes…');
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
        if (!dirty) status('Saved on this Mac');
      } catch (error) {
        if (error.status !== 409) {
          dirty = true;
          throw error;
        }
        try {
          const originalTitle = project.title;
          const title = originalTitle.slice(0, 93) + ' (copy)';
          const copy = await api('projects', { title, bpm: project.bpm, bars: project.bars, tracks: project.tracks });
          project.id = copy.id;
          project.revision = copy.revision;
          if (project.title === originalTitle) {
            project.title = title;
            if (document.activeElement !== $('title')) $('title').value = title;
          }
          currentDraft = projectDraft();
          rememberProject(copy);
          if (!dirty) status('This project changed elsewhere. Your edits were saved to a copy.');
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

let zoomFactor = 1;

function scaleTimeline() {
  if (!project) return;
  const timeline = $('timeline');
  const label = timeline.querySelector('.ruler-label').offsetWidth;
  const available = Math.max(1, timeline.parentElement.clientWidth - label);
  const maxZoom = Math.max(1, Math.min(8192, project.bars * 128) / available);
  zoomFactor = Math.max(1, Math.min(zoomFactor, maxZoom));
  $('zoom-out').disabled = zoomFactor === 1;
  $('zoom-in').disabled = zoomFactor === maxZoom;
  const span = Math.round(available * zoomFactor);
  timeline.style.width = (span + label) + 'px';
  timelineView.updateWindow();
  const stride = 2 ** Math.max(0, Math.ceil(Math.log2(34 * project.bars / span)));
  timeline.classList.toggle('overview', stride > 1);
  timeline.style.setProperty('--grid-stride', stride);
  [...$('ruler').children].forEach((tick, i) => tick.classList.toggle('major', i % stride === 0));
}

function resizeTimeline() {
  if (!project) return;
  scaleTimeline();
  refreshWaveforms();
  paintTime();
}

function zoomTo(factor) {
  const view = $('timeline').parentElement;
  const width = view.clientWidth - $('timeline').querySelector('.ruler-label').offsetWidth;
  const progress = position / toSeconds(project);
  const anchor = width * zoomFactor * progress - view.scrollLeft;
  zoomFactor = factor;
  resizeTimeline();
  view.scrollLeft = zoomFactor === 1 ? 0 :
    width * zoomFactor * progress - (anchor >= 0 && anchor <= width ? anchor : width / 2);
}

function hasVolumeAutomation(track) {
  return Boolean(track?.fx?.automation?.volume?.length) || (track?.fx?.volume !== undefined && track.fx.volume < 0.999);
}

function editSetting(track, tab, key) {
  if (selected !== track.id) selectTrack(track.id);
  if (tab === 'details') {
    timelineView.showPanel(true);
    return;
  }
  $(tab + '-tab').click();
  if (tab === 'effects') renderEffects.selectLane(key);
  const control = tab === 'effects' ? $('fx-' + key) : tab === 'mix' ? $(key) : $('recipe-tab');
  control?.focus({preventScroll: true});
  $('inspector').scrollIntoView({block: 'nearest'});
}

function openVolumeCurve(track) {
  editSetting(track, 'effects', 'volume');
}

function updateTrackEffects(track) {
  const row = $('tracks').querySelector('.track[data-id="' + track.id + '"]');
  row?.querySelector('.track-vol').setAttribute('aria-pressed', String(hasVolumeAutomation(track)));
  if (track.id === selected) $('mix-volume-curve').setAttribute('aria-pressed', String(hasVolumeAutomation(track)));
  timelineView.refreshMix(track);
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
    tick.setAttribute('aria-label', 'Go to bar ' + (bar + 1));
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
    grip.title = 'Drag to reorder · Alt+↑/↓';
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
    nameText.textContent = track.name.replace(/^\d{2}\s+(?=\S)/, '').replace(' — ', ' · ');
    name.setAttribute('aria-label', track.name);
    const sourceKind = document.createElement('span');
    sourceKind.className = 'track-source-kind';
    const count = document.createElement('span');
    count.className = 'track-curve-count';
    const mix = document.createElement('span');
    mix.className = 'track-mix';
    name.append(indexLabel, nameText, count, sourceKind, mix);
    name.addEventListener('click', () => {
      selectTrack(track.id);
      timelineView.showPanel(true);
      timelineView.revealTrack();
    });

    const quick = document.createElement('div');
    quick.className = 'track-quick';
    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'track-quick-btn track-mute';
    muteBtn.textContent = 'M';
    muteBtn.title = 'Mute this track';
    muteBtn.setAttribute('aria-label', 'Mute · ' + track.name);
    muteBtn.setAttribute('aria-pressed', String(track.muted));
    muteBtn.addEventListener('click', event => { event.stopPropagation(); toggleMute(track); });

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button';
    soloBtn.className = 'track-quick-btn track-solo';
    soloBtn.textContent = 'S';
    soloBtn.title = 'Solo this track';
    soloBtn.setAttribute('aria-label', 'Solo · ' + track.name);
    soloBtn.setAttribute('aria-pressed', String(isSolo));
    soloBtn.addEventListener('click', event => { event.stopPropagation(); toggleSolo(track.id); });

    const volBtn = document.createElement('button');
    volBtn.type = 'button';
    volBtn.className = 'track-quick-btn track-vol';
    volBtn.textContent = 'V';
    volBtn.title = 'Edit the volume curve on the timeline';
    volBtn.setAttribute('aria-label', 'Volume curve · ' + track.name);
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
      clip.setAttribute('aria-label', (active ? 'Select' : 'Place') + ' clip “' + track.name + '” at bar ' + (start + 1));
      clip.title = active ? 'Click to move the playhead · Drag to move the clip · Option-drag to copy' : 'Place clip';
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
      clip.addEventListener('click', event => {
        if (!active) return placeClips(track, [...track.starts, start], start);
        selectTrack(track.id, start);
        if (event.detail && !event.altKey) {
          const rect = grid.getBoundingClientRect();
          seek(toSeconds(project) * number((event.clientX - rect.left) / rect.width, 0, 1));
        }
      });
      grid.append(clip);
    }
    const curves = document.createElement('div');
    curves.className = 'track-curves';
    row.append(label, grid, curves);
    $('tracks').append(row);
  });
  timelineView.rebuild(project, library.sounds, selected);
  if (!project.tracks.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-arrangement';
    empty.textContent = 'Choose a source to place your first clip.';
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
    $('track-count').textContent = project.tracks.length + ' / ' + maxTracks() + (project.tracks.length > 1 ? ' tracks' : ' track');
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
  $('clip-selection').textContent = chosen ? track.name + ' · bar ' + (selectedStart + 1) : 'Select a clip';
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
  timelineView.select(id);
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
  pan: ['pan', value => value === 0 ? 'C' : Math.round(Math.abs(value) * 100) + (value < 0 ? ' L' : ' R')],
  cutoff: ['cutoff', value => value >= 1000 ? (value / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' kHz' : value + ' Hz'],
  offset: ['offset', value => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' s'],
};

function inspector() {
  const track = activeTrack();
  const panel = $('inspector');
  panel.classList.toggle('is-empty', !track);
  $('selection').textContent = track?.name ?? 'No track selected';
  panel.querySelectorAll('input, select, button').forEach(control => { control.disabled = !track; });
  renderRecipeEditor();
  renderEffects();
  if (!track) {
    soundStudio?.syncTrack();
    $('track-name').value = '';
    $('note').value = '';
    for (const name of Object.keys(mixFields)) $('' + name + '-value').textContent = '—';
    refreshWaveforms();
    return;
  }
  $('track-name').value = track.name;
  const lengths = [...new Set([1, 2, 4, 8, 16, 32, 64, 128, 256, track.loopBars])].sort((a, b) => a - b);
  selectOptions($('loop-bars'), lengths.map(n => [n, n + (n === 1 ? ' bar' : ' bars')]), String(track.loopBars));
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
  sourceView.close();
  timelineView.reset();
  zoomFactor = 1;
  pause(true);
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
  status('Saved on this Mac');
}

async function openProject(id) {
  if (switching) return;
  switching = true;
  const studio = document.querySelector('main'), actions = $('project-picker').closest('.project-actions');
  studio.inert = actions.inert = true;
  try {
    await save();
    const next = id ? await api('projects/' + id) :
      await api('projects', { title: 'Untitled', bpm: 96, bars: 8, tracks: [] });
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
  timelineView?.paint(beat);
  const seconds = Math.floor(position);
  $('clock').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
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
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('play').title = playing ? 'Pause · Space' : 'Play · Space';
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
  soundStudio?.stopPreview();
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
  if (project.tracks.length >= maxTracks()) throw new Error(`This project already has ${maxTracks()} tracks.`);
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
  status('Rendering recipe…');
  await audio.buffer(source);
  if (!project.tracks.includes(track) || track.source !== previous) return false;
  stopAudition();
  track.source = source;
  soundStudio?.invalidateAnalysis(source);
  loadSources();
  timelineView.refresh(track);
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

// Only the mode switch owns the boundary between the two transports.
// Keep the arrangement mounted so zoom, selection and undo history survive.
async function enterLive() {
  if (switching || !project) return;
  if (renderRecipeEditor.unsaved()) {
    await renderRecipeEditor.settled();
    if (renderRecipeEditor.unsaved()) throw Error('Finish editing the recipe before opening Live.');
  }
  if (switching) return;
  switching = true;
  const studio = document.querySelector('.studio'), topbar = document.querySelector('.topbar');
  studio.inert = topbar.inert = true;
  pause();
  try {
    await save();
    // An agent may have saved a mix between the last poll and this click.
    const latest = await api('projects/' + project.id);
    if (latest.revision !== project.revision && !adoptTrackEffects(latest)) {
      throw Error('The arrangement changed. Load the latest version before opening Live.');
    }
    const {openLive} = await import('./live/studio.mjs');
    await openLive({
      project: structuredClone(project), audio, navigation,
      async sources() { await ready(); return buffers(); },
    });
  } finally {
    switching = studio.inert = topbar.inert = false;
    navigation.show(false);
    const url = new URL(location.href);
    url.searchParams.delete('mode');
    history.replaceState(null, '', url);
    $('open-live').focus({preventScroll: true});
    resizeTimeline();
    refreshLibrary(false, true).catch(error => status(error.message, true));
  }
}

function setup() {
  $('check-midi').onclick = action(async () => {
    const button = $('check-midi');
    button.disabled = true;
    try {
      const {openMidiCheck} = await import('./live/studio.mjs');
      await openMidiCheck();
    } finally {
      button.disabled = false;
      button.focus({preventScroll: true});
    }
  });
  setupWiiM(audio);
  sourceView = createSourceView({
    audio,
    beforeOpen: pause,
    report: error => status(error.message || String(error), true),
  });
  timelineView = createTimeline({
    fetchTrace: path => api('sound-trace?' + new URLSearchParams({path})),
    openSource: action(item => sourceView.open(item)),
    edit: editSetting, seek, resize: resizeTimeline,
    initialMode: readPref('antipode.studio.curves', 'shown') === 'hidden' ? 'off' : 'auto',
    saveMode: mode => writePref('antipode.studio.curves', mode === 'off' ? 'hidden' : 'shown'),
  });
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
    onEdit(track, gesture) { changed(gesture); monitorTrack(track); updateTrackEffects(track); },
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
      status('Saving WAV and recipe to the library…');
      const saved = await api('render-save', { recipe: recipeData, name: track.name });
      await refreshLibrary(false, false);
      status('Saved sound · ' + saved.path);
    },
    onRender: () => soundStudio?.renderKeyboard(),
  });
  soundStudio = createSoundStudio({
    audio, api, activeTrack,
    getProject: () => switching ? null : project,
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
    audition: source => audition(makeTrack('Preview', source, 8, [0], { gainDb: 0 }), $('audition-sound'), 8),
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
    if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey &&
        (event.target === document.body || event.target.matches('.timeline-scroll, .track-name, #arrangement-map'))) {
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      const step = barSeconds(project) / (event.shiftKey ? 1 : 4);
      timelineView.locate(number(position + direction * step, 0, toSeconds(project)));
      return;
    }
    if (['Backspace', 'Delete'].includes(event.key) && selectedStart !== null && event.target.matches('.clip, .timeline-scroll') && !event.repeat) {
      event.preventDefault();
      $('remove-clip').click();
      return;
    }
    if (event.code === 'Space' && !event.repeat && (event.target.matches('.clip, .ruler-cell, .track-name, #arrangement-map') ||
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
      const input = $(name);
      if (input.value) {
        const value = number(input.value, Number(input.min), Number(input.max));
        project[name] = name === 'bars' ? Math.round(value * 4) / 4 : value;
      }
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
    if (file.size > 64 * 1024) throw new Error('This JSON recipe exceeds 64 KiB.');
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { throw new Error('This file does not contain valid JSON.'); }
    const source = { kind: 'recipe', recipe: data };
    status('Rendering recipe…');
    await audio.buffer(source);
    if (switching || project !== current || !$('library-dialog').open) return;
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
        timelineView.refresh(track);
        restart();
      } else {
        monitorTrack(track);
        timelineView.refreshMix(track);
      }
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
    timelineView.refresh(track);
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
    status('Exporting WAV…');
    try {
      await renderRecipeEditor.settled();
      const snapshot = structuredClone(project);
      const active = snapshot.tracks.filter(track => !track.muted && track.starts.length);
      if (!active.length) throw new Error('Place an audible clip before exporting.');
      const mixBuffers = new Map(await Promise.all(active.map(async track => [track.id, await audio.buffer(track.source)])));
      const file = await audio.export(snapshot, mixBuffers);
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = snapshot.title.replace(/[/:\\]/g, '-').trim() + '.wav';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      status('Stereo WAV exported');
    } finally {
      button.disabled = false;
    }
  }));
  $('zoom-out').onclick = () => zoomTo(zoomFactor / 2);
  $('zoom-in').onclick = () => zoomTo(zoomFactor * 2);
  $('zoom-fit').onclick = () => zoomTo(1);
  window.addEventListener('resize', resizeTimeline);
  window.addEventListener('beforeunload', event => {
    if (dirty || saveTask || renderRecipeEditor.unsaved()) event.preventDefault();
  });
}

action(async () => {
  library = await api('bootstrap');
  const query = new URLSearchParams(location.search);
  const requested = query.get('project') ?? query.get('projet');
  const id = library.projects.find(project => project.id === requested)?.id ?? library.projects[0]?.id;
  const data = id ? await api('projects/' + id) : await api('projects', demo());
  setup();
  activate(data);
  navigation = createModeSwitch($('mode-nav'));
  $('open-live').onclick = action(enterLive);
  if (requested === project.id && ['live', 'scenes'].includes(query.get('mode'))) await enterLive();
})();
