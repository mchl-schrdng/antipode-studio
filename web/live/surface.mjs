import {choices, clamp, defaults, fields, format, knobRows, morphSourceIndex, previews as pilotPreviews, sourceId, trimsByEffect} from './session.mjs';
import {cloudDial, colourMacro, focusCaption, isMacro, labelMacro, macroDisplay, macroMarks, markMacros, morphReference} from './macros.mjs';
import {formatValue} from './set.mjs';

export const pad = x => String(x).padStart(2,'0');
export const clock = t => Math.floor(t/60) + ':' + pad(Math.floor(t%60));
const icons = {
  next:'<path d="M3 12H20M14 6L20 12L14 18"/>',
  play:'<path d="M7 4L20 12 7 20Z" fill="currentColor"/>',
  stop:'<rect x="5" y="5" width="14" height="14" rx="1" fill="currentColor"/>',
  record:'<circle cx="12" cy="12" r="6" fill="currentColor"/>',
  panic:'<path d="M11 5L6 9H3V15H6L11 19ZM16 9L22 15M22 9L16 15"/>',
  sound:'<path d="M11 5L6 9H3V15H6L11 19ZM15 9Q18 12 15 15M18 5.5Q24 12 18 18.5"/>',
  reset:'<path d="M4 10A8.3 8.3 0 1 1 5 17M4 4V10H10"/>',
  timing:'<path d="M3 19V6M9 19V12M15 19V9M21 19V12"/>',
  close:'<path d="M5 5L19 19M5 19L19 5"/>',
  camera:'<rect x="2" y="6" width="13" height="12" rx="2"/><path d="M15 10L22 6V18L15 14Z"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 1 1 4.2 2.4Q12 12 12 14M12 17v.15"/>',
  wave:'<path d="M2 10V14M6 7V17M10 3V21M14 9V15M18 6V18M22 10V14"/>',
  hardware:'<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8H6.1M10 8H10.1M14 8H14.1M18 8H18.1M6 12V16M10 12V16M14 12V16M18 12V16"/>',
  knobs:'<circle cx="12" cy="12" r="7"/><path d="M12 12L15 9M3 7Q5 3 10 2M21 7Q19 3 14 2"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14V17"/>',
  unlock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0M12 14V17"/>',
  down:'<path d="M12 3V16M6 10L12 16L18 10M4 17V21H20V17"/>',
  s0:'<ellipse cx="12" cy="12" rx="10" ry="5" transform="rotate(-42 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="5" transform="rotate(42 12 12)"/>',
  s1:'<circle cx="8.5" cy="12" r="6.5"/><circle cx="15.5" cy="12" r="6.5"/>',
  s2:'<path d="M1 12H7L10 3L14 21L17 12H23"/>',
  s3:'<path d="M2 9Q7 1 12 9T22 9M2 15Q7 7 12 15T22 15"/>',
  s4:'<path stroke-dasharray=".1 3.2" d="M2 6H14M2 12H22M2 18H14"/><path d="M2 6H6M2 12H9M2 18H6"/>',
};
export function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}
export const colours = ['#e99875','#88c9bb','#a0bfe9','#e98f75','#e5bc7b','#a1c9c5','#91b8e4','#deac83'];
const echoHint = 'Send this channel to a filtered dotted-eighth delay.';
const roles = [
  ...Array(3).fill('Crossfade from the dry sound to its stretched version.'),
  'Soften or emphasize the attack around 2.3 kHz.',
  'Adjust presence above 185 Hz while preserving the low end.',
  echoHint,
  'Crossfade between two variations at the same tempo.',
  'Extend the tail with an 8.4-second reverb.',
];

