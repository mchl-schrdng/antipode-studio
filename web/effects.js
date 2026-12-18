const $ = id => document.getElementById(id);
const LIMIT = 128;
const format = new Intl.NumberFormat('fr-FR', {maximumFractionDigits: 2});
const INSET = 8;
const LEFT = 35;
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const round = n => Math.round(n * 10000) / 10000;

export function defaultForLane(key) {
  return key === 'volume' ? 1 : 0;
}

export function curveValue(base, points, beat) {
  let previous = { beat: 0, value: base };
  for (const point of points) {
    if (beat < point.beat) {
      return previous.value + (point.value - previous.value) * (beat - previous.beat) / (point.beat - previous.beat);
    }
    previous = point;
  }
  return previous.value;
}

// A played knob takes over only its own lane until the gesture ends.
export function previewTrackAt(track, lane, value) {
  const automation = {...track.fx.automation, [lane]: []};
  return {...track, fx: {...track.fx, [lane]: value, automation}};
}

// Anchor the previous grid tick so turning a knob mid-song preserves earlier bars.
export function writeCurvePoint(base, points, beat, value, first) {
  const anchor = round(Math.max(0, beat - .25));
  const addAnchor = first && anchor < beat && !points.some(p => p.beat === anchor);
  const existing = points.find(p => p.beat === beat);
  if (points.length + Number(addAnchor) + Number(!existing) > LIMIT) return null;
  const list = points.filter(p => p !== existing);
  if (addAnchor) list.push({beat: anchor, value: curveValue(base, points, anchor)});
  const point = {beat, value};
  list.push(point);
  return {list, point};
}

