import {LaunchControl, checkMapping} from './midi.mjs';
import {songPads} from './session.mjs';
import {colourMacro} from './macros.mjs';

// Physical row order in preset 16. The UI only inspects the assignments.
// Neither pointer nor keyboard interaction here can trigger a musical action.
const rows = [
  ['Filter', 13, 'knobs'], ['Space', 21, 'knobs'], ['Macro', 29, 'knobs'],
  ['Volume', 5, 'faders'], ['Mute', 37, 'keys'], ['Pads', 45, 'keys'],
];
const pad = n => String(n).padStart(2, '0');
const buttonModeKey = 'antipode.live.button-mode';
// Keep the original key so an existing Scenes setup also works in Song.
const upperRowKey = 'antipode.live.scenes.upper-row';
const padSevenKey = 'antipode.live.scenes.pad-seven';
const doubleTapMs = 300;
const holdMs = 550;

function lockGesture(live) {
  if (!live.toggleButtons) return 'Hold';
  return live.focusButtons ? '3×' : '2×';
}

export function commandLayout(live) {
  return rows.map(([role, first, kind], row) => {
    const label = first === 37 && live?.focusButtons ? 'Focus'
      : (!live || live.describe) && kind === 'knobs' ? 'Row ' + (row+1) : role;
    const controls = Array.from({length:8}, (_, index) => {
      const cc = first + index;
      if (cc === 51 && live?.resetPad) return {cc, name:'Reset effects on the focused channel', key:'Reset'};
      if (cc >= 50) {
        const name = ['Play / stop', 'Record', 'Silence'][cc - 50];
        return {cc, name, key: ['Play', 'Record', 'Silence'][cc - 50]};
      }
      const description = live?.describe?.(row,index,live.focusButtons);
      if (description) return {cc, ...description};
      const voice = live?.names[index];
      const lane = 'Channel ' + pad(index + 1) + (voice ? ' · ' + voice : '');
      if (cc >= 45) {
        const scene = 'Scene ' + pad(index + 1);
        const name = live ? scene + ' · ' + (live.scenes[index]?.name ?? 'Unused') : songPads[index] + ' / ' + scene;
        return {cc, name, key: pad(index + 1)};
      }
      if (first === 37 && live?.scenes) {
        const tap = live.focusButtons ? 'Focus · 2× Mute' : 'Mute';
        return {cc, name:lane + ' · ' + tap + ' · ' + lockGesture(live) + ' to lock or unlock', key:''};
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
  const controls = new Map(), captions = new Map(), order = [];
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
    if (row) {
      span.setAttribute('data-row',row);
      captions.set(row,span);
    }
    layout.append(span);
  }
  function labelControl(button, {cc, key, name, effect}) {
    button.textContent = key;
    button.title = name + ' · CC ' + cc;
    button.setAttribute('aria-label', button.title);
    colourMacro(button,effect);
  }
  caption('Channel');
  for (let lane = 1; lane <= 8; lane++) caption(pad(lane));
  for (const {label, kind, controls: row} of commandLayout(live)) {
    const rowId = String(row[0].cc);
    caption(label,rowId);
    for (const control of row) {
      const {cc, name} = control;
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-row', rowId);
      button.className = 'control ' + kind;
      button.tabIndex = -1;
      labelControl(button,control);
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
      if (!live) return;
      for (const row of commandLayout(live)) {
        captions.get(String(row.controls[0].cc)).textContent = row.label;
        for (const control of row.controls) {
          const item = controls.get(control.cc);
          item.name = control.name;
          labelControl(item.button,control);
          if (selected === item) $('command').textContent = control.name;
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
  // Scene pads queue immediately. A second press upgrades the same launch.
  let sceneTap;
  function clearSceneTap() { sceneTap = undefined; }
  function tapScene(index) {
    const now = performance.now();
    const twice = sceneTap?.index === index && now < sceneTap.until;
    sceneTap = twice ? undefined : {index, until:now + doubleTapMs};
    live.action(twice ? 'sceneOriginal' : 'scene',index);
  }

  // Resolve gestures independently per strip. Never focus or mute provisionally.
  const taps = new Map();
  function cancelTaps() {
    clearSceneTap();
    for (const {timer} of taps.values()) clearTimeout(timer);
    taps.clear();
  }
  function channelButton(index, pressed, toggle) {
    // Song has no locks. Its default mute still responds on the first press.
    if (!live.scenes && !live.focusButtons) {
      if (toggle || pressed) live.action('mute',index);
      return;
    }
    const previous = taps.get(index);
    // Ignore a release after a hold fired, a cancelled gesture or a reconnect.
    if (!toggle && !pressed && !previous?.down) return;
    if (previous) clearTimeout(previous.timer);
    function finish(kind) {
      taps.delete(index);
      live.action(kind,index);
    }
    const count = previous?.count ?? 0;
    if (!toggle && pressed) {
      const timer = live.scenes ? setTimeout(() => finish('lock'),holdMs) : undefined;
      taps.set(index,{count, down:true, timer});
      return;
    }
    // Toggle buttons send only presses, alternating 127 and 0. A further
    // tap replaces the hold, so the preceding mute must wait for it.
    const muteAt = live.focusButtons ? 2 : 1;
    const next = count + 1;
    if (next > muteAt) return finish('lock');
    if (next === muteAt && (!toggle || !live.scenes)) return finish('mute');
    const kind = next === muteAt ? 'mute' : 'select';
    taps.set(index,{count:next, timer:setTimeout(() => finish(kind),doubleTapMs)});
  }

  function bindChoice(id,key,values,apply) {
    const select = $(id);
    select.value = values[0];
    try {
      const saved = localStorage.getItem(key);
      if (values.includes(saved)) select.value = saved;
    }
    catch { /* Keep the default on a shared or private browser. */ }
    apply(select.value);
    select.onchange = () => {
      cancelTaps();
      apply(select.value);
      try { localStorage.setItem(key,select.value); }
      catch { /* The assignment still applies until the next session. */ }
      layout.refresh();
      deviceLabel();
      updateNote();
    };
  }
  if (live) {
    live = {...live};
    $('upper-row').hidden = false;
    bindChoice('upper-action',upperRowKey,['mute','focus'],value => live.focusButtons = value === 'focus');
  }
  if (live?.scenes) {
    $('lower-row').hidden = false;
    bindChoice('pad-seven',padSevenKey,['record','reset'],value => live.resetPad = value === 'reset');
  }
  const layout = createLayout(root, live);
  const mac = $('scan'), web = $('scan-web'), port = $('port');
  const message = $('connection'), connect = $('connect'), disconnect = $('disconnect');
  const test = $('test'), stateLabel = $('link-state'), note = $('map-note');
  const dialog = $('mapping');
  if (live) message.textContent = 'Connect via USB. On Mac, choose DAW Out for the six Focus LEDs. For the main MIDI port, select Mode 16 on the controller.';
  const instructions = message.textContent;
  const buttons = [mac, web, port, connect, disconnect];
  let closed = false, linked = false, pending = null;
  const portName = ({name,daw}) => daw && !live?.scenes ? name.replace(/ · Hold to lock$/, ' · Focus LEDs') : name;
  const midi = new LaunchControl({
    read: live?.read ?? (() => 0),
    beforeInput: live?.beforeInput,
    channelButton: live ? channelButton : undefined,
    cloudFocus: () => !midi.monitor && !!live?.focused?.(),
    action(kind,...args) {
      if (kind === 'scene' && live?.scenes) return tapScene(args[0]);
      if (kind === 'scene' && args[0] < 4) cancelTaps();
      if (kind === 'take' && live?.resetPad) {
        if (taps.size) return live.show('Finish the channel gesture before resetting effects');
        return live.action('resetEffects');
      }
      live?.action(kind,...args);
    },
    report: layout.report,
    navigation: live?.navigation && ((...args) => {
      cancelTaps();
      live.navigation(...args);
    }),
    status(state) {
      if (closed) return;
      live?.pickup(state.pickup);
      if (linked === state.connected && !state.message) return;
      linked = state.connected;
      if (live?.scenes && live.toggleButtons !== midi.toggle) {
        live.toggleButtons = midi.toggle;
        layout.refresh();
      }
      if (live) {
        $('plan').classList.toggle('connected', linked);
        $('device').classList.toggle('connected', linked);
        deviceLabel();
        if (state.message) live.show(state.message, 6000);
      }
      resetSearch();
      disconnect.hidden = !linked;
      test.hidden = !linked || !live;
      $('button-mode').hidden = test.hidden || state.daw;
      const mode = state.daw ? 'Temporary DAW mode' : (state.source === 'mac' ? 'CoreMIDI' : 'Web MIDI') + ' · Channel 16';
      message.textContent = state.message || (linked ? portName(state) + ' · ' + mode : instructions);
      monitor(linked && !live);
    },
  });
  function deviceLabel() {
    const taps = live?.focusButtons ? '1× Focus · 2× Mute' : '1× Mute';
    $('device').textContent = !linked ? 'Keyboard and mouse'
      : live?.scenes ? taps + ' · ' + lockGesture(live) + ' Lock' : taps + ' · Pad 4 Focus';
  }
  function resetSearch() {
    port.hidden = connect.hidden = true;
    mac.hidden = linked;
    mac.textContent = 'Scan this Mac';
    mac.classList.add('primary');
    web.hidden = linked || !midi.webAvailable;
  }
  function monitor(enabled) {
    cancelTaps();
    midi.monitor = enabled;
    layout.monitor(enabled);
    stateLabel.textContent = !linked ? 'Disconnected' : enabled ? 'Silent test' : 'Connected';
    stateLabel.classList.toggle('connected', linked);
    test.setAttribute('aria-pressed', String(enabled));
    test.textContent = enabled ? 'End test' : 'Silent test';
    updateNote();
  }
  function updateNote() {
    if (midi.monitor) {
      note.textContent = 'Move a control to highlight it on the map. The test leaves the mix unchanged.'
        + (live ? '' : ' Closing this panel releases the MIDI port.');
    } else if (!live) {
      note.textContent = 'The first five pads show their Song and Scenes functions in that order. In Live, the map follows your assignments.';
    } else {
      const gesture = live.toggleButtons ? (live.focusButtons ? 'Triple-tap' : 'Double-tap') : 'Hold for 0.55 s';
      const pads = live.scenes ? 'Bottom 1–5 · Tap to keep the mix. Double-tap to reset unlocked channels. '
        + 'Under a fader · ' + gesture + ' to lock or unlock. ' : 'Bottom 4 · Toggle Focus on the selected channel. ';
      note.textContent = pads + 'In Focus, the six coloured knobs above faders 2–7 follow the selected channel. Match the displayed value to take control without a jump.';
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
    const devices = await midi.scan(source,{daw:source === 'mac' && !!live});
    if (!current()) return;
    const options = devices.map(d => new Option(portName(d), d.id));
    // A DAW connection must be chosen explicitly, even without a main port.
    if (devices[0]?.daw) options.unshift(new Option('Select a MIDI input', ''));
    port.replaceChildren(...options);
    port.hidden = !devices.length;
    port.onchange = () => { connect.hidden = !port.value; };
    port.onchange();
    mac.classList.toggle('primary', !devices.length);
    if (devices.length) mac.textContent = 'Refresh';
    message.textContent = devices.some(d => d.daw)
      ? 'Choose DAW Out for temporary DAW mode and the six Focus LEDs. Your preset stays unchanged.'
      : devices.length ? 'Select the main MIDI port, then click Connect.'
      : 'No Launch Control XL 3 found. Check the USB cable and scan again.';
  }
  $('assignment').hidden = !live;
  if (live) {
    bindChoice('buttons',buttonModeKey,['press','toggle','mixed'],value => {
      midi.buttonMode = value;
      if (live.scenes) live.toggleButtons = midi.toggle;
    });
    layout.refresh();
    test.onclick = () => monitor(!midi.monitor);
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
  monitor(false);
  return {
    clearSceneTap, cancelTaps,
    rearm(...args) {
      // A pending tap belongs to the old Song bank, never its replacement.
      if (!live?.scenes && !args.length) cancelTaps();
      midi.rearm(...args);
      if (args[0] === undefined && dialog.open) layout.refresh();
    },
    close() {
      closed = true;
      cancelTaps();
      cancelRequest();
      return midi.disconnect();
    },
  };
}