// The preview belongs to this Live view. It never feeds the mixer or recorder.
export function setupCamera(root, signal, media = navigator.mediaDevices) {
  const button = root.getElementById('camera');
  const panel = root.getElementById('viewfinder');
  const video = panel.querySelector('video');
  const status = panel.querySelector('span');
  let request = 0;

  function close(message = '') {
    request++;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    video.hidden = true;
    panel.hidden = !message;
    status.textContent = message;
    button.setAttribute('aria-pressed','false');
    button.title = message ? 'Retry camera preview' : 'Camera preview';
  }

  panel.onclick = () => close();
  button.onclick = async () => {
    if (signal.aborted) return;
    if (button.getAttribute('aria-pressed') === 'true') return close();
    if (!media?.getUserMedia) return close('Camera unavailable in this browser.');
    const id = ++request;
    button.setAttribute('aria-pressed','true');
    button.title = 'Close camera preview';
    panel.hidden = false;
    status.textContent = 'Opening camera…';
    try {
      const preferred = async () => (await media.enumerateDevices()).find(
        d => d.kind === 'videoinput' && /StreamCam/i.test(d.label)
      );
      // Some browsers reveal device names only after the first permission grant.
      let camera = await preferred();
      while (id === request) {
        const constraints = {width:{ideal:640}, height:{ideal:360}, frameRate:{ideal:24}};
        if (camera) constraints.deviceId = {exact:camera.deviceId};
        const stream = await media.getUserMedia({video:constraints, audio:false});
        if (id !== request) return stream.getTracks().forEach(track => track.stop());
        video.srcObject = stream;
        const [track] = stream.getVideoTracks();
        if (!camera && !/StreamCam/i.test(track.label)) {
          camera = await preferred();
          if (id !== request) return;
          if (camera) {
            track.stop();
            continue;
          }
        }
        if (track.readyState === 'ended') return close('Camera disconnected. Click the camera to retry.');
        track.onended = () => {
          if (id === request) close('Camera disconnected. Click the camera to retry.');
        };
        video.title = track.label;
        video.muted = true;
        await video.play();
        if (id !== request) return;
        status.textContent = '';
        video.hidden = false;
        return;
      }
    } catch (error) {
      if (id === request) close(error.name === 'NotAllowedError'
        ? 'Camera blocked. Allow access and retry.'
        : 'Camera unavailable. Click the camera to retry.');
    }
  };
  signal.addEventListener('abort', () => close(), {once:true});
}

function motif(el,n) {
  // A different family of traces around the same point for each scene.
  const paths = [];
  for (let k=0;k<12;k++) {
    const angle = k * Math.PI / 12;
    const points = [];
    for (let step=0;step<=112;step++) {
      const t = step / 112 * 2 * Math.PI;
      const r = 30 + (n===2 ? Math.cos(t*6)*4 : 0);
      const x = r*Math.cos(t);
      const y = (n===0 ? 13 : n===1 ? 21 : n===2 ? 10 : n===3 ? 15 : 23)*Math.sin(t*(n===3?2:1));
      const a = angle + (n===1 ? .55*Math.sin(t*2) : 0);
      points.push((37 + x*Math.cos(a)-y*Math.sin(a)).toFixed(2) + ',' + (37 + x*Math.sin(a)+y*Math.cos(a)).toFixed(2));
    }
    paths.push('<path fill="none" stroke="currentColor" stroke-width=".75" opacity=".8" d="M'+points.join('L')+'"'+(n===4?' stroke-dasharray="1 3"':'')+'/>');
  }
  el.innerHTML = paths.join('') + '<circle cx="37" cy="37" r="2.6" fill="currentColor"/>';
}

export function wave(el, peaks) {
  const d = peaks.map((v,i) => {
    const h = Math.max(.45, v * 19);
    return 'M' + (i*2+1) + ',' + (20-h).toFixed(2) + 'v' + (2*h).toFixed(2);
  });
  el.innerHTML = '<svg aria-hidden="true" viewBox="0 0 192 40" preserveAspectRatio="none"><path fill="none" stroke="currentColor" stroke-width="1.45" d="'+d.join('')+'"/></svg><i hidden></i>';
}

const dial = `<svg viewBox="0 0 48 48" aria-hidden="true">
  <circle class="track" cx="24" cy="24" r="20" pathLength="360"/>
  <circle class="arc" cx="24" cy="24" r="20" pathLength="360"/>
</svg><span class="rotor"><i></i></span>`;

