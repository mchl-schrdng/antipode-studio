import {LaunchControl, checkMapping} from './midi.mjs';
import {songPads} from './session.mjs';

// Physical row order in preset 16. The UI only inspects the assignments.
// Neither pointer nor keyboard interaction here can trigger a musical action.
const rows = [
  ['Filter', 13, 'knobs'], ['Space', 21, 'knobs'], ['Macro', 29, 'knobs'],
  ['Volume', 5, 'faders'], ['Mute', 37, 'keys'], ['Pads', 45, 'keys'],
];
const pad = n => String(n).padStart(2, '0');

export function commandLayout(live) {
  return rows.map(([role, first, kind], row) => {
    const label = (!live || live.describe) && kind === 'knobs' ? 'Row ' + (row+1) : role;
    const controls = Array.from({length:8}, (_, index) => {
      const cc = first + index;
      if (cc >= 50) {
        const name = ['Play / stop', 'Record', 'Silence'][cc - 50];
        return {cc, name, key: ['Play', 'Record', 'Silence'][cc - 50]};
      }
      if (live?.describe) return {cc, ...live.describe(row,index)};
      const voice = live?.names[index];
      const lane = 'Channel ' + pad(index + 1) + (voice ? ' · ' + voice : '');
      if (cc >= 45) {
        const scene = 'Scene ' + pad(index + 1);
        const name = live ? scene + ' · ' + (live.scenes[index]?.name ?? 'Unused') : songPads[index] + ' / ' + scene;
        return {cc, name, key: pad(index + 1)};
      }
      const effect = first === 29 ? live?.gestures[index] : null;
      return {cc, name: lane + ' · ' + (effect ?? label), key: ''};
    });
    return {label, kind, controls};
  });
}

function createLayout(root, live) {
  const $ = id => root.getElementById(id);
  const layout = $('layout'), summary = $('map-check');
  const controls = new Map(), order = [];
  const checked = checkMapping();
  let selected, testing = false, received = 0;
  function showCount() {
    summary.textContent = testing
      ? 'Hardware · ' + received + ' / ' + controls.size + ' received'
      : 'Simulation · ' + checked.passed + ' / ' + checked.checked + ' passed';
    summary.classList.toggle('failed', !testing && !!checked.failed.length);
  }
  function select(cc, report) {
    const current = controls.get(cc);
    if (!current) return;
    if (selected !== current) {
      if (selected) {
        selected.button.tabIndex = -1;
        selected.button.setAttribute('aria-pressed','false');
      }
      current.button.tabIndex = 0;
      current.button.setAttribute('aria-pressed','true');
      selected = current;
      $('command').textContent = current.name;
    }
    const detail = report ? ' · ' + report.value + '  [' + report.min + '–' + report.max + ']' : '';
    $('report').textContent = 'CC ' + cc + detail;
  }
  function caption(text, row = '') {
    const span = document.createElement('span');
    span.textContent = text;
    if (row) span.setAttribute('data-row',row);
    layout.append(span);
  }
  caption('Channel');
  for (let lane = 1; lane <= 8; lane++) caption(pad(lane));
  for (const {label, kind, controls: row} of commandLayout(live)) {
    const rowId = String(row[0].cc);
    caption(label,rowId);
    for (const {cc, name, key} of row) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-row', rowId);
      button.className = 'control ' + kind;
      button.tabIndex = -1;
      button.textContent = key;
      button.title = name + ' · CC ' + cc;
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', 'false');
      button.classList.toggle('failed', checked.failed.includes(cc));
      button.onclick = button.onfocus = () => select(cc);
      order.push(button);
      controls.set(cc, {button, name});
      layout.append(button);
    }
  }
  layout.onkeydown = event => {
    const step = {ArrowLeft:-1, ArrowRight:1, ArrowUp:-8, ArrowDown:8}[event.key];
    if (!step) return;
    event.preventDefault();
    order[order.indexOf(event.target) + step]?.focus();
  };
  select(checked.failed[0] ?? 13);
  showCount();
  return {
    refresh() {
      if (!live?.describe) return;
      for (const row of commandLayout(live)) {
        for (const {cc, name, key} of row.controls) {
          const item = controls.get(cc);
          item.name = name;
          item.button.title = name + ' · CC ' + cc;
          item.button.setAttribute('aria-label',item.button.title);
          item.button.textContent = key;
          if (selected === item) $('command').textContent = name;
        }
      }
    },
    monitor(enabled) {
      testing = enabled;
      received = 0;
      for (const {button} of controls.values()) button.classList.remove('received');
      select(checked.failed[0] ?? 13);
      showCount();
    },
    report(event) {
      const item = controls.get(event.cc);
      if (!testing || !item) return;
      if (!item.button.classList.contains('received')) {
        item.button.classList.add('received');
        received++;
        showCount();
      }
      select(event.cc, event);
    },
  };
}