export function createEffectsEditor({ activeTrack, projectBars, onEdit, onPreview, transport }) {
  const curve = $('fx-curve');
  const playhead = $('fx-playhead');
  const lanes = [...document.querySelectorAll('[data-fx]')];
  const ranges = Object.fromEntries(lanes.map(input => {
    const key = input.dataset.fx, scale = key === 'pitch' ? 1 : 100;
    return [key, {name: input.getAttribute('aria-label'), min: Number(input.min) / scale,
      max: Number(input.max) / scale, step: Number(input.step), scale}];
  }));
  const pointControls = [...document.querySelectorAll('.fx-point-tool')];
  let lane = 'volume', track, selected, armed = false, drag, knobInUse, sliderInUse = false, serial = 0, lastBeat = 0;
  const spec = () => ranges[lane];
  const endBeat = () => projectBars() * 4;
  const points = () => track?.fx?.automation?.[lane] ?? [];
  const base = () => track?.fx?.[lane] ?? defaultForLane(lane);
  const asDisplay = value => round(value * spec().scale);
  const display = value => {
    const n = asDisplay(value);
    const sign = lane === 'pitch' && n > 0 ? '+' : '';
    return sign + format.format(n) + (lane === 'pitch' ? ' dt' : ' %');
  };
  const error = message => { $('fx-error').textContent = message; };

  function paintKnob(input, value) {
    input.value = value;
    const current = Number(input.value);
    const pitch = input.dataset.fx === 'pitch';
    const amount = 270 * (current - Number(input.min)) / (Number(input.max) - Number(input.min));
    const zero = pitch ? 135 : 0;
    const dial = input.parentElement;
    dial.style.setProperty('--angle', (amount - 135) + 'deg');
    dial.style.setProperty('--arc-start', Math.min(zero, amount) + 'deg');
    dial.style.setProperty('--arc-end', Math.max(zero, amount) + 'deg');
    const number = (pitch && current > 0 ? '+' : '') + format.format(current);
    input.setAttribute('aria-valuetext', number + (pitch ? ' demi-tons' : ' %'));
    $(input.id + '-value').textContent = number + (pitch ? ' dt' : ' %');
  }

  function selectPoint(point) {
    selected = point;
    if (point) $('fx-point').value = String(points().indexOf(point));
  }

  function draw() {
    const width = curve.clientWidth, height = curve.clientHeight;
    if (!track || !width || !height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(width * ratio), targetH = Math.round(height * ratio);
    if (curve.width !== targetW || curve.height !== targetH) {
      curve.width = targetW;
      curve.height = targetH;
    }
    const ctx = curve.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const end = endBeat(), {min, max} = spec(), all = points();
    const x = beat => LEFT + beat * (width - LEFT - INSET) / end;
    const y = value => height - INSET - (value - min) * (height - INSET * 2) / (max - min);
    ctx.strokeStyle = '#ffffff15';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const stride = Math.max(1, Math.ceil(projectBars() / 8));
    for (let bar = 0; bar * 4 <= end; bar += stride) {
      ctx.moveTo(x(bar * 4), 0);
      ctx.lineTo(x(bar * 4), height);
    }
    for (const v of [min, (min + max) / 2, max]) {
      ctx.moveTo(LEFT, y(v));
      ctx.lineTo(width, y(v));
    }
    ctx.stroke();
    ctx.fillStyle = '#a9ada3';
    ctx.font = '9px Menlo, monospace';
    ctx.textBaseline = 'middle';
    for (const value of [min, (min + max) / 2, max]) {
      const label = lane === 'pitch' ? (value > 0 ? '+' : '') + value : String(value * 100) + '%';
      ctx.fillText(label, 4, y(value));
    }
    const visible = all.filter(p => p.beat <= end);
    const envelope = [
      {beat: 0, value: curveValue(base(), all, 0)}, ...visible,
      {beat: end, value: curveValue(base(), all, end)},
    ];
    const isVol = lane === 'volume';
    ctx.beginPath();
    envelope.forEach((p, i) => i ? ctx.lineTo(x(p.beat), y(p.value)) : ctx.moveTo(x(p.beat), y(p.value)));
    ctx.lineWidth = 1.7;
    ctx.strokeStyle = isVol ? '#e9c97b' : '#f04a36';
    ctx.setLineDash(all.length ? [] : [4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineTo(x(end), height);
    ctx.lineTo(x(0), height);
    ctx.closePath();
    ctx.fillStyle = isVol ? '#e9c97b1c' : '#eb362018';
    ctx.fill();
    for (const point of visible) {
      ctx.beginPath();
      ctx.arc(x(point.beat), y(point.value), point === selected ? 4.5 : 3.5, 0, 2 * Math.PI);
      ctx.fillStyle = point === selected ? (isVol ? '#fff3cc' : '#ffd4cc') : (isVol ? '#e9c97b' : '#eb4b36');
      ctx.fill();
      ctx.strokeStyle = isVol ? '#2d2410' : '#2a1412';
      ctx.stroke();
    }
  }

  function showPlayhead(beat) {
    if (!track) return;
    lastBeat = clamp(beat || 0, 0, endBeat());
    if ($('effects-panel').hidden) return;
    const clock = transport();
    const running = clock.playing || clock.auditioning;
    const fraction = lastBeat / endBeat();
    playhead.hidden = !running;
    playhead.style.left = 'calc(' + fraction * 100 + '% + ' + ((1 - fraction) * LEFT - fraction * INSET) + 'px)';
    const value = running ? curveValue(base(), points(), lastBeat) : base();
    const readout = running ? display(knobInUse?.dataset.fx === lane ? Number(knobInUse.value) / spec().scale : value) : '';
    if ($('fx-current').textContent !== readout) $('fx-current').textContent = readout;
    for (const input of lanes) {
      if (knobInUse === input) continue;
      const key = input.dataset.fx, initial = track.fx?.[key] ?? defaultForLane(key);
      const amount = running ? curveValue(initial, track.fx?.automation?.[key] ?? [], lastBeat) : initial;
      const step = ranges[key].step;
      const shown = round(Math.round(amount * ranges[key].scale / step) * step);
      if (Number(input.value) !== shown || !input.hasAttribute('aria-valuetext')) paintKnob(input, shown);
    }
  }

  function render() {
    const next = activeTrack();
    if (track !== next) {
      track = next;
      selected = null;
      armed = false;
      knobInUse = null;
      drag = null;
      error('');
    }
    if (!track) return;
    const {name, min, max, scale} = spec();
    const all = points();
    if (!all.includes(selected)) selected = all[0];
    for (const input of lanes) {
      const key = input.dataset.fx;
      const def = defaultForLane(key);
      const field = input.closest('label');
      const hasVal = Math.abs((track.fx?.[key] ?? def) - def) > 1e-4;
      const hasAuto = Boolean(track.fx?.automation?.[key]?.length);
      field.classList.toggle('is-current', key === lane);
      field.classList.toggle('is-active', hasVal);
      field.classList.toggle('has-curve', hasAuto);
    }
    const fxBadge = $('effects-badge');
    if (fxBadge) {
      const activeCount = lanes.filter(input => {
        const key = input.dataset.fx, def = defaultForLane(key);
        return Math.abs((track.fx?.[key] ?? def) - def) > 1e-4 || Boolean(track.fx?.automation?.[key]?.length);
      }).length;
      fxBadge.textContent = String(activeCount);
      fxBadge.hidden = !activeCount;
    }
    $('fx-curve-title').textContent = 'Automation · ' + name;
    $('fx-write').setAttribute('aria-pressed', String(armed));
    $('fx-cloud-settings').hidden = lane !== 'cloud';
    const cloudSizeMs = Math.round((track.fx?.cloudSize ?? 0.14) * 1000);
    const cloudDensity = Math.round(track.fx?.cloudDensity ?? 20);
    const cloudSprayPct = Math.round((track.fx?.cloudSpray ?? 0.35) * 100);
    const cloudJitter = round(track.fx?.cloudJitter ?? 0);
    $('fx-cloud-size').value = String(cloudSizeMs);
    $('fx-cloud-size-value').textContent = format.format(cloudSizeMs) + ' ms';
    $('fx-cloud-density').value = String(cloudDensity);
    $('fx-cloud-density-value').textContent = format.format(cloudDensity) + ' gr/s';
    $('fx-cloud-spray').value = String(cloudSprayPct);
    $('fx-cloud-spray-value').textContent = format.format(cloudSprayPct) + ' %';
    $('fx-cloud-jitter').value = String(cloudJitter);
    $('fx-cloud-jitter-value').textContent = format.format(cloudJitter) + ' dt';
    $('fx-resonator-settings').hidden = lane !== 'resonator';
    $('fx-resonator-root').value = track.fx?.resonatorRoot ?? 'D';
    $('fx-resonator-chord').value = track.fx?.resonatorChord ?? 'minor';
    $('fx-delay-settings').hidden = lane !== 'delay';
    $('fx-delay-beats').value = String(track.fx?.delayBeats ?? 0.75);
    const feedback = Math.round((track.fx?.feedback ?? 0.35) * 100);
    if (knobInUse !== $('fx-feedback')) paintKnob($('fx-feedback'), feedback);
    const after = all.filter(point => point.beat > endBeat()).length;
    $('fx-end').textContent = 'Fin · ' + format.format(projectBars()) + (projectBars() === 1 ? ' mesure' : ' mesures') +
      (after ? ' · ' + after + (after === 1 ? ' point après la fin' : ' points après la fin') : '');
    $('fx-arch').hidden = lane !== 'pitch' || all.length > 0;
    $('fx-clear').hidden = !all.length;
    $('fx-empty').hidden = Boolean(all.length);
    $('fx-add').disabled = all.length >= LIMIT;
    pointControls.forEach(control => { control.hidden = !selected; });
    if (selected) {
      if ($('fx-point').options.length !== all.length) {
        $('fx-point').replaceChildren(...all.map((_, index) => new Option(String(index + 1) + ' / ' + all.length, index)));
      }
      $('fx-point').value = String(all.indexOf(selected));
      $('fx-measure').value = String(Math.floor(selected.beat / 4) + 1);
      $('fx-beat').value = String(round(selected.beat % 4 + 1));
      $('fx-measure').max = String(Math.max(257, Math.ceil(projectBars()) + 1));
      $('fx-point-label').textContent = lane === 'pitch' ? 'Demi-tons' : lane === 'volume' ? 'Volume (%)' : 'Quantité (%)';
      $('fx-value').min = min * scale;
      $('fx-value').max = max * scale;
      $('fx-value').value = asDisplay(selected.value);
    }
    draw();
    showPlayhead(lastBeat);
  }

  function edited(gesture) {
    onEdit(track, gesture);
    render();
  }
  function changePoints(list, point, gesture) {
    track.fx ??= {};
    track.fx.automation ??= {};
    if (list.length) track.fx.automation[lane] = list.sort((a, b) => a.beat - b.beat);
    else delete track.fx.automation[lane];
    selected = point;
    error('');
    edited(gesture);
  }
  function setPoint(beat, value, gesture, moving) {
    const list = [...points()];
    const existing = list.find(p => p.beat === beat);
    if (existing && moving && existing !== moving) {
      error('Ce temps contient déjà un point.');
      return false;
    }
    const point = moving || existing || {beat, value};
    if (!list.includes(point)) {
      if (list.length >= LIMIT) { error('Limite de 128 points atteinte sur cette courbe.'); return false; }
      list.push(point);
    }
    Object.assign(point, {beat, value});
    changePoints(list, point, gesture);
    return true;
  }

  $('fx-write').onclick = () => { armed = !armed; error(''); render(); };
  function selectLane(next) {
    if (lane === next) return;
    lane = next;
    selected = null;
    drag = null;
    error('');
    render();
  }
  for (const input of [...lanes, $('fx-feedback')]) {
    const dial = input.parentElement;
    let gesture, pointer, lastY, accumulated, previewTrack, keyHeld;
    const selectInput = () => selectLane(input.dataset.fx ?? 'delay');
    input.onfocus = selectInput;
    dial.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary || pointer !== undefined) return;
      // Keep the native range keyboard controls while replacing its positional mouse gesture.
      event.preventDefault();
      input.focus({preventScroll: true});
      selectInput();
      pointer = event.pointerId;
      lastY = event.clientY;
      accumulated = Number(input.value);
      knobInUse = input;
      dial.setPointerCapture(pointer);
    };
    dial.ondblclick = () => {
      if (!track) return;
      selectInput();
      const resetVal = input.dataset.fx ? (input.dataset.fx === 'volume' ? 100 : 0) : 35;
      input.value = String(resetVal);
      input.dispatchEvent(new Event('input', {bubbles: true}));
      release();
    };
    dial.onpointermove = event => {
      if (event.pointerId !== pointer || knobInUse !== input) return;
      const min = Number(input.min), max = Number(input.max);
      const speed = (max - min) / (event.shiftKey ? 1500 : 150);
      accumulated = clamp(accumulated + (lastY - event.clientY) * speed, min, max);
      lastY = event.clientY;
      const previous = input.value;
      input.value = accumulated;
      if (input.value !== previous) input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    function release() {
      const captured = pointer;
      pointer = undefined;
      if (captured !== undefined && dial.hasPointerCapture(captured)) dial.releasePointerCapture(captured);
      if (knobInUse === input) knobInUse = null;
      gesture = null;
      keyHeld = false;
      if (previewTrack) {
        onPreview(previewTrack);
        previewTrack = null;
        showPlayhead(transport().beat);
      }
    }
    dial.onpointerup = dial.onpointercancel = dial.onlostpointercapture = event => {
      if (event.pointerId === pointer) release();
    };
    input.onkeydown = event => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
        keyHeld = event.key;
        knobInUse = input;
      }
    };
    input.oninput = () => {
      if (!track) return;
      const value = Number(input.value);
      selectInput();
      const first = !gesture;
      gesture ??= 'fx-knob-' + ++serial;
      const clock = transport();
      if (input.dataset.fx && (clock.playing || clock.auditioning) && !(armed && clock.playing) && points().length) {
        previewTrack = track;
        onPreview(previewTrackAt(track, lane, value / spec().scale));
      } else if (input.dataset.fx && armed && clock.playing) {
        const beat = clamp(Math.round(clock.beat * 4) / 4, 0, endBeat());
        const write = writeCurvePoint(base(), points(), beat, value / spec().scale, first);
        if (!write) {
          if (first) gesture = null;
          error('Limite de 128 points atteinte sur cette courbe.');
          paintKnob(input, asDisplay(curveValue(base(), points(), beat)));
          return;
        }
        changePoints(write.list, write.point, gesture);
      } else {
        track.fx ??= {};
        if (input.dataset.fx) track.fx[lane] = value / spec().scale;
        else track.fx.feedback = value / 100;
        edited(gesture);
      }
      paintKnob(input, value);
    };
    input.onblur = release;
    input.onkeyup = event => { if (keyHeld === event.key) release(); };
    input.onchange = () => { if (!keyHeld && pointer === undefined) release(); };
  }
  $('fx-delay-beats').onchange = () => {
    track.fx ??= {};
    track.fx.delayBeats = Number($('fx-delay-beats').value);
    edited();
  };
  const CLOUD_PRESETS = {
    brume: {cloudSize: 0.28, cloudDensity: 32, cloudSpray: 0.4, cloudJitter: 0.4},
    nappe: {cloudSize: 0.42, cloudDensity: 26, cloudSpray: 0.22, cloudJitter: 0.15},
    eclats: {cloudSize: 0.04, cloudDensity: 30, cloudSpray: 0.75, cloudJitter: 4.5},
  };
  for (const button of document.querySelectorAll('[data-cloud-preset]')) {
    button.onclick = () => {
      if (!track) return;
      const preset = CLOUD_PRESETS[button.dataset.cloudPreset];
      if (!preset) return;
      track.fx ??= {};
      Object.assign(track.fx, preset);
      if (!(track.fx.cloud > 0) && !track.fx.automation?.cloud?.length) {
        track.fx.cloud = 0.5;
        paintKnob($('fx-cloud'), 50);
      }
      edited('fx-cloud-preset-' + ++serial);
    };
  }
  for (const [id, key, scale] of [
    ['fx-cloud-size', 'cloudSize', 1000],
    ['fx-cloud-density', 'cloudDensity', 1],
    ['fx-cloud-spray', 'cloudSpray', 100],
    ['fx-cloud-jitter', 'cloudJitter', 1],
  ]) {
    const slider = $(id);
    let sliderGesture;
    slider.onpointerdown = () => { sliderGesture = 'fx-cloud-' + ++serial; sliderInUse = true; };
    slider.onpointerup = slider.onpointercancel = slider.onblur = slider.onchange = () => { sliderGesture = null; sliderInUse = false; };
    slider.oninput = () => {
      if (!track) return;
      sliderGesture ??= 'fx-cloud-' + ++serial;
      track.fx ??= {};
      track.fx[key] = round(Number(slider.value) / scale);
      edited(sliderGesture);
    };
  }
  for (const [id, key] of [['fx-resonator-root', 'resonatorRoot'], ['fx-resonator-chord', 'resonatorChord']]) {
    $(id).onchange = () => {
      track.fx ??= {};
      track.fx[key] = $(id).value;
      edited();
    };
  }
  $('fx-arch').onclick = () => {
    const end = endBeat();
    const arch = [{beat: 0, value: 0}, {beat: end / 2, value: 7}, {beat: end, value: 0}];
    changePoints(arch, arch[1]);
  };
  for (const button of document.querySelectorAll('[data-volume-preset]')) {
    button.onclick = () => {
      if (!track) return;
      selectLane('volume');
      const end = endBeat();
      const span = round(Math.min(16, Math.max(2, end * 0.25)));
      const kind = button.dataset.volumePreset;
      let pts;
      if (kind === 'fade-in') {
        pts = [{beat: 0, value: 0}, {beat: Math.min(end, span), value: 1}];
      } else if (kind === 'fade-out') {
        const startFade = round(Math.max(0, end - span));
        pts = startFade > 0
          ? [{beat: 0, value: 1}, {beat: startFade, value: 1}, {beat: end, value: 0}]
          : [{beat: 0, value: 1}, {beat: end, value: 0}];
      } else if (kind === 'swell') {
        const rise = round(Math.max(1, end * 0.2));
        const fall = round(Math.min(end - 1, end * 0.8));
        pts = fall > rise
          ? [{beat: 0, value: 0}, {beat: rise, value: 1}, {beat: fall, value: 1}, {beat: end, value: 0}]
          : [{beat: 0, value: 0}, {beat: round(end / 2), value: 1}, {beat: end, value: 0}];
      }
      if (pts) changePoints(pts, pts[pts.length - 1], 'fx-vol-preset-' + ++serial);
    };
  }
  $('fx-clear').onclick = () => { changePoints([], null); };
  $('fx-remove').onclick = () => {
    const list = points().filter(p => p !== selected);
    changePoints(list, list[0]);
  };
  $('fx-point').onchange = () => { selectPoint(points()[Number($('fx-point').value)]); error(''); render(); };
  $('fx-add').onclick = () => {
    const all = points(), end = endBeat();
    const occupied = new Set(all.map(p => p.beat));
    let beat = clamp(Math.round(lastBeat * 4) / 4, 0, end);
    if (occupied.has(beat)) {
      const anchors = [...new Set([0, ...all.filter(p => p.beat <= end).map(p => p.beat), end])];
      let gap = 0;
      for (let i = 1; i < anchors.length; i++) {
        if (anchors[i] - anchors[i - 1] > gap) {
          gap = anchors[i] - anchors[i - 1];
          beat = round((anchors[i] + anchors[i - 1]) / 2);
        }
      }
    }
    setPoint(beat, round(curveValue(base(), all, beat)));
  };
  for (const id of ['fx-measure', 'fx-beat', 'fx-value']) $(id).onchange = () => {
    if (!selected) return;
    const measure = $('fx-measure').valueAsNumber, tick = $('fx-beat').valueAsNumber;
    const value = $('fx-value').valueAsNumber / spec().scale;
    const beat = round((measure - 1) * 4 + tick - 1);
    if (!Number.isInteger(measure) || measure < 1 || !Number.isFinite(tick) || tick < 1 || tick >= 5 || beat > 1024 ||
        !Number.isFinite(value) || value < spec().min || value > spec().max) {
      error('Vérifie la mesure, le temps et la valeur du point.');
      return;
    }
    setPoint(beat, round(value), undefined, selected);
  };

  function cursor(event) {
    const rect = curve.getBoundingClientRect(), {min, max, scale, step} = spec();
    const x = event.clientX - rect.left - LEFT, y = event.clientY - rect.top - INSET;
    const width = rect.width - LEFT - INSET, height = rect.height - 2 * INSET;
    const beat = clamp(Math.round(x / width * endBeat() * 4) / 4, 0, endBeat());
    const value = round(clamp(Math.round((max - y / height * (max - min)) * scale / step) * step / scale, min, max));
    let hit, nearest = 13;
    for (const p of points()) {
      if (p.beat > endBeat()) continue;
      const distance = Math.hypot(x - p.beat / endBeat() * width, y - (max - p.value) / (max - min) * height);
      if (distance < nearest) { hit = p; nearest = distance; }
    }
    return {beat, value, hit};
  }
  curve.onpointerdown = event => {
    if (event.button !== 0 || !track || !event.isPrimary) return;
    const {beat, value, hit} = cursor(event);
    const gesture = 'fx-point-' + ++serial;
    if (hit) { selectPoint(hit); error(''); render(); }
    else if (!setPoint(beat, value, gesture)) return;
    curve.setPointerCapture(event.pointerId);
    drag = {gesture, original: selected};
  };
  curve.onpointermove = event => {
    if (!drag || !curve.hasPointerCapture(event.pointerId)) return;
    const {beat, value} = cursor(event);
    if (beat !== drag.original.beat || value !== drag.original.value) setPoint(beat, value, drag.gesture, drag.original);
  };
  curve.onlostpointercapture = () => { drag = null; };
  new ResizeObserver(() => { draw(); showPlayhead(lastBeat); }).observe(curve);
  render.playhead = showPlayhead;
  render.selectLane = selectLane;
  render.busy = () => Boolean(drag || knobInUse || sliderInUse || $('effects-panel').contains(document.activeElement) && document.activeElement.matches('input[type=number]:focus'));
  return render;
}