export function createSlider({field, label, initial, display, onInput, focus}) {
  const isFader = field === 'level';
  const node = document.createElement('div');
  node.className = isFader ? 'slider fader' : 'slider knob ' + field;
  node.tabIndex = 0;
  node.setAttribute('role','slider');
  node.setAttribute('aria-orientation','vertical');
  node.setAttribute('aria-valuemin','0');
  node.setAttribute('aria-valuemax','100');
  node.setAttribute('aria-label', label);
  node.innerHTML = isFader ? '<div class="railway"><i class="zero"></i><b class="handle"></b></div>' : dial;
  const arc = node.querySelector('.arc');
  function set(v) {
    node.dataset.value = v;
    node.setAttribute('aria-valuenow',v);
    node.setAttribute('aria-valuetext',display(v));
    node.title = label + ' · ' + display(v);
    if (isFader) node.style.setProperty('--pos', v + '%');
    else {
      node.style.setProperty('--angle', (v*2.7-135)+'deg');
      arc.setAttribute('stroke-dasharray',(v*2.7)+' 360');
    }
  }
  const input = value => onInput(clamp(Math.round(value),0,100));
  node.onfocus = focus;
  node.ondblclick = () => input(initial);
  node.onkeydown = event => {
    const n = Number(node.dataset.value), step = event.shiftKey ? 1 : 2;
    const target = {ArrowUp:n+step,ArrowDown:n-step,ArrowRight:n+step,ArrowLeft:n-step,
      Home:0,End:100,PageUp:n+10,PageDown:n-10}[event.key];
    if (target === undefined) return;
    event.preventDefault();
    input(target);
  };
  let drag;
  node.onpointerdown = event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    node.focus({preventScroll:true});
    focus();
    const distance = isFader ? node.firstElementChild.clientHeight : 132;
    if (isFader && !event.target.closest('.handle') && !event.shiftKey) {
      input((node.firstElementChild.getBoundingClientRect().bottom-event.clientY) / distance * 100);
    }
    drag = {id:event.pointerId, y:event.clientY, v:Number(node.dataset.value), distance};
    node.setPointerCapture(event.pointerId);
  };
  node.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    drag.v = clamp(drag.v+(drag.y-event.clientY)/drag.distance * (event.shiftKey?20:100),0,100);
    drag.y = event.clientY;
    input(drag.v);
  };
  node.onlostpointercapture = () => {drag = null;};
  return {node,set};
}

// A focused caption opens these trims without changing any hardware mapping.
export function createTrims(root, action, paramsAt) {
  const panel = root.getElementById('effect-trims');
  let index, sliders;
  function sync() {
    if (!panel.open) return;
    const params = paramsAt(index);
    for (const {key,input,output} of sliders) {
      input.value = params[key];
      output.textContent = formatValue(key,params[key]);
      input.setAttribute('aria-valuetext',output.textContent);
    }
  }
  return {
    sync,
    close() { if (panel.open) panel.close(); },
    open(i, number, {key, label}) {
      index = i;
      root.getElementById('trim-title').textContent = label + ' ' + number;
      const fields = trimsByEffect[key];
      panel.querySelector('.guide-content').innerHTML = fields.map(({key,label}) =>
        `<label for="${key}">${label}</label><input id="${key}" type="range" min="0" max="100" step="1">`
        + `<output id="${key}-value" for="${key}"></output>`).join('');
      sliders = fields.map(({key,initial}) => {
        const input = root.getElementById(key);
        const output = root.getElementById(key + '-value');
        const update = value => { if (panel.open) action('trim',i,key,value); };
        input.oninput = () => update(input.valueAsNumber);
        input.ondblclick = () => update(initial);
        return {key,input,output};
      });
      panel.showModal();
      sync();
    },
  };
}

