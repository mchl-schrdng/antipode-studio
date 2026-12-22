import {effectSettings, toneSettings} from './track-details.js';
import {drawWave} from './audio.js';
import {curveHeight, formatCurveValue, laneValueAt, recipeLanes} from './timeline-curves.js';

const voices = {
  drone: 'Drone', pad: 'Pad', tone: 'Tone', wind: 'Wind', wood: 'Wood',
  glass: 'Glass', pluck: 'Pluck', metal: 'Metal', noise: 'Noise',
  chime: 'Chime', kick: 'Kick', sweep: 'Sweep', riser: 'Riser',
  pulse: 'Pulse', bell: 'Bell', choir: 'Choir',
};
const quantity = (value, unit) => formatCurveValue({unit}, value).trim();
const seconds = value => quantity(value, 's');
const pitch = layer => layer.note ?? quantity(layer.frequency ?? 220, 'Hz');
const curveY = (lane, value) => 88 - 76 * curveHeight(lane, value);
const FADE = .006;

function layerName(layer, index) {
  const voice = layer.material || layer.preset;
  return String(index + 1).padStart(2, '0') + '  ' + (voices[voice] || voice) + (layer.gesture === 'rub' ? ' · rubbed' : '');
}

// Keep the engine's implicit static values separate from automated parameters.
export function layerSettings(layer) {
  const rows = [
    ['Start', seconds(layer.start ?? 0)],
    ['Duration', seconds(layer.duration)],
  ];
  if (layer.preset !== 'noise') {
    rows.push([layer.preset === 'wind' ? 'Spectral center' : 'Pitch', pitch(layer)]);
  }
  if (layer.note_end || layer.frequency_end) {
    rows.push(['End pitch', layer.note_end ?? quantity(layer.frequency_end, 'Hz')]);
  }
  if (!layer.automation?.level_db) rows.push(['Level', quantity(layer.level_db ?? -12, 'dB')]);
  const pan = layer.pan ?? 0;
  if (!layer.automation?.pan && (layer.pan_end ?? pan) === pan) {
    rows.push(['Pan', quantity(pan, 'pan')]);
  }
  if (layer.material) rows.push(['Damping', quantity(layer.damping ?? .2, '%')]);
  return rows.concat(toneSettings(layer));
}

// The source runs on its own clock, without seeking, rebuilding or resuming the song.
// Paulstretch changes the rendered duration. Scrubbing stays in recipe seconds.
export function sourceTransport(audio, buffer, duration, paint) {
  const ratio = buffer.duration / duration;
  let voice = null;
  let position = 0;
  let frame;

  function time() {
    return voice ? Math.min(duration, position + (audio.context.currentTime - voice.start) / ratio) : position;
  }

  function tick() {
    paint(time(), true);
    frame = requestAnimationFrame(tick);
  }

  function stop() {
    if (!voice) return;
    position = time();
    const now = audio.context.currentTime;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(Math.min(1, (now - voice.start) / FADE), now);
    voice.gain.gain.linearRampToValueAtTime(0, now + FADE);
    voice.node.stop(now + FADE);
    voice = null;
    cancelAnimationFrame(frame);
  }

  function play() {
    if (position >= duration) position = 0;
    const context = audio.context;
    const node = context.createBufferSource();
    const gain = context.createGain();
    node.buffer = buffer;
    node.connect(gain).connect(audio.liveBus());
    const start = context.currentTime;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(1, start + FADE);
    node.onended = () => {
      node.disconnect();
      gain.disconnect();
      if (voice?.node !== node) return;
      cancelAnimationFrame(frame);
      voice = null;
      position = duration;
      paint(position, false);
    };
    node.start(start, position * ratio);
    voice = {node, gain, start};
    tick();
  }

  return {
    stop,
    toggle() {
      if (!voice) return play();
      stop();
      paint(position, false);
    },
    seek(seconds) {
      const resume = Boolean(voice);
      stop();
      position = Math.max(0, Math.min(duration, seconds));
      if (resume && position < duration) play();
      else paint(position, false);
    },
  };
}

