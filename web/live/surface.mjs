import {choices, clamp, defaults, fields, format, gestures as pilotGestures, previews as pilotPreviews, sourceId} from './session.mjs';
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
  help:'<circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 1 1 4.2 2.4Q12 12 12 14M12 17v.15"/>',
  wave:'<path d="M2 10V14M6 7V17M10 3V21M14 9V15M18 6V18M22 10V14"/>',
  hardware:'<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8H6.1M10 8H10.1M14 8H14.1M18 8H18.1M6 12V16M10 12V16M14 12V16M18 12V16"/>',
  knobs:'<circle cx="12" cy="12" r="7"/><path d="M12 12L15 9M3 7Q5 3 10 2M21 7Q19 3 14 2"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14V17"/>',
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

function slider(i, field, onInput, focus, {names, gestures, initial}) {
  return createSlider({
    field, label:names[i] + ' · ' + (fields[field] ?? gestures[i]),
    initial:initial[i][field], display:value => format(field,value),
    onInput:value => onInput(i,field,value), focus:() => focus(i,field),
  });
}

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

// Project labels enter text nodes and attributes only, never markup.
export function createSurface(root, session, bank, action) {
  const $ = id => root.getElementById(id);
  const {scenes} = session;
  const {names, gestures = pilotGestures, sources,
    previews = pilotPreviews, automatic = false} = bank;
  const initial = defaults(automatic);
  const controlsInfo = {names, gestures, initial};
  const length = (bank.bars ?? 8) + (bank.bars === 1 ? ' bar' : ' bars');
  if (automatic) {
    $('instructions').textContent = 'Each scene loops a section of the arrangement lasting ' + length
      + '. Each pad shows the starting bar. Click a channel name to see its sources.';
    $('scene-help').textContent = scenes.map(s => s.key + ' · ' + s.name).join('   ');
  }
  for (const n of root.querySelectorAll('[data-icon]')) n.innerHTML = icon(n.dataset.icon);
  let selected = automatic ? previews.findIndex(Boolean) : 2, parameter = 'space', sceneIndex = -1;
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
  function focus(index, key) {
    selected = index;
    parameter = key;
    $('target').classList.remove('pickup');
    $('target').textContent = pad(index+1) + '   ' + (strips[index].title ?? names[index]);
    $('parameter').textContent = fields[key] ?? gestures[index];
    $('value').textContent = format(key, session.controls[index][key]);
    $('value').style.color = colours[index];
    strips.forEach((s,i) => s.node.classList.toggle('selected',i === index));
  }
  function showChannel(i) {
    const active = scenes.filter(scene => scene.slots[i]).map(scene => scene.name);
    const list = choices.map(key => '<dt>'+(fields[key]??gestures[i])+'</dt><dd>'+format(key,session.controls[i][key])+'</dd>').join('');
    $('channel-title').textContent = pad(i+1) + '   ' + names[i];
    const info = $('details');
    info.innerHTML = '<p></p><dl><dt>Source</dt><dd></dd><dt>Playback</dt><dd></dd><dt>Scenes</dt><dd></dd>'
      + list + '</dl><button class="box" id="restore">Reset this channel</button>';
    info.querySelector('p').textContent = automatic ? echoHint : roles[i];
    const [source, mode, used] = info.querySelectorAll('dd');
    source.textContent = sources[i];
    mode.textContent = (!automatic && i === 7 ? 'One-shot' : 'Loop') + ' · ' + length;
    used.textContent = active.join(', ') || 'No audible clips';
    if (automatic) {
      for (const scene of scenes.filter(s => s.slots[i])) {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = scene.name;
        dd.textContent = bank.clips[sourceId(scene.slots[i])].label;
        info.querySelector('dl').append(dt, dd);
      }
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
      <button class="head">
        <span class="channel-title"><small>${pad(i+1)}</small><b></b></span>
        <span class="wave"></span><span class="state"></span>
      </button>
      <div class="dials"><div class="gesture-name">${gestures[i]}</div></div>
      <div class="gain"><div class="meter" aria-hidden="true"><i></i></div><output></output></div>
      <button class="mute" aria-keyshortcuts="${i+1}">Mute <kbd>${i+1}</kbd></button>`;
    $('bank').append(node);
    const child = selector => node.querySelector(selector);
    child('.head').title = 'Details · ' + name;
    child('.head').setAttribute('aria-label', 'Details · ' + name);
    child('.channel-title b').textContent = name;
    child('.mute').title = 'Mute or unmute ' + name + ' · ' + (i+1);
    child('.mute').setAttribute('aria-label', 'Mute · ' + name);
    const controls = {};
    for (const key of choices) {
      const control = controls[key] = slider(i, key, (...args) => action('input',...args), focus, controlsInfo);
      if (key === 'level') child('.gain').prepend(control.node);
      else child('.gesture-name').before(control.node);
    }
    const mute = child('.mute');
    mute.onclick = () => action('mute',i);
    child('.head').onclick = () => showChannel(i);
    return {node, mute, controls, wave:child('.wave'), state:child('.state'),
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
    const strip = strips[i], value = session.controls[i][key];
    if (key === 'mute') {
      strip.mute.setAttribute('aria-pressed',String(value));
      strip.node.classList.toggle('muted', value);
    } else {
      strip.controls[key].set(value);
      if (key === 'level') strip.level.textContent = format(key,value);
    }
  }
  function sync() {
    const {pending, scene, silent} = session;
    const changed = scene !== sceneIndex;
    if (scene !== sceneIndex) {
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
    strips.forEach((strip,i) => {
      const slot = scenes[scene].slots[i];
      const next = pending && scenes[pending.scene].slots[i];
      const upcoming = next && next !== slot;
      const preview = sourceId(slot || next || previews[i]);
      if (preview !== strip.preview) {
        const clip = bank.clips[preview];
        wave(strip.wave, clip?.peaks ?? []);
        if (automatic) {
          strip.title = clip?.title ?? names[i];
          strip.node.querySelector('.channel-title b').textContent = strip.title;
          strip.node.querySelector('.head').title = clip?.label ?? sources[i];
        }
        strip.preview = preview;
        strip.needle = strip.wave.querySelector('i');
      }
      strip.node.classList.toggle('open',!!slot && !silent);
      strip.node.classList.toggle('coming',!!upcoming && !silent);
      const state = silent ? 'Silence' : session.controls[i].mute ? 'Muted' : session.controls[i].level === 0 ? 'At zero'
        : !previews[i] ? 'No clip' : !slot ? upcoming ? 'Queued' : 'Waiting'
        : automatic ? 'Loop' : i===5 ? bank.clips[preview].label : i===7 ? 'One-shot' : 'Loop';
      strip.state.textContent = state;
      strip.stateText = state;
      strip.node.querySelector('.head').setAttribute('aria-description', state);
    });
    if (automatic && changed) focus(selected, parameter);
  }
  let lastBeat = -1;
  function paint(now, live) {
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
    strips.forEach((_,i) => [...choices,'mute'].forEach(key => input(i,key)));
    focus(selected,parameter);
    sync();
  }
  reset();
  function pickup(data) {
    if (!data) return focus(selected,parameter);
    const {index,field,value,target} = data;
    focus(index,field);
    $('target').classList.add('pickup');
    $('target').textContent += value < target ? ' · Raise ↑' : ' · Lower ↓';
    $('value').textContent = value + ' → ' + target + '%';
  }
  return {sync,paint,input,focus,reset,pickup,gestures};
}

export function meterRatio(peak) {
  return clamp(1 + 20*Math.log10(Math.max(peak,.00001))/54);
}