// The destination of the last control can differ from its physical column.
export function createReadout(root) {
  const panel = root.querySelector('.touch');
  const target = root.getElementById('target');
  const parameter = root.getElementById('parameter');
  const value = root.getElementById('value');
  const note = root.getElementById('macro-note');
  const preview = macroDisplay(root);

  function show({number,name,focused,key,label,params,pickup,colour,peaks,reason,morph}) {
    const active = isMacro(key);
    const hint = pickup ? (pickup.value < pickup.target ? 'Raise ↑ · ' : 'Lower ↓ · ') : '';
    target.textContent = hint + (focused ? 'Focus ' : '') + number + ' · ' + name;
    target.title = target.textContent;
    target.classList.toggle('pickup',!!pickup);
    parameter.textContent = label;
    value.textContent = pickup ? pickup.value + ' → ' + pickup.target + '%' : formatValue(key,params[key]);
    colourMacro(panel,key);
    value.style.color = active ? 'var(--macro)' : colour;
    panel.classList.toggle('show-macro',active);
    const warning = reason || (!params.level ? 'Fader down' : '');
    const source = key === 'morph' ? morph : null;
    const legacy = key === 'cloud' && params.cloudLegacy ? 'Classic · Turn to 0 for new Cloud' : '';
    note.textContent = active ? warning || source?.hint || legacy : '';
    note.title = note.textContent;
    note.classList.toggle('source',!!source && !warning && !source.bypass);
    note.hidden = !note.textContent;
    preview.show(active ? peaks ?? [] : null,active && !source?.bypass ? params[key] : 0,key,source?.peaks);
  }
  return {show,paint:preview.paint};
}