function add(parent, tag, className = '', text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

function settings(parent, title, rows) {
  if (!rows.length) return;
  add(parent, 'h4', 'caption', title);
  const list = add(parent, 'dl');
  for (const [label, value] of rows) {
    add(list, 'dt', '', label);
    add(list, 'dd', '', value);
  }
}

function graph(parent, lane, duration) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 1000 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  parent.append(svg);
  function path(d, className) {
    const line = document.createElementNS(svg.namespaceURI, 'path');
    line.setAttribute('class', className);
    line.setAttribute('d', d);
    line.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(line);
  }
  const points = lane.segments[0].map(({beat, value}) =>
    (beat * 1000 / duration) + ' ' + curveY(lane, value));
  path('M' + points.join(' L'), 'sv-line');
  // The held tail is audible, but its end is not a recorded breakpoint.
  path(points.slice(0, lane.pointCount).map(point => 'M' + point + 'v.001').join(' '), 'sv-nodes');
}

function timeline(container, details, recipe, seek) {
  const {layers, duration} = recipe;
  const lanes = recipeLanes(recipe);
  const readouts = [];
  const buttons = [];
  const groups = [];

  function select(index) {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    groups.forEach((group, i) => group.classList.toggle('is-current', i === index));
    details.replaceChildren();
    settings(details, layerName(layers[index], index), layerSettings(layers[index]));
    settings(details, 'Source effects', effectSettings(recipe.effects));
    details.scrollTop = 0;
  }

  function plot(row, index, lane) {
    const area = add(row, 'div', 'sv-plot');
    area.onclick = event => {
      const bounds = area.getBoundingClientRect();
      select(index);
      const time = (event.clientX - bounds.left) * duration / bounds.width;
      let target = time;
      if (lane) {
        let tolerance = 6 * duration / bounds.width;
        for (const {beat} of lane.segments[0].slice(0, lane.pointCount)) {
          const distance = Math.abs(beat - time);
          if (distance < tolerance) {
            target = beat;
            tolerance = distance;
          }
        }
      }
      seek(target);
    };
    return area;
  }

  const top = add(container, 'div', 'sv-row sv-top');
  add(top, 'div', 'sv-label', layers.length + (layers.length === 1 ? ' layer' : ' layers'));
  const waveform = add(top, 'div', 'sv-plot');
  const ruler = add(waveform, 'div', 'sv-ruler');
  for (let i = 0; i <= 4; i++) add(ruler, 'span', '', seconds(duration * i / 4));
  const canvas = add(waveform, 'canvas');
  const slider = add(waveform, 'input');
  slider.type = 'range';
  slider.autofocus = true;
  slider.min = '0';
  slider.max = String(duration);
  slider.step = 'any';
  slider.setAttribute('aria-label', 'Position in the source in seconds');
  slider.oninput = () => seek(slider.valueAsNumber);

  layers.forEach((layer, index) => {
    const group = add(container, 'div', 'sv-group');
    groups.push(group);
    const row = add(group, 'div', 'sv-row');
    const button = add(row, 'button', 'sv-label');
    add(button, 'span', '', layerName(layer, index));
    const curves = lanes.filter(lane => lane.layer === index);
    const base = layer.preset === 'noise' ? quantity(layer.level_db ?? -12, 'dB') : pitch(layer);
    const summary = curves.length ? curves.map(lane => lane.label).join(' · ') : base + ' · fixed';
    add(button, 'small', '', summary);
    button.title = layerName(layer, index) + ' · ' + summary;
    buttons.push(button);
    button.onclick = () => select(index);
    const strip = add(plot(row, index), 'div', 'sv-strip');
    strip.style.left = ((layer.start ?? 0) * 100 / duration) + '%';
    strip.style.width = (layer.duration * 100 / duration) + '%';
    for (const lane of curves) {
      const row = add(group, 'div', 'sv-row sv-lane');
      const label = add(row, 'div', 'sv-label');
      add(label, 'span', '', lane.label);
      const value = add(label, 'span', 'sv-value');
      const area = plot(row, index, lane);
      graph(area, lane, duration);
      readouts.push({lane, value, dot: add(area, 'div', 'sv-dot')});
    }
  });
  select(0);
  container.scrollTop = 0;

  function update(time) {
    container.style.setProperty('--sv-position', (100 * time / duration) + '%');
    slider.value = String(time);
    for (const {lane, value, dot} of readouts) {
      const current = laneValueAt(lane, time);
      dot.hidden = current == null;
      if (!dot.hidden) dot.style.top = curveY(lane, current) + '%';
      const text = formatCurveValue(lane, current);
      if (value.textContent !== text) value.textContent = text;
    }
  }
  return {canvas, update};
}

