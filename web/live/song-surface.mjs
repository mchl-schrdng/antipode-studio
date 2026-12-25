import {barSeconds, peakTable, rangePeak} from '../audio.js';
import {shortName} from './arrangement.mjs';
import {clock, colours, createTrims, createReadout, createSlider, icon, meterRatio, pad, wave} from './surface.mjs';
import {cloudDial, focusCaption, isMacro, labelMacro, macroMarks, markMacros, morphReference} from './macros.mjs';
import {morphSourceIndex} from './session.mjs';
import {assignableEffects, audible, formatValue} from './set.mjs';

// A fixed-width overview of placed source regions, independent of Live gain.
export function overview(track, buffer, project) {
  const peaks = Array(96).fill(0);
  if (!buffer || !track.starts.length) return peaks;
  const table = peakTable(buffer);
  const frames = barSeconds(project) * buffer.sampleRate;
  const width = frames * project.bars / peaks.length;
  const start = Math.round(track.offset * buffer.sampleRate);
  for (const at of track.starts) {
    const length = Math.min(buffer.length-start,Math.round(frames * Math.min(project.bars-at,track.loopBars)));
    const from = at * frames;
    for (let x = Math.floor(from / width); x < peaks.length && x * width < from + length; x++) {
      const first = Math.max(0, Math.floor(x * width - from));
      const end = Math.min(length, Math.ceil((x+1)*width - from));
      const a = start + (track.reverse ? length - end : first);
      const peak = rangePeak(table, a, a + end-first);
      peaks[x] = Math.max(peaks[x],peak/Math.max(.08,table.maximum));
    }
  }
  return peaks;
}

// A dense arrangement often has a loud transient in every column. Summing
// source energies makes the build-ups and breaks legible on the overview.
function envelope(sources) {
  const values = Array.from({length:96}, (_,i) => Math.hypot(...sources.map(p => p[i])));
  const max = Math.max(.08,...values);
  return values.map(v => v / max);
}
const pressed = (element, value) => element.setAttribute('aria-pressed',String(value));
const write = (node,value) => { if (node.textContent !== value) node.textContent = value; };

