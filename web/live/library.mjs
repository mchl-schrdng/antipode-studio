import {clock, icon} from './surface.mjs';

// Each completed WAV belongs to this project, never to the composition or
// the Studio's source list. Fall back to the current tab if storage is denied.
const memory = new Map();
const pending = new Set();

async function transaction(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('antipode.live', 1);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('takes', {keyPath: 'id'});
      store.createIndex('project', 'project');
    };
    open.onblocked = open.onerror = () => reject(new Error('Local storage is unavailable.'));
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('takes', mode);
      const request = operation(tx.objectStore('takes'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

function warn(event) {
  if (pending.size || memory.size) event.preventDefault();
}
window.addEventListener('beforeunload', warn);

export function createLibrary(root, project, {monitor, beforeListen, show}) {
  const $ = id => root.getElementById(id);
  const urls = new Map();
  let disposed = false;
  function pause() {
    for (const player of root.querySelectorAll('audio')) player.pause();
  }
  function update() {
    $('takes').disabled = urls.size === 0;
    $('take-count').textContent = urls.size;
  }
  function add(take) {
    if (disposed || urls.has(take.id)) return;
    const url = URL.createObjectURL(take.blob);
    urls.set(take.id, url);
    const item = document.createElement('div');
    item.className = 'take';
    const player = document.createElement('audio');
    player.controls = true;
    player.preload = 'none';
    player.src = url;
    player.volume = monitor();
    player.onplay = () => {
      beforeListen();
      for (const other of root.querySelectorAll('audio')) if (other !== player) other.pause();
    };
    const link = document.createElement('a');
    link.href = url;
    link.download = project.title + ' - ' + take.name.replace(/[/:]/g, '-') + '.wav';
    link.innerHTML = icon('down') + ' WAV';
    link.setAttribute('aria-label', 'Download ' + take.name + ' as WAV');
    const label = document.createElement('span');
    label.textContent = take.name + ' · ' + clock(take.seconds) + (memory.has(take.id) ? ' · Temporary' : '');
    const remove = document.createElement('button');
    remove.className = 'box';
    remove.textContent = 'Delete';
    remove.onclick = async () => {
      if (!confirm('Permanently delete this local take?')) return;
      try {
        if (!memory.delete(take.id)) await transaction('readwrite', store => store.delete(take.id));
        player.pause();
        URL.revokeObjectURL(url);
        urls.delete(take.id);
        item.remove();
        update();
        if (!urls.size) $('library').close();
      } catch { label.textContent = 'Could not delete take'; }
    };
    item.append(label, player, link, remove);
    $('recordings').prepend(item);
    update();
  }
  async function restore() {
    let saved = [];
    try { saved = await transaction('readonly', store => store.index('project').getAll(project.id)); }
    catch { if (!disposed) show('Storage unavailable · Download your takes before closing this tab.', 6000); }
    saved.push(...[...memory.values()].filter(t => t.project === project.id));
    saved.sort((a,b) => a.created - b.created).forEach(add);
  }
  async function save(result) {
    const now = new Date();
    const stamp = now.toLocaleString('en-US', {day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit'});
    const take = {id: crypto.randomUUID(), project: project.id, revision: project.revision, created: now.getTime(),
      name: 'Take ' + stamp, blob:result.blob, seconds: result.seconds};
    pending.add(take.id);
    try { await transaction('readwrite', store => store.add(take)); }
    catch { memory.set(take.id, take); }
    finally { pending.delete(take.id); }
    add(take);
    const message = memory.has(take.id) ? 'Temporary take · Download the WAV before closing this tab'
      : 'Take saved · ' + clock(take.seconds);
    if (!disposed) show(result.warning || message, 5000);
  }
  $('takes').onclick = () => $('library').showModal();
  $('library').onclose = pause;
  restore();
  return {
    save, pause,
    volume(value) { for (const player of root.querySelectorAll('audio')) player.volume = value; },
    dispose() {
      disposed = true;
      pause();
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    },
  };
}
