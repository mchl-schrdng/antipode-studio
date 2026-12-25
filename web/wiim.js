// The browser only talks to its own Studio. Discovery, encoding and DLNA run on the Mac.
async function post(action, body, session) {
  const pcm = action === 'audio';
  const response = await fetch('/api/wiim/' + action, {
    method: 'POST',
    headers: pcm ? {'Content-Type': 'application/octet-stream', 'X-Studio-Session': session}
      : {'Content-Type': 'application/json'},
    body: pcm ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(pcm ? 3500 : 10000),
    keepalive: action === 'stop',
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not connect to WiiM.');
  return result;
}

// Serialize packets and bound the queue. Do not accumulate delay on an overloaded Mac.
export function packetSender(send, ready, fail) {
  let sending = false, live = false, closed = false;
  const packets = [];
  function stop(error) {
    if (closed) return;
    closed = true;
    packets.length = 0;
    if (error) fail(error);
  }
  async function push(packet) {
    if (closed) return;
    if (packets.length >= 16) return stop(new Error('The audio stream fell too far behind.'));
    packets.push(packet);
    if (sending) return;
    sending = true;
    try {
      while (packets.length) {
        const {receiving} = await send(packets.shift());
        if (!closed && !live && receiving) {
          live = true;
          ready();
        }
      }
    } catch (error) {
      stop(error);
    } finally {
      sending = false;
    }
  }
  return {push, stop};
}

export function setupWiiM(audio) {
  const el = key => document.getElementById('wiim-' + key);
  const button = document.getElementById('wiim');
  const dialog = el('dialog');
  const initialTitle = button.title;
  let route, search = 0, lastError = false;
  function info(text, error = false) {
    el('info').textContent = text;
    el('info').classList.toggle('error', error);
  }
  function display(state) {
    const active = state === 'live';
    button.dataset.state = dialog.dataset.state = state;
    button.setAttribute('aria-pressed', String(active));
    button.title = active ? 'Streaming to ' + route.name + ' · Manage output' : initialTitle;
    button.querySelector('span').textContent = state === 'pending' ? 'WiiM…' : 'WiiM';
    el('current').textContent = route ? route.name : 'This computer';
    el('picker').hidden = Boolean(route);
    el('stop').hidden = !route;
    el('stop').textContent = active ? 'Switch to local audio' : 'Cancel';
  }
  const release = session => post('stop', {session}).catch(() => {});
  function disconnect(error) {
    if (!route) return;
    const old = route;
    route = null;
    clearInterval(old.watch);
    old.sender?.stop();
    audio.detachWiiM();
    if (old.session) void release(old.session);
    display('local');
    info(error ? error.message + ' Audio switched back to this computer.' : 'Playing on this computer.', !!error);
    if (error && !dialog.open) {
      lastError = true;
      button.title = el('info').textContent;
      button.querySelector('span').textContent = 'WiiM!';
    }
  }
  async function connect(ip, name) {
    if (route) return;
    ++search;
    el('refresh').disabled = false;
    const current = route = {name: name || ip};
    display('pending');
    info('Connecting to player…');
    try {
      // Resume the context as part of the user gesture, before network I/O.
      const attached = await audio.attachWiiM(data => {
        if (route !== current) return;
        current.inputAt = performance.now();
        current.sender?.push(data);
      });
      if (!attached || route !== current) return;
      const result = await post('connect', {ip});
      if (route !== current) return void release(result.session);
      Object.assign(current, result);
      current.inputAt = performance.now();
      current.sender = packetSender(
        data => post('audio', data, result.session),
        () => {
          audio.setWiiMRemote(true);
          display('live');
          info('Streaming the Studio mix in stereo MP3 at 320 kbps. Use Play and Pause in Studio.');
          if (dialog.open) dialog.close();
        },
        disconnect,
      );
      current.watch = setInterval(() => {
        if (performance.now() - current.inputAt > 6000) disconnect(new Error('Audio signal lost.'));
      }, 1500);
      info('Waiting for audio on ' + result.name + '…');
    } catch (error) {
      if (route === current) disconnect(error);
    }
  }
  function addDevice({name, ip}) {
    const row = document.createElement('div');
    row.className = 'wiim-row';
    const label = document.createElement('strong');
    const address = document.createElement('small');
    address.textContent = ip;
    label.append(name, address);
    const start = document.createElement('button');
    start.type = 'button';
    start.className = 'primary';
    start.textContent = 'Stream';
    start.setAttribute('aria-label', 'Stream to ' + name);
    start.onclick = () => connect(ip, name);
    row.append(label, start);
    el('devices').append(row);
  }
  async function refresh() {
    if (route) return;
    const request = ++search;
    el('devices').replaceChildren();
    info('Searching for WiiM players on the network…');
    el('refresh').disabled = true;
    try {
      const {devices} = await post('devices', {});
      if (request !== search) return;
      devices.forEach(addDevice);
      info(devices.length ? 'Choose a player for the Studio mix.'
        : 'No WiiM players found. Check your Wi-Fi or enter the IP address shown in WiiM Home.');
    } catch (error) {
      if (request === search) info(error.message, true);
    } finally {
      if (request === search || route) el('refresh').disabled = false;
    }
  }
  button.onclick = () => {
    dialog.showModal();
    if (!route) {
      if (lastError) {
        lastError = false;
        display('local'); // Keep the failure reason until the next search.
        el('refresh').disabled = false;
      } else void refresh();
    }
  };
  el('refresh').onclick = refresh;
  el('form').onsubmit = event => {
    event.preventDefault();
    void connect(el('ip').value.trim());
  };
  el('stop').onclick = () => { disconnect(); dialog.close(); };
  el('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.dataset.state === 'pending') disconnect();
    if (document.activeElement === button) button.blur();
  });
  window.addEventListener('pagehide', () => disconnect());
}
