import {arrange, preparedLabels, prepareMatrix} from './arrangement.mjs';
import {createScenes} from './scenes.mjs';
import {createSong} from './song.mjs';
import {createPerformance} from './performance.mjs';
import {decodeClips} from './audio.mjs';
import {setupConnection} from './connection.mjs';
import {icon, setupCamera} from './surface.mjs';

async function load(url, signal) {
  const response = await fetch(url, {signal});
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Error(data.error || 'Could not load Live.');
  }
  return response;
}

function loadView(signal) {
  return Promise.all(['index.html', 'live.css'].map(async name => {
    const response = await load('/live/' + name, signal);
    return response.text();
  }));
}

function createView(host, [markup, css], selector) {
  // Both resources are bundled with Studio. No project data enters the markup.
  const template = document.createElement('template');
  template.innerHTML = markup;
  const root = host.attachShadow({mode:'open'});
  const style = document.createElement('style');
  style.textContent = css;
  root.append(style, selector ? template.content.querySelector(selector) : template.content);
  return root;
}

// The arrangement can keep playing. This dialog owns no transport, song or
// audio context, and its temporary MIDI input can only report control changes.
export async function openMidiCheck() {
  const host = document.createElement('div');
  const root = createView(host, await loadView(), '#mapping');
  const dialog = root.getElementById('mapping');
  for (const el of dialog.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  const connection = setupConnection(root);
  document.body.append(host);
  const controller = new AbortController();
  try {
    await new Promise(resolve => {
      const {signal} = controller;
      dialog.addEventListener('close', resolve, {signal});
      window.addEventListener('pagehide', resolve, {signal});
      dialog.showModal();
    });
  } finally {
    controller.abort();
    host.remove();
    await connection.close();
  }
}

async function prepare({project, sources}, signal, progress) {
  const url = '/api/live-bank?' + new URLSearchParams({project: project.id});
  const bank = await (await load(url, signal)).json();
  if (bank) {
    if (bank.projectId !== project.id || bank.revision !== project.revision) {
      throw Error('The project has changed. Reload the latest version before playing.');
    }
    progress('Decoding loops…');
    if (bank.version === 2) {
      const matrix = prepareMatrix(bank, project);
      const total = Object.keys(bank.clips).length;
      let done = 0;
      await decodeClips(matrix, signal, async (clip, sha256) => {
        const query = new URLSearchParams({project:project.id, clip, sha256});
        const bytes = await (await load('/api/live-clip?' + query, signal)).arrayBuffer();
        progress('Preparing loops · ' + (++done) + ' / ' + total);
        return bytes;
      });
      return matrix;
    }
    await decodeClips(bank, signal);
    return {...bank, ...preparedLabels(bank.clips)};
  }
  progress('Loading audio from the timeline…');
  const buffers = await sources();
  signal.throwIfAborted();
  return arrange(project, buffers, {signal, progress});
}

async function mount(options, mode, listening) {
  const host = document.createElement('div');
  host.id = 'live-mode';
  host.innerHTML = '<div id="live-loading"><span role="status"></span><button>Cancel</button></div>';
  const loader = host.firstElementChild;
  const progress = text => { loader.firstElementChild.textContent = text; };
  const cancel = loader.lastElementChild;
  const controller = new AbortController();
  const {signal} = controller;
  const done = new Promise(resolve => {
    cancel.onclick = () => controller.abort();
    signal.addEventListener('abort', () => resolve(null), {once:true});
  });
  const url = new URL(location.href);
  url.searchParams.set('mode', mode);
  history.replaceState(null, '', url);
  document.body.append(host);
  document.body.classList.add('in-live');
  progress('Preparing Live…');
  cancel.focus({preventScroll:true});
  // Keep the original controls and event handlers in both modes.
  const {navigation} = options;
  const wiim = document.getElementById('wiim');
  const returnPoint = document.createComment('Audio output');
  const home = document.createComment('Navigation');
  let performance;
  try {
    const song = mode === 'live';
    const loading = Promise.all([loadView(signal), song ? options.sources() : prepare(options, signal, progress)]);
    const result = await Promise.race([loading,done]);
    if (!result || signal.aborted) return;
    const [view, bank] = result;
    const root = createView(host, view);
    loader.remove();
    wiim.replaceWith(returnPoint);
    navigation.node.replaceWith(home);
    navigation.node.slot = 'navigation';
    host.append(navigation.node,wiim);
    const active = root.getElementById(song ? 'live' : 'scenes-mode');
    const other = root.getElementById(song ? 'scenes-mode' : 'live');
    active.setAttribute('aria-pressed','true');
    active.disabled = true;
    other.setAttribute('aria-pressed','false');
    performance = createPerformance(root, options, song ? createSong : createScenes, bank, listening);
    setupCamera(root, signal);
    navigation.show(true);
    root.getElementById('console').focus({preventScroll:true});
    return await new Promise(resolve => {
      navigation.back.addEventListener('click', () => resolve(), {signal,once:true});
      other.onclick = () => resolve(song ? 'scenes' : 'live');
      window.addEventListener('pagehide', () => resolve(), {signal, once:true});
    });
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    controller.abort();
    try { await performance?.dispose(); }
    finally {
      navigation.node.removeAttribute('slot');
      home.replaceWith(navigation.node);
      returnPoint.replaceWith(wiim);
      host.remove();
      document.body.classList.remove('in-live');
    }
  }
}

async function playModes(options) {
  const requested = new URL(location.href).searchParams.get('mode');
  const listening = {};
  let mode = requested === 'scenes' ? 'scenes' : 'live';
  while (mode) mode = await mount(options, mode, listening);
}

export function openLive(options) {
  if (!navigator.locks) return playModes(options);
  return navigator.locks.request('antipode-studio-live', {ifAvailable:true}, lock => {
    if (!lock) throw Error('Live is already open in another Studio window.');
    return playModes(options);
  });
}