export function createSourceView({audio, beforeOpen, report}) {
  const dialog = add(document.body, 'dialog', 'source-view');
  dialog.setAttribute('aria-labelledby', 'sv-title');
  dialog.innerHTML = `
    <div class="sv-head">
      <button class="sv-back">← Song</button>
      <div class="sv-title"><div class="caption">Antipode source</div><h2 id="sv-title"></h2></div>
      <div class="sv-time"></div>
      <button class="sv-play primary" disabled>Play</button>
    </div>
    <div class="sv-body">
      <div class="sv-grid"></div>
      <aside class="sv-details" aria-label="Source settings"></aside>
    </div>
    <div class="sv-foot">
      <span class="sv-notice" role="status"></span>
      <span>Read only</span>
    </div>`;
  const find = selector => dialog.querySelector(selector);
  const play = find('.sv-play');
  const notice = find('.sv-notice');
  const clock = find('.sv-time');
  const grid = find('.sv-grid');
  const details = find('.sv-details');
  let session;

  function release() {
    session?.player?.stop();
    session?.observer?.disconnect();
    session = null;
    grid.replaceChildren();
    details.replaceChildren();
  }

  function close() {
    release();
    dialog.close();
  }

  async function open({name, path, recipe}) {
    if (!recipe?.layers?.length || !(recipe.duration > 0)) {
      report(new Error('This source has no playable layers.'));
      return;
    }
    release();
    beforeOpen();
    const current = session = {};
    const duration = recipe.duration;
    const total = seconds(duration);
    let cursor = 0;
    current.nudge = delta => seek(Math.max(0, Math.min(duration, cursor + delta)));
    function seek(time) {
      if (current.player) current.player.seek(time);
      else paint(time, false);
    }
    const {canvas, update} = timeline(grid, details, recipe, seek);
    function paint(time, playing) {
      cursor = time;
      update(time);
      clock.textContent = seconds(time) + ' / ' + total;
      const label = playing ? 'Pause' : time >= duration ? 'Replay' : 'Play';
      if (play.textContent !== label) play.textContent = label;
    }
    paint(0, false);
    play.disabled = true;
    find('#sv-title').textContent = name;
    notice.textContent = 'Loading source…';
    dialog.showModal();
    try {
      const buffer = await audio.buffer(path ? {kind: 'wav', path} : {kind: 'recipe', recipe});
      if (session !== current) return;
      current.observer = new ResizeObserver(() => drawWave(canvas, buffer));
      current.observer.observe(canvas);
      current.player = sourceTransport(audio, buffer, duration, paint);
      current.player.seek(cursor);
      play.disabled = false;
      notice.textContent = recipe.effects?.stretch > 1 || Math.abs(buffer.duration - duration) > .01
        ? 'Recipe time · Estimated position in the rendered audio'
        : 'Source only · Before arrangement';
    } catch (error) {
      if (session !== current) return;
      notice.textContent = 'Playback unavailable · ' + error.message;
      report(error);
    }
  }

  play.onclick = async () => {
    const current = session;
    if (!current?.player || current.waking) return;
    current.waking = true;
    try {
      await audio.wake();
      if (session === current && dialog.open) current.player.toggle();
    } catch (error) {
      if (session === current) report(error);
    } finally {
      current.waking = false;
    }
  };
  find('.sv-back').onclick = close;
  dialog.onclose = () => { if (!dialog.open && session) release(); };
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      session?.nudge((event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : .1));
    }
    if (event.code === 'Space' && !event.repeat && !event.target.closest('button')) {
      event.preventDefault();
      play.click();
    }
  };
  return {open, close, isOpen: () => dialog.open};
}