// Project labels enter text nodes and attributes only, never markup.
export function createSurface(root, session, bank, action) {
  const $ = id => root.getElementById(id);
  const display = createReadout(root);
  const trims = createTrims(root,action,i => session.controls[i]);
  const {scenes, gestures, automatic} = session;
  const {names, sources, previews = pilotPreviews} = bank;
  const initial = defaults(automatic);
  const toggle = document.createElement('button');
  toggle.id = 'scene-focus';
  toggle.title = 'Focus all 24 knobs · Click a channel name to switch · Click again to return';
  toggle.onclick = () => action('focus');
  $('quantize').before(toggle);
  $('reset').querySelector('span').textContent = 'Reset all';
  $('reset').title = 'Reset the effects, levels and mutes on all eight channels';
  const length = (bank.bars ?? 8) + (bank.bars === 1 ? ' bar' : ' bars');
  if (automatic) {
    $('instructions').textContent = 'Each scene loops ' + length
      + '. Click the status below a waveform to see its sources. Lock a channel to keep its clip and effects across scene changes.';
    $('scene-help').textContent = scenes.map(s => s.key + ' · ' + s.name).join('   ');
  }
  for (const n of root.querySelectorAll('[data-icon]')) n.innerHTML = icon(n.dataset.icon);
  let column = session.index, parameter = 'space', sceneIndex = -1, referenceSlot;
  const steps = Array.from({length:32}, () => $('steps').appendChild(document.createElement('i')));
  const pads = scenes.map((scene,i) => {
    const pad = document.createElement('button');
    pad.className = 'pad';
    pad.innerHTML = icon('s'+i) + '<span></span>';
    pad.lastElementChild.textContent = scene.name;
    pad.title = scene.name + ' · ' + scene.key;
    pad.setAttribute('aria-keyshortcuts',scene.key);
    pad.onclick = () => action('scene',i);
    $('scenes').append(pad);
    return pad;
  });
  for (let i = scenes.length; i < 5; i++) {
    const empty = document.createElement('span');
    empty.className = 'pad';
    empty.textContent = '—';
    $('scenes').append(empty);
  }
  let highlighted, focused;
  function highlight() {
    if (highlighted === session.index && focused === session.focus) return;
    highlighted = session.index;
    focused = session.focus;
    toggle.textContent = 'Focus ' + pad(highlighted+1);
    toggle.setAttribute('aria-pressed',String(focused));
    strips.forEach((s,n) => {
      s.node.classList.toggle('selected',n === highlighted);
      s.select.setAttribute('aria-pressed',String(focused && n === highlighted));
    });
  }
  function readout(i, field, pickup) {
    const {index, key, label} = session.control(i,field);
    if (!pickup) {
      column = i;
      parameter = field;
      if (!session.focus && field !== 'mute') session.index = index;
    }
    const strip = strips[index], params = session.controls[index];
    display.show({
      number:pad(index+1), name:strip.title ?? names[index], focused:session.focus && session.index === index,
      key,label,params,pickup,colour:colours[index],peaks:bank.clips[strip.preview]?.peaks,morph:strip.morph,
      reason:params.mute ? 'Muted' : !session.slots[index] ? 'No clip in this scene' : '',
    });
    highlight();
  }
  function slider(i, field, {index,key,label} = session.control(i,field)) {
    return createSlider({
      field, label:names[index] + ' · ' + label,
      initial:initial[index][key], display:value => formatValue(key,value),
      onInput:value => action('input',i,field,value), focus:() => readout(i,field),
    });
  }
  function dials() {
    trims.close();
    if (session.focus && $('bank').classList.contains('compact')) $('reduce').click();
    $('bank').classList.toggle('focused',session.focus);
    const rail = root.querySelector('.rail .dials');
    rail.innerHTML = session.focus ? '<div>01</div><div>02</div><div>03</div>'
      : '<div>Filter</div><div>Space</div><div>Macro</div><div></div>';
    strips.forEach(({node,controls},i) => {
      const container = node.querySelector('.dials');
      container.replaceChildren();
      for (const field of knobRows) {
        const destination = session.control(i,field);
        const {index,key} = destination;
        const control = controls[field] = slider(i,field,destination);
        control.set(session.controls[index][key]);
        labelMacro(control.node,destination);
        if (session.focus) {
          const cell = document.createElement('div'), number = pad(index+1);
          cell.className = 'cell';
          cell.append(control.node,focusCaption(destination,number,() => trims.open(index,number,destination)));
          container.append(cell);
        } else container.append(control.node);
      }
      if (!session.focus) {
        const caption = document.createElement('div');
        caption.className = 'gesture-name';
        caption.textContent = gestures[i];
        container.append(caption);
      }
    });
  }
  function showChannel(i) {
    const active = scenes.filter(scene => scene.slots[i]);
    const macro = session.macros?.[i] ?? 'gesture';
    $('channel-title').textContent = pad(i+1) + '   ' + names[i];
    const info = $('details');
    info.innerHTML = '<p></p><dl></dl><button class="box" id="restore">Reset this channel</button>';
    info.querySelector('p').textContent = !automatic ? roles[i] : macro === 'gesture' ? echoHint
      : 'The bottom knob controls ' + gestures[i] + '.';
    const list = info.querySelector('dl');
    function detail(label, value) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      list.append(dt,dd);
    }
    detail('Source',sources[i]);
    detail('Playback',(!automatic && i === 7 ? 'One-shot' : 'Loop') + ' · ' + length);
    detail('Scenes',active.map(scene => scene.name).join(', ') || 'No audible clips');
    for (const field of choices) {
      const key = field === 'gesture' ? macro : field;
      detail(fields[field] ?? gestures[i],formatValue(key,session.controls[i][key]));
    }
    if (automatic) {
      for (const scene of active) detail(scene.name,bank.clips[sourceId(scene.slots[i])].label);
    }
    $('restore').onclick = () => { action('reset', i); $('channel').close(); };
    $('channel').showModal();
  }
  const strips = names.map((name,i) => {
    const node = document.createElement('article');
    node.className = 'strip channel';
    node.style.setProperty('--accent',colours[i]);
    node.setAttribute('aria-label',name);
    node.innerHTML = `
      <div class="head">
        <button class="scene-select">
          <span class="channel-title"><small>${pad(i+1)}</small><b></b>${macroMarks}</span>
          <span class="wave"></span>
        </button>
        <div class="scene-status">
          <button class="state"></button>
          <button class="scene-lock"></button>
        </div>
      </div>
      <div class="dials"></div>
      <div class="gain"><div class="meter" aria-hidden="true"><i></i></div><output></output></div>
      <div class="channel-actions">
        <button class="mute" aria-keyshortcuts="${i+1}">Mute <kbd>${i+1}</kbd></button>
        <button class="channel-reset">${icon('reset',16)}</button>
      </div>`;
    $('bank').append(node);
    const child = selector => node.querySelector(selector);
    const select = child('.scene-select'), state = child('.state');
    select.title = 'Focus · ' + name;
    select.setAttribute('aria-label',select.title);
    select.onclick = () => action('select',i);
    state.title = 'Details · ' + name;
    state.setAttribute('aria-label',state.title);
    state.onclick = () => showChannel(i);
    const lock = child('.scene-lock');
    lock.setAttribute('aria-label','Lock · ' + name);
    lock.onclick = () => action('lock',i);
    child('.channel-title b').textContent = name;
    child('.mute').title = 'Mute or unmute ' + name + ' · ' + (i+1);
    child('.mute').setAttribute('aria-label', 'Mute · ' + name);
    const restore = child('.channel-reset');
    restore.setAttribute('aria-label','Reset effects · ' + name);
    restore.title = 'Reset effects · ' + name + ' · Keep volume and mute';
    restore.onclick = () => action('resetEffects',i);
    const controls = {level:slider(i,'level')};
    child('.gain').prepend(controls.level.node);
    const mute = child('.mute');
    mute.onclick = () => action('mute',i);
    return {node, mute, controls, wave:child('.wave'), select, state, lock,
      level:child('output'), meter:child('.meter i'), peak:0};
  });
  names.forEach((name, i) => {
    const row = document.createElement('div');
    row.innerHTML = '<small></small><b></b><span></span><span></span>';
    [pad(i+1), name, sources[i], gestures[i]].forEach((value, j) => { row.children[j].textContent = value; });
    $('routing').append(row);
    strips[i].node.classList.toggle('empty', !previews[i]);
  });

  function input(i,key) {
    const strip = strips[i], control = session.control(i,key);
    const value = session.controls[control.index][control.key];
    if (key === 'mute') {
      strip.mute.setAttribute('aria-pressed',String(value));
      strip.node.classList.toggle('muted', value);
    } else {
      strip.controls[key].set(value);
      if (isMacro(control.key)) markMacros(strips[control.index],session.controls[control.index]);
      if (key === 'level') strip.level.textContent = format(key,value);
    }
  }
  function sync() {
    trims.sync();
    const {pending, scene, silent} = session;
    const changed = scene !== sceneIndex;
    let updateReadout = changed;
    if (changed) {
      sceneIndex = scene;
      motif($('motif'),scene);
      $('scene-index').textContent = 'Scene ' + pad(scene+1);
      $('current').textContent = scenes[scene].name;
    }
    $('queue').hidden = !pending;
    if (pending) $('next-scene').textContent = scenes[pending.scene].name;
    pads.forEach((p,i) => {
      p.setAttribute('aria-pressed',String(scene === i));
      p.classList.toggle('queued',pending?.scene === i);
      p.disabled = silent;
    });
    // Queued previews must never replace a locked or currently playing reference.
    const reference = session.slots[morphSourceIndex] ?? 0;
    if (referenceSlot !== reference) {
      referenceSlot = reference;
      const clip = bank.clips[sourceId(reference)];
      const name = reference && (clip?.title ?? names[morphSourceIndex]);
      strips.forEach((strip,i) => {
        strip.morph = morphReference(i,name,clip?.peaks);
        markMacros(strip,session.controls[i]);
      });
      updateReadout = true;
    }
    strips.forEach((strip,i) => {
      const slot = session.slots?.[i] ?? scenes[scene].slots[i];
      const next = pending && (pending.slots?.[i] ?? scenes[pending.scene].slots[i]);
      const upcoming = next && next !== slot;
      const preview = sourceId(slot || next || previews[i]);
      if (preview !== strip.preview) {
        const clip = bank.clips[preview];
        wave(strip.wave, clip?.peaks ?? []);
        if (automatic) {
          updateReadout = true;
          strip.title = clip?.title ?? names[i];
          strip.node.querySelector('.channel-title b').textContent = strip.title;
          strip.select.title = 'Focus · ' + (clip?.label ?? sources[i]);
        }
        strip.preview = preview;
        strip.needle = strip.wave.querySelector('i');
      }
      const locked = Boolean(session.locked?.[i]);
      if (locked !== strip.locked) {
        strip.locked = locked;
        strip.lock.innerHTML = icon(locked ? 'lock' : 'unlock',16);
        strip.lock.setAttribute('aria-pressed',String(locked));
      }
      strip.lock.disabled = silent || !slot;
      const origin = slot && slot !== scenes[scene].slots[i] ? scenes.findIndex(s => s.slots[i] === slot) : -1;
      const from = origin < 0 ? '' : ' · From ' + scenes[origin].name;
      strip.lock.title = (locked ? 'Unlock for the next scene' : slot ? 'Keep clip and effects across scenes' : 'No clip to lock') + from;
      strip.lock.setAttribute('aria-description',strip.lock.title);
      strip.node.classList.toggle('open',!!slot && !silent);
      strip.node.classList.toggle('coming',!!upcoming && !silent);
      const state = silent ? 'Silence' : session.controls[i].mute ? 'Muted' : session.controls[i].level === 0 ? 'At zero'
        : !previews[i] ? 'No clip' : !slot ? upcoming ? 'Queued' : 'Waiting'
        : !automatic && i === 7 ? 'One-shot'
        : origin >= 0 ? 'Scene ' + pad(origin+1)
        : !automatic && i === 5 ? bank.clips[preview].label : 'Loop';
      strip.state.textContent = state;
      strip.stateText = state;
      strip.state.setAttribute('aria-description',state + from);
    });
    if (updateReadout) readout(column,parameter);
  }
  let lastBeat = -1;
  function paint(now, live) {
    if (live) display.paint();
    const bars = session.bars(now);
    const beat = Math.floor(bars*4);
    if (beat !== lastBeat) {
      lastBeat = beat;
      const pulse = beat % 32;
      $('time').textContent = String(Math.floor(bars)+1).padStart(3,'0')+'.'+(pulse%4+1);
      steps.forEach((s,i) => s.classList.toggle('lit', i<=pulse));
    }
    strips.forEach((s,i) => {
      const voice = live?.voices[i];
      const phase = voice && Math.max(0,now-voice.at) / voice.duration;
      const ended = voice && !voice.loop && phase >= 1;
      s.needle.hidden = !voice || ended;
      if (!s.needle.hidden) s.needle.style.left = (phase%1*100)+'%';
      const text = ended && s.stateText==='One-shot' ? 'Finished' : s.stateText;
      if (s.state.textContent !== text) s.state.textContent = text;
      s.peak = live ? Math.max(live.channels[i].meter(),s.peak*.89) : 0;
      s.meter.style.transform = 'scaleY('+meterRatio(s.peak)+')';
    });
  }
  function reset() {
    strips.forEach((strip,i) => {
      for (const key of [...choices,'mute']) input(i,key);
      markMacros(strip,session.controls[i]);
    });
    sync();
    readout(column,parameter);
  }
  dials();
  reset();
  function pickup(data) {
    if (data) readout(data.index,data.field,data);
    else readout(session.focus ? column : session.index,parameter);
  }
  function selection() {
    if (session.focus) readout(...cloudDial);
    else readout(session.index,'filter');
  }
  return {sync,paint,input,readout,reset,pickup,dials,selection};
}

export function meterRatio(peak) {
  return clamp(1 + 20*Math.log10(Math.max(peak,.00001))/54);
}