export function createSongSurface(root, project, buffers, desk, mixer, action, rows, pads) {
  const $ = id => root.getElementById(id);
  const {set} = desk;
  const display = createReadout(root);
  const trims = createTrims(root,action,i => desk.visible[i].params);
  const numberOf = i => desk.groups ? 'G'+(i+1) : pad(desk.bank*8+i+1);
  const bar = barSeconds(project);
  const peaks = project.tracks.map(t => overview(t,buffers.get(t.id),project));
  const bank = $('bank');
  const current = root.querySelector('.now');
  root.querySelector('.desk').classList.add('song-mode');
  current.innerHTML = '<div class="range-caption"><b id="page"></b><span id="measure"></span></div>'
    + '<div class="overview"><span class="wave"></span><b id="zone" hidden></b>'
    + '<input type="range" min="0" step="1" value="0" id="seek" aria-label="Song position"></div>';
  const total = current.querySelector('.wave');
  wave(total,envelope(peaks));
  const needle = total.querySelector('i');
  needle.hidden = false;
  const seek = $('seek');
  seek.max = Math.ceil(project.bars*4)-1;
  let dragging = false;
  seek.oninput = () => {
    dragging = true;
    position(seek.valueAsNumber*bar/4);
  };
  seek.onchange = () => {
    dragging = false;
    action('seek',seek.valueAsNumber*bar/4);
  };
  seek.onpointercancel = () => {dragging = false;};
  $('steps').innerHTML = '<span id="elapsed"></span><button id="rewind" title="Return to the beginning">Start</button>';
  $('rewind').onclick = () => action('seek',0);
  $('grid').setAttribute('aria-label','Loop length');
  $('quantize').title = 'Loop the section around the playhead';
  $('grid').replaceChildren(...[1,2,4,8,16,32].map(n => new Option(n + (n===1?' bar':' bars'),n)));
  $('grid').value = 8;
  $('grid').onchange = () => action('length');
  const clearSolo = document.createElement('button');
  clearSolo.className = 'clear-solo';
  clearSolo.onclick = () => action('clearSolo');
  clearSolo.setAttribute('aria-label','Clear all solos');
  $('status').before(clearSolo);
  const organize = document.createElement('button');
  organize.textContent = 'Organize';
  organize.title = 'Set up groups, import or export a performance plan';
  organize.onclick = () => action('groups');
  $('reset').before(organize);
  root.querySelector('.pads').setAttribute('aria-label','Banks, performance controls and transport');
  root.querySelector('.left-label').textContent = 'Pads';
  root.querySelector('.rail .dials').innerHTML = '<div>01</div><div>02</div><div>03</div>';
  root.querySelector('.rail > div:last-child').textContent = 'Mix';
  const buttons = pads.map((name,i) => {
    const button = document.createElement('button');
    button.className = 'pad';
    button.title = ['Previous bank · Page Up','Next bank · Page Down',
      'Tracks or groups · G','Focus all 24 knobs on the selected channel · F','Loop or release this section · B'][i];
    button.onclick = () => action('scene',i);
    button.innerHTML = '<span></span>';
    button.firstChild.textContent = name;
    $('scenes').append(button);
    return button;
  });
  const guide = $('guide').querySelector('.guide-content');
  guide.firstElementChild.textContent = 'Play the entire arrangement. Page Up and Page Down switch banks of eight channels while the rest of the song keeps playing. Double-click a control to reset it.';
  guide.children[1].textContent = 'Click a track name to focus all 24 knobs on that track. Click again to return to the mix. In the mix, click an effect name to assign a different control.';
  $('scene-help').previousElementSibling.textContent = 'G · F · B';
  $('scene-help').textContent = 'Toggle Groups, Focus and Loop. Click Organize to group tracks and name the groups. Choose the loop length at the bottom. Press Release to continue the song.';
  guide.querySelector('.note').textContent = 'This browser saves your Live settings. Use Organize to export or import groups and knob assignments. Stop playback before switching modes. Switching releases the MIDI port.';
  const hints = document.createElement('p');
  hints.className = 'note';
  hints.textContent = 'In Focus, Division and Feedback shape the delay. Root and Chord tune the resonator. On the Launch Control, use bottom button 4 to toggle Focus. With Focus + Mute, tap once under a fader to focus and twice to mute.';
  guide.append(hints);
  for (const n of root.querySelectorAll('[data-icon]')) n.innerHTML = icon(n.dataset.icon);

  let strips = [], macroControl;
  function readout(i,field,pickup) {
    const c = desk.control(i,field);
    if (!c) return;
    if (!desk.focus && !pickup) desk.index = i;
    const index = desk.focus && field !== 'level' ? desk.index : i;
    const {channel,key,label} = c;
    const strip = strips[index];
    macroControl = isMacro(key) ? {i,field,pickup} : null;
    const group = set.groups[channel.group];
    const reason = channel.mute ? 'Muted' : group?.mute ? 'Group muted'
      : !audible(set,channel) ? 'Muted by solo' : group?.params.level === 0 ? 'Group fader down'
      : !strip.hasClips ? 'No clips' : '';
    display.show({
      number:numberOf(index),name:desk.groups ? channel.name : shortName(channel.name),
      focused:desk.focus && desk.index === index, key,label,params:channel.params,pickup,
      colour:colours[index],peaks:strip.peaks,reason,morph:strip.morph,
    });
    strips.forEach(({node},n) => node.classList.toggle('selected',desk.index===n));
  }
  function selection() {
    if (desk.focus) readout(...cloudDial);
    else readout(desk.index,'level');
  }
  function pickup(data) {
    if (data) readout(data.index,data.field,data);
    else selection();
  }
  function dial(i,field,container,controls) {
    const c = desk.control(i,field);
    if (!c) return;
    const label = c.channel.name + ' · ' + c.label;
    const slider = createSlider({
      field, label, initial:c.initial, display:v => formatValue(c.key,v),
      onInput:v => action('input',i,field,v), focus:() => readout(i,field),
    });
    controls[field] = slider;
    slider.set(c.channel.params[c.key]);
    if (field === 'level') return container.prepend(slider.node);
    const cell = document.createElement('div');
    cell.className = 'cell';
    labelMacro(slider.node,c);
    let caption;
    if (desk.focus) {
      const index = desk.index, number = numberOf(index);
      caption = focusCaption(c,number,() => trims.open(index,number,c));
    } else {
      caption = document.createElement('select');
      caption.setAttribute('aria-label','Knob ' + (rows.indexOf(field)+1) + ' · ' + c.channel.name);
      caption.title = 'Assign a different control · ' + c.channel.name;
      for (const effect of assignableEffects) caption.append(new Option(effect.label,effect.key));
      caption.value = c.key;
      caption.onchange = () => action('bind',i,field,caption.value);
    }
    cell.append(slider.node,caption);
    container.append(cell);
  }
  function strip(i,channel) {
    const node = document.createElement('article');
    node.className = 'strip channel';
    node.style.setProperty('--accent',colours[channel?.group ?? i]);
    node.innerHTML = '<button class="head"><span class="channel-title"><small></small><b></b>' + macroMarks + '</span>'
      + '<span class="wave"></span><span class="state"></span></button>'
      + '<div class="dials"></div><div class="gain"><div class="meter" aria-hidden="true"><i></i></div><output></output></div>'
      + '<div class="switches"><button class="mute">M</button><button class="mute solo">S</button></div>';
    const find = selector => node.querySelector(selector);
    const controls = {};
    for (const field of rows) dial(i,field,find('.dials'),controls);
    bank.append(node);
    const head = find('.head');
    if (!channel) {
      node.classList.add('vacant');
      head.disabled = true;
      find('.switches').replaceChildren();
      return {node,controls};
    }
    const number = numberOf(i);
    const name = desk.groups ? channel.name : shortName(channel.name);
    const subtitle = desk.groups ? '' : channel.name.split(/\s+[—–-]\s+/).slice(1).join(' ');
    node.setAttribute('aria-label',channel.name);
    find('small').textContent = number;
    find('b').textContent = name;
    head.setAttribute('aria-label','Focus · ' + channel.name);
    pressed(head,desk.focus && i === desk.index);
    head.onclick = () => action('select',i);
    const members = desk.groups ? project.tracks.filter((_,k) => set.tracks[k].group===i) : [project.tracks[desk.bank*8+i]];
    const sources = members.map(track => peaks[project.tracks.indexOf(track)]);
    const overviewPeaks = envelope(sources);
    wave(find('.wave'),overviewPeaks);
    dial(i,'level',find('.gain'),controls);
    const mute = find('.mute'), solo = find('.solo');
    mute.title = 'Mute · ' + channel.name + ' · ' + (i+1);
    mute.setAttribute('aria-label','Mute · ' + channel.name);
    mute.onclick = () => action('mute',i);
    solo.title = 'Solo · ' + channel.name;
    solo.setAttribute('aria-label',solo.title);
    solo.onclick = () => action('solo',i);
    const starts = members.flatMap(t => t.starts);
    const cue = starts.length ? 'Bar ' + (Math.floor(Math.min(...starts))+1) : 'Empty';
    const group = set.groups[channel.group];
    head.title = [channel.name,group?.name,cue,'Focus'].filter(Boolean).join(' · ');
    const route = desk.groups ? members.length + (members.length===1?' track':' tracks') : subtitle || cue;
    return {node,controls,channel,mute,solo,route,needle:find('.wave i'),meter:find('.meter i'),
      peaks:overviewPeaks,hasClips:!!starts.length,peak:0, state:find('.state'),level:find('output')};
  }

  function position(seconds) {
    const beat = Math.min(Math.ceil(project.bars*4)-1,Math.floor(seconds/bar*4 + 1e-9));
    const perc = (seconds/mixer.duration*100) + '%';
    needle.style.left = perc;
    if (!dragging) seek.value = beat;
    const measure = 'Bar ' + (Math.floor(beat/4)+1) + ' · ' + (beat%4+1);
    write($('measure'),measure);
    write($('time'),clock(seconds));
    write($('elapsed'),clock(mixer.duration));
    seek.setAttribute('aria-valuetext',clock(seconds) + ' · ' + measure);
    for (const s of strips) {
      if (!s.channel) continue;
      s.needle.style.left = perc;
      s.needle.hidden = false;
    }
  }
  function paint() {
    if (mixer.session) display.paint();
    const seconds = mixer.position();
    if (!dragging) position(seconds);
    for (const s of strips) {
      const c = s.channel;
      if (!c) continue;
      s.peak = mixer.session ? Math.max(mixer.peak(c),s.peak*.88) : 0;
      s.meter.style.transform = 'scaleY('+meterRatio(s.peak)+')';
      s.node.classList.toggle('open',s.peak>.001);
    }
    return mixer.peak();
  }
  function input(i,field) {
    const c = desk.control(i,field);
    const value = c.channel.params[c.key];
    strips[i].controls[field].set(value);
    if (isMacro(c.key)) markMacros(strips[desk.focus ? desk.index : i],c.channel.params);
    if (field==='level') strips[i].level.textContent = formatValue('level',value);
    readout(i,field);
  }
  function sync() {
    trims.sync();
    const solos = [...set.tracks,...set.groups].filter(c => c.solo);
    clearSolo.hidden = !solos.length;
    clearSolo.textContent = 'Solo ' + solos.length + ' ×';
    clearSolo.title = 'Clear solos · ' + solos.map(c => c.name).join(' · ');
    const {loop} = mixer;
    pressed(buttons[4],!!loop);
    buttons[4].firstChild.textContent = loop ? 'Release' : 'Loop';
    const zone = $('zone');
    zone.hidden = !loop;
    if (loop) {
      zone.style.left = 100*loop.start/mixer.duration+'%';
      zone.style.width = 100*(loop.end-loop.start)/mixer.duration+'%';
    }
    for (const s of strips) {
      const c = s.channel;
      if (!c) continue;
      const group = set.groups[c.group];
      const off = !audible(set,c);
      markMacros(s,c.params);
      s.node.classList.toggle('muted',off);
      pressed(s.mute,c.mute);
      pressed(s.solo,c.solo);
      s.level.textContent = formatValue('level',c.params.level);
      s.state.textContent = c.mute ? 'Muted' : group?.mute ? 'Group muted' : off ? 'Muted by solo' : c.solo ? 'Solo' : s.route;
    }
    // Solo and group mutes can silence the focused signal while the dial stays put.
    if (macroControl) readout(macroControl.i,macroControl.field,macroControl.pickup);
    position(mixer.position());
  }
  function build() {
    trims.close();
    for (const s of strips) s.node.remove();
    const visible = desk.visible;
    if (desk.focus && bank.classList.contains('compact')) $('reduce').click();
    bank.classList.toggle('focused',desk.focus);
    const from = desk.bank*8;
    $('page').textContent = desk.groups ? 'Groups' : 'Tracks ' + pad(from+1) + '–' + pad(from+visible.length) + ' / ' + set.tracks.length;
    buttons[0].disabled = desk.groups || desk.bank === 0;
    buttons[1].disabled = desk.bank >= desk.pages - 1;
    buttons[2].firstChild.textContent = desk.groups ? 'Tracks' : 'Groups';
    pressed(buttons[2],desk.groups);
    pressed(buttons[3],desk.focus);
    strips = Array.from({length:8},(_,i) => strip(i,visible[i]));
    const source = desk.groups ? strips[morphSourceIndex] : project.tracks[morphSourceIndex];
    const sourceName = desk.groups ? source.hasClips && source.channel.name
      : source?.starts.length && shortName(source.name);
    const sourcePeaks = desk.groups ? source.peaks : peaks[morphSourceIndex];
    strips.forEach((strip,i) => {
      strip.morph = morphReference(desk.groups ? i : from+i,sourceName,sourcePeaks,desk.groups);
    });
    $('routing').replaceChildren();
    visible.forEach((c,i) => {
      const row = document.createElement('div');
      row.innerHTML = '<small></small><b></b><span></span><span></span>';
      const names = c.knobs.map(key => assignableEffects.find(e => e.key===key).label);
      const target = desk.focus ? (i===desk.index ? '24 knobs' : 'Fader') : names.join(' · ');
      [pad(i+1),c.name,target,set.groups[c.group]?.name ?? ''].forEach((text,j) => {row.children[j].textContent = text;});
      $('routing').append(row);
    });
    selection();
    sync();
  }
  function askReset() {
    const selected = desk.selected;
    $('channel-title').textContent = 'Restore the arrangement mix';
    const details = $('details');
    details.innerHTML = '<p>Reset levels, Live effects, solos and mutes. Keep your groups and knob assignments.</p>'
      + '<div class="group-actions"><button class="box"></button><button class="box">Entire mix</button></div>';
    const [one,all] = details.querySelectorAll('button');
    one.textContent = 'Only ' + (desk.groups ? selected.name : shortName(selected.name));
    one.onclick = () => { action('restore',selected); $('channel').close(); };
    all.onclick = () => { action('restore'); $('channel').close(); };
    $('channel').showModal();
  }
  function info() {
    if (!mixer.loop) return;
    return 'Loop · Bars ' + (Math.round(mixer.loop.start/bar)+1) + '–' + Math.ceil(mixer.loop.end/bar-1e-9);
  }
  build();
  return {sync, paint, input, build, pickup, askReset, info, length:() => Number($('grid').value)};
}