// Without a Live session there is deliberately no action handler, no audio
// callback and no path out of monitor mode while the input is open.
export function setupConnection(root, live = null) {
  const $ = id => root.getElementById(id);
  const layout = createLayout(root, live);
  const mac = $('scan'), web = $('scan-web'), port = $('port');
  const message = $('connection'), connect = $('connect'), disconnect = $('disconnect');
  const test = $('test'), stateLabel = $('link-state'), note = $('map-note');
  const dialog = $('mapping');
  const instructions = message.textContent;
  const buttons = [mac, web, port, connect, disconnect];
  let closed = false, linked = false, pending = null;
  const midi = new LaunchControl({
    read: live?.read ?? (() => 0),
    action: live?.action ?? (() => {}),
    report: layout.report,
    navigation: live?.navigation,
    status(state) {
      if (closed) return;
      live?.pickup(state.pickup);
      if (linked === state.connected && !state.message) return;
      linked = state.connected;
      if (live) {
        $('plan').classList.toggle('connected', linked);
        $('device').classList.toggle('connected', linked);
        $('device').textContent = linked ? 'MIDI · Channel 16' : 'Keyboard and mouse';
        if (state.message) live.show(state.message, 6000);
      }
      resetSearch();
      disconnect.hidden = !linked;
      test.hidden = $('button-mode').hidden = !linked || !live;
      message.textContent = state.message || (linked
        ? state.name + ' · ' + (state.source === 'mac' ? 'CoreMIDI' : 'Web MIDI') + ' · Channel 16'
        : instructions);
      monitor(linked && !live);
    },
  });
  function resetSearch() {
    port.hidden = connect.hidden = true;
    mac.hidden = linked;
    mac.textContent = 'Scan this Mac';
    mac.classList.add('primary');
    web.hidden = linked || !midi.webAvailable;
  }
  function monitor(enabled) {
    midi.monitor = enabled;
    layout.monitor(enabled);
    stateLabel.textContent = !linked ? 'Disconnected' : enabled ? 'Silent test' : 'Connected';
    stateLabel.classList.toggle('connected', linked);
    test.setAttribute('aria-pressed', String(enabled));
    test.textContent = enabled ? 'End test' : 'Silent test';
    if (enabled) {
      note.textContent = 'Move a control to highlight it on the map. The test leaves the mix unchanged.'
        + (live ? '' : ' Closing this panel releases the MIDI port.');
    } else {
      note.textContent = live
        ? 'Select a control to see its assignment. Match the displayed value to take control without a jump.'
        : 'The first five pads show their Song and Scenes functions in that order. In Live, the map follows your assignments.';
    }
  }
  // The dialog may close during a permission prompt or a port.open().
  // A stale completion must never change a newly reopened panel.
  function cancelRequest() {
    pending = null;
    for (const button of buttons) button.disabled = false;
  }
  function run(task) {
    return async () => {
      if (pending || closed) return;
      const request = pending = {};
      const current = () => !closed && pending === request && dialog.open;
      for (const button of buttons) button.disabled = true;
      try { await task(current); }
      catch (error) { if (current()) message.textContent = error.message; }
      finally { if (pending === request) cancelRequest(); }
    };
  }
  async function scan(source, current) {
    resetSearch();
    message.textContent = 'Scanning for MIDI inputs…';
    const devices = await midi.scan(source);
    if (!current()) return;
    port.replaceChildren(...devices.map(d => new Option(d.name, d.id)));
    connect.hidden = port.hidden = !devices.length;
    mac.classList.toggle('primary', !devices.length);
    if (devices.length) mac.textContent = 'Refresh';
    message.textContent = devices.length ? 'Select the main MIDI port, then click Connect.'
      : 'No Launch Control XL 3 found. Check the USB cable and scan again.';
  }
  $('assignment').hidden = !live;
  if (live) {
    $('plan').onclick = () => {
      layout.refresh();
      dialog.showModal();
    };
    dialog.onclose = () => {
      if (midi.monitor) monitor(false);
      if (pending && !linked) {
        cancelRequest();
        midi.disconnect();
        resetSearch();
        message.textContent = instructions;
      }
    };
  }
  resetSearch();
  mac.onclick = run(current => scan('mac', current));
  web.onclick = run(current => scan('web', current));
  connect.onclick = run(async current => {
    if (live) await live.wake();
    if (current()) await midi.connect(port.value);
  });
  disconnect.onclick = run(() => midi.disconnect());
  test.onclick = () => monitor(!midi.monitor);
  $('buttons').onchange = e => { midi.toggle = e.target.value === 'toggle'; };
  monitor(false);
  return {
    rearm(...args) {
      midi.rearm(...args);
      if (args[0] === undefined && dialog.open) layout.refresh();
    },
    close() {
      closed = true;
      cancelRequest();
      return midi.disconnect();
    },
  };
}
