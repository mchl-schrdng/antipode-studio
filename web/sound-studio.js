import {parsePitchInput} from './recipes.js';

const $ = id => document.getElementById(id);
const fmtNum = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const fmtHzNum = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

const KEYS = [
  { note: 'C', sharp: false, offset: 0 },
  { note: 'C#', sharp: true, offset: 1 },
  { note: 'D', sharp: false, offset: 2 },
  { note: 'D#', sharp: true, offset: 3 },
  { note: 'E', sharp: false, offset: 4 },
  { note: 'F', sharp: false, offset: 5 },
  { note: 'F#', sharp: true, offset: 6 },
  { note: 'G', sharp: false, offset: 7 },
  { note: 'G#', sharp: true, offset: 8 },
  { note: 'A', sharp: false, offset: 9 },
  { note: 'A#', sharp: true, offset: 10 },
  { note: 'B', sharp: false, offset: 11 },
  { note: 'C', sharp: false, offset: 12, nextOctave: true },
];

function fmtHz(hz) {
  if (!hz) return '0 Hz';
  return hz >= 1000 ? fmtHzNum.format(hz / 1000) + ' kHz' : Math.round(hz) + ' Hz';
}

function fmtCentroid(hz) {
  if (hz == null) return 'Silence';
  const label = hz < 250 ? 'Dark' : hz <= 1500 ? 'Warm' : 'Bright';
  return `${fmtHz(hz)} · ${label}`;
}

function fmtStereo(balance) {
  if (balance == null) return '—';
  if (Math.abs(balance) < 0.025) return 'Center';
  return `${Math.round(Math.abs(balance) * 100)}% ${balance < 0 ? 'L' : 'R'}`;
}

export function buildTemplates(barSec) {
  const oneBar = Math.min(30, Math.round(barSec * 1000) / 1000);
  const twoBars = Math.min(30, Math.round(barSec * 2 * 1000) / 1000);
  const fourBars = Math.min(30, Math.round(barSec * 4 * 1000) / 1000);
  const beat = barSec / 4;
  const templates = [
    {
      id: 'deep-kick',
      title: 'Deep Kick + Sub',
      desc: 'Dry four-on-the-floor kick with a low rumble',
      loopBars: 1,
      recipe: {
        duration: oneBar,
        seed: 17,
        peak_db: -3,
        layers: [
          { preset: 'kick', frequency: 92, start: 0, duration: Math.min(0.38, beat * 0.9), level_db: -3 },
          { preset: 'kick', frequency: 88, start: Math.round(beat * 1000) / 1000, duration: Math.min(0.36, beat * 0.9), level_db: -4 },
          { preset: 'kick', frequency: 92, start: Math.round(beat * 2 * 1000) / 1000, duration: Math.min(0.38, beat * 0.9), level_db: -3 },
          { preset: 'kick', frequency: 85, start: Math.round(beat * 3 * 1000) / 1000, duration: Math.min(0.36, beat * 0.9), level_db: -4 },
          { preset: 'drone', note: 'D1', start: 0, duration: oneBar, level_db: -15, highpass_hz: 30, lowpass_hz: 115, fade_in: 0.08, fade_out: 0.12 },
        ],
        effects: { highpass_hz: 28, lowpass_hz: 1800, drive: 1.1 },
      },
    },
    {
      id: 'dark-pad',
      title: 'Dark Pad in D Minor',
      desc: 'Drone, stereo pad and distant choir',
      loopBars: 4,
      recipe: {
        duration: fourBars,
        seed: 43,
        peak_db: -5,
        layers: [
          { preset: 'drone', note: 'D2', start: 0, duration: fourBars, level_db: -12, fade_in: 0.6, fade_out: 1.1, lowpass_hz: 1200 },
          { preset: 'pad', note: 'A2', start: 0, duration: fourBars, level_db: -17, pan: -0.4, pan_end: 0.35, fade_in: 1.0, fade_out: 1.4 },
          { preset: 'choir', note: 'F3', start: Math.round(fourBars * 0.2 * 1000) / 1000, duration: Math.round(fourBars * 0.7 * 1000) / 1000, level_db: -21, pan: 0.3, pan_end: -0.25, fade_in: 1.0, fade_out: 1.2 },
        ],
        effects: { highpass_hz: 45, lowpass_hz: 4200, reverb_mix: 0.28, reverb_seconds: 2.2 },
      },
    },
    {
      id: 'glass-arp',
      title: 'Glass & Pluck',
      desc: 'Glassy plucks with stereo movement and echo',
      loopBars: 2,
      recipe: {
        duration: twoBars,
        seed: 71,
        peak_db: -4,
        layers: [
          { preset: 'glass', note: 'D5', start: 0, duration: Math.min(twoBars, 1.8), level_db: -13, pan: -0.35, pan_end: 0.2 },
          { preset: 'pluck', note: 'A4', start: Math.round(twoBars * 0.25 * 1000) / 1000, duration: Math.min(twoBars * 0.7, 1.4), level_db: -16, pan: 0.35 },
          { preset: 'glass', note: 'F5', start: Math.round(twoBars * 0.5 * 1000) / 1000, duration: Math.min(twoBars * 0.5, 1.5), level_db: -15, pan: -0.2 },
          { preset: 'pluck', note: 'C5', start: Math.round(twoBars * 0.75 * 1000) / 1000, duration: Math.min(twoBars * 0.25, 1.1), level_db: -18, pan: 0.25 },
        ],
        effects: { highpass_hz: 220, lowpass_hz: 6800, delay_mix: 0.24, delay_seconds: Math.min(2, Math.round(beat * 0.75 * 1000) / 1000), delay_feedback: 0.42, reverb_mix: 0.25, reverb_seconds: 1.8 },
      },
    },
    {
      id: 'top-perc',
      title: 'Industrial Percussion',
      desc: 'Wood, metal and air above 1.2 kHz',
      loopBars: 1,
      recipe: {
        duration: oneBar,
        seed: 108,
        peak_db: -4,
        layers: [
          { preset: 'noise', start: Math.round(beat * 0.5 * 1000) / 1000, duration: 0.08, level_db: -11, highpass_hz: 4200, lowpass_hz: 14000, fade_out: 0.06, pan: -0.2 },
          { preset: 'wood', note: 'D4', start: Math.round(beat * 1.5 * 1000) / 1000, duration: 0.14, level_db: -14, pan: 0.3 },
          { preset: 'noise', start: Math.round(beat * 2.5 * 1000) / 1000, duration: 0.09, level_db: -10, highpass_hz: 4500, lowpass_hz: 15000, fade_out: 0.07, pan: 0.22 },
          { preset: 'metal', frequency: 420, start: Math.round(beat * 3.5 * 1000) / 1000, duration: 0.22, level_db: -18, highpass_hz: 1400, pan: -0.35 },
        ],
        effects: { highpass_hz: 1200, delay_mix: 0.16, delay_seconds: Math.min(2, Math.round(beat * 0.5 * 1000) / 1000), delay_feedback: 0.28 },
      },
    },
    {
      id: 'riser-fx',
      title: 'Tension Riser',
      desc: 'Rising sweep and filtered wind into the downbeat',
      loopBars: 4,
      recipe: {
        duration: fourBars,
        seed: 204,
        peak_db: -3,
        layers: [
          { preset: 'riser', note: 'D2', note_end: 'D5', start: 0, duration: fourBars, level_db: -11, fade_in: 0.4, fade_out: 0.15 },
          { preset: 'wind', frequency: 900, start: 0, duration: fourBars, level_db: -15, pan: -0.45, pan_end: 0.45, fade_in: 0.8, fade_out: 0.2 },
        ],
        effects: { highpass_hz: 120, lowpass_hz: 9500, reverb_mix: 0.32, reverb_seconds: 2.4 },
      },
    },
    {
      id: 'sub-drone',
      title: 'Sub Drone',
      desc: 'Sustained low end with a slow stereo drift',
      loopBars: 4,
      recipe: {
        duration: fourBars,
        seed: 309,
        peak_db: -6,
        layers: [
          { preset: 'drone', note: 'D1', start: 0, duration: fourBars, level_db: -10, fade_in: 0.5, fade_out: 0.8, highpass_hz: 32, lowpass_hz: 420 },
          { preset: 'pulse', note: 'D2', start: 0, duration: fourBars, level_db: -19, pan: -0.25, pan_end: 0.25, fade_in: 0.8, fade_out: 0.9, lowpass_hz: 680 },
        ],
        effects: { highpass_hz: 30, lowpass_hz: 900, drive: 1.25, reverb_mix: 0.18, reverb_seconds: 1.6 },
      },
    },
  ];
  // Rounded starts and fixed-length hits can cross the last beat at high tempos.
  for (const {recipe} of templates) {
    for (const layer of recipe.layers) layer.duration = Math.min(layer.duration, recipe.duration - (layer.start ?? 0));
  }
  return templates;
}

export function createSoundStudio({
  audio,
  api,
  activeTrack,
  getProject,
  getBarSeconds,
  getLibrary,
  getTrackBuffer,
  recipeEditor,
  addTrack,
  replaceTrackSource,
  refreshLibrary,
  status,
  openDspTab,
}) {
  const analysisCache = new Map();
  let analysisSeq = 0;
  let previewRequest = 0;
  let previewSource = null;
  let previewButton = null;
  let kbOctave = 3;
  let kbAssign = false;

  function stopPreview() {
    previewRequest++;
    if (previewSource) {
      try { previewSource.stop(); } catch {}
      try { previewSource.disconnect(); } catch {}
      previewSource = null;
    }
    if (previewButton) {
      previewButton.setAttribute('aria-pressed', 'false');
      previewButton = null;
    }
  }

  function playAudioBuffer(request, decoded, button = null, playbackRate = 1) {
    if (request !== previewRequest) return;
    stopPreview();
    const src = audio.context.createBufferSource();
    const gain = audio.context.createGain();
    src.buffer = decoded;
    src.playbackRate.value = playbackRate;
    gain.gain.value = 0.72;
    src.connect(gain).connect(audio.liveBus());
    previewSource = src;
    previewButton = button;
    if (button) button.setAttribute('aria-pressed', 'true');
    src.onended = () => {
      if (previewSource === src) {
        previewSource = null;
        if (previewButton) {
          previewButton.setAttribute('aria-pressed', 'false');
          previewButton = null;
        }
      }
      try { src.disconnect(); gain.disconnect(); } catch {}
    };
    src.start();
  }

  // ---- 1. LIVE AUDIO ANALYSIS ----
  function paintAnalysis(data) {
    const strip = $('analysis-strip');
    if (!strip) return;
    if (!data) {
      $('stat-peak').textContent = '—';
      $('stat-rms').textContent = '—';
      $('stat-centroid').textContent = '—';
      $('stat-stereo').textContent = '—';
      $('stat-duration').textContent = '—';
      $('stat-clip').hidden = true;
      strip.dataset.state = 'idle';
      return;
    }
    $('stat-peak').textContent = data.peak_dbfs != null ? `${fmtNum.format(data.peak_dbfs)} dB` : 'Silence';
    $('stat-rms').textContent = data.rms_dbfs != null ? `${fmtNum.format(data.rms_dbfs)} dB` : '—';
    $('stat-centroid').textContent = fmtCentroid(data.spectral_centroid_hz);
    $('stat-stereo').textContent = fmtStereo(data.stereo_balance);
    $('stat-duration').textContent = `${fmtNum.format(data.duration_seconds)} s`;
    const clipping = (data.full_scale_samples ?? 0) > 0;
    $('stat-clip').hidden = !clipping;
    if (clipping) $('stat-clip').textContent = `Clip (${data.full_scale_samples})`;
    strip.dataset.state = clipping ? 'clip' : (data.peak_dbfs != null && data.peak_dbfs > -1.5 ? 'hot' : 'ok');
  }

  async function refreshAnalysis(track) {
    const seq = ++analysisSeq;
    if (!track) { paintAnalysis(null); return; }
    const key = JSON.stringify(track.source);
    if (analysisCache.has(key)) {
      paintAnalysis(analysisCache.get(key));
      return;
    }
    paintAnalysis(null);
    try {
      const data = await api('analyze', track.source);
      if (analysisCache.size > 64) analysisCache.delete(analysisCache.keys().next().value);
      analysisCache.set(key, data);
      if (seq === analysisSeq && activeTrack()?.id === track.id) paintAnalysis(data);
    } catch {
      if (seq === analysisSeq && activeTrack()?.id === track.id) paintAnalysis(null);
    }
  }

  // ---- 2. PLAYABLE MINI-KEYBOARD ----
  function renderKeyboard() {
    const container = $('kb-keys');
    if (!container) return;
    const track = activeTrack();
    const isRecipe = Boolean(recipeEditor.currentRecipe());
    $('kb-octave').textContent = 'Oct ' + kbOctave;
    $('kb-mode').hidden = !isRecipe;
    $('kb-mode').setAttribute('aria-pressed', String(kbAssign));
    $('keyboard-caption').textContent = isRecipe
      ? (kbAssign ? 'Click a key to assign its note to the layer' : 'Play the synth')
      : 'Play the sample chromatically';

    const activeLayer = isRecipe ? recipeEditor.currentRecipe()?.layers?.[recipeEditor.activeLayerIndex()] : null;
    const activeNote = activeLayer?.note?.toUpperCase() ?? '';

    container.replaceChildren();
    for (const key of KEYS) {
      const octave = key.nextOctave ? kbOctave + 1 : kbOctave;
      const noteName = key.note + octave;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kb-key' + (key.sharp ? ' is-sharp' : ' is-white') + (activeNote === noteName.toUpperCase() ? ' is-active' : '');
      btn.dataset.note = noteName;
      btn.title = noteName;
      btn.setAttribute('aria-label', 'Note ' + noteName);
      if (!key.sharp) {
        const label = document.createElement('span');
        label.textContent = key.note === 'C' ? noteName : key.note;
        btn.append(label);
      }
      btn.disabled = !track;
      btn.addEventListener('pointerdown', async event => {
        if (event.button !== 0 || !track) return;
        btn.classList.add('is-pressed');
        setTimeout(() => btn.classList.remove('is-pressed'), 180);
        try {
          await playNote(track, noteName, key.offset + (kbOctave - 4) * 12);
        } catch (error) {
          status(error.message, true);
        }
      });
      container.append(btn);
    }
  }

  async function playNote(track, noteName, semitonesFromC4) {
    const request = ++previewRequest;
    await audio.wake();
    if (request !== previewRequest) return;
    const recipe = recipeEditor.currentRecipe();
    if (recipe) {
      const clone = structuredClone(recipe);
      const layerIdx = recipeEditor.activeLayerIndex();
      const layer = clone.layers?.[layerIdx];
      if (layer && layer.preset !== 'noise') {
        delete layer.frequency;
        layer.note = noteName;
      }
      // Keep audition crisp & snappy (at most 4 seconds for quick musical playing).
      if (clone.duration > 4) {
        clone.duration = 4;
        clone.layers = clone.layers.map(item => {
          const start = Math.min(item.start ?? 0, 3.5);
          return { ...item, start, duration: Math.max(0.05, Math.min(item.duration, 4 - start)) };
        });
      }
      if (kbAssign) {
        recipeEditor.setActiveLayerNote(noteName);
      }
      const buffer = await audio.buffer({ kind: 'recipe', recipe: clone });
      playAudioBuffer(request, buffer);
      return;
    }
    // WAV track: instantaneous chromatic Web Audio sampler playback!
    const buffer = getTrackBuffer(track.id) ?? await audio.buffer(track.source);
    const rate = 2 ** (semitonesFromC4 / 12);
    playAudioBuffer(request, buffer, null, rate);
  }

  $('kb-oct-down').onclick = () => { kbOctave = Math.max(1, kbOctave - 1); renderKeyboard(); };
  $('kb-oct-up').onclick = () => { kbOctave = Math.min(6, kbOctave + 1); renderKeyboard(); };
  $('kb-mode').onclick = () => { kbAssign = !kbAssign; renderKeyboard(); };

  // ---- 3. WAV PROCESS_AUDIO PANEL ----
  function readProcessPayload(track) {
    const normOn = $('proc-norm-on').checked;
    const stretch = Number($('proc-stretch').value) || 1;
    const payload = {
      source: track.source.path,
      stretch,
      stretch_window: Number($('proc-stretch-window').value) || 0.25,
      seed: Math.max(0, Math.min(4294967295, Math.floor(Number($('proc-seed').value) || 0))),
      highpass_hz: Number($('proc-highpass').value),
      lowpass_hz: Number($('proc-lowpass').value),
      spectral_tilt_db: Number($('proc-tilt').value) || 0,
      gain_db: Number($('proc-gain').value),
      fade_in: Number($('proc-fade-in').value) || 0,
      fade_out: Number($('proc-fade-out').value) || 0,
      fade_curve: $('proc-fade-curve').value || 'linear',
      reverse: $('proc-reverse').checked,
      normalize_db: normOn ? Number($('proc-norm-db').value) : null,
    };
    const customName = $('proc-name').value.trim();
    if (customName) payload.name = customName;
    return payload;
  }

  function paintProcessValues() {
    const stretch = Number($('proc-stretch').value) || 1;
    const stretchOn = stretch > 1;
    $('proc-stretch-val').textContent = stretchOn ? `${fmtNum.format(stretch)}×` : 'Off';
    $('proc-stretch-window').disabled = !stretchOn;
    $('proc-seed').disabled = !stretchOn;
    $('proc-seed-rand').disabled = !stretchOn;
    $('proc-stretch-window-val').textContent = `${fmtHzNum.format(Number($('proc-stretch-window').value))} s`;
    $('proc-highpass-val').textContent = fmtHz(Number($('proc-highpass').value));
    $('proc-lowpass-val').textContent = fmtHz(Number($('proc-lowpass').value));
    const tilt = Number($('proc-tilt').value) || 0;
    $('proc-tilt-val').textContent = `${tilt > 0 ? '+' : ''}${fmtNum.format(tilt)} dB`;
    const gain = Number($('proc-gain').value);
    $('proc-gain-val').textContent = `${gain > 0 ? '+' : ''}${fmtNum.format(gain)} dB`;
    const normOn = $('proc-norm-on').checked;
    $('proc-norm-db').disabled = !normOn;
    $('proc-norm-val').textContent = normOn ? `${fmtNum.format(Number($('proc-norm-db').value))} dBFS` : 'Off';
  }

  function resetProcessForm() {
    $('proc-stretch').value = '1';
    $('proc-stretch-window').value = '0.25';
    $('proc-seed').value = '0';
    $('proc-highpass').value = '0';
    $('proc-lowpass').value = '20000';
    $('proc-tilt').value = '0';
    $('proc-gain').value = '0';
    $('proc-fade-in').value = '0';
    $('proc-fade-out').value = '0';
    $('proc-fade-curve').value = 'linear';
    $('proc-norm-on').checked = false;
    $('proc-norm-db').value = '-3';
    $('proc-reverse').checked = false;
    $('proc-name').value = '';
    $('proc-error').textContent = '';
    paintProcessValues();
  }

  for (const id of ['proc-stretch', 'proc-stretch-window', 'proc-highpass', 'proc-lowpass', 'proc-tilt', 'proc-gain', 'proc-norm-db']) {
    $(id).addEventListener('input', paintProcessValues);
    $(id).addEventListener('dblclick', () => {
      $(id).value = $(id).dataset.default;
      paintProcessValues();
    });
  }
  $('proc-seed-rand').onclick = () => {
    $('proc-seed').value = String(Math.floor(Math.random() * 999999) + 1);
  };
  $('proc-norm-on').addEventListener('change', paintProcessValues);
  $('proc-reset').onclick = resetProcessForm;

  function setProcessBusy(busy) {
    for (const id of ['proc-preview', 'proc-apply', 'proc-new-track', 'proc-reset']) $(id).disabled = busy;
  }

  $('proc-preview').onclick = async () => {
    if (previewButton === $('proc-preview')) { stopPreview(); return; }
    const track = activeTrack();
    if (track?.source.kind !== 'wav') return;
    $('proc-error').textContent = '';
    setProcessBusy(true);
    const request = ++previewRequest;
    try {
      const payload = readProcessPayload(track);
      delete payload.name;
      await audio.wake();
      if (request !== previewRequest) return;
      status('Rendering preview…');
      const response = await fetch('/api/process-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Could not render the preview.');
      }
      if (request !== previewRequest) return;
      const decoded = await audio.context.decodeAudioData(await response.arrayBuffer());
      if (request !== previewRequest) return;
      playAudioBuffer(request, decoded, $('proc-preview'));
      status('Previewing processed audio');
    } catch (error) {
      $('proc-error').textContent = error.message;
      status(error.message, true);
    } finally {
      setProcessBusy(false);
    }
  };

  async function applyProcess(asNewTrack) {
    const track = activeTrack();
    if (track?.source.kind !== 'wav') return;
    $('proc-error').textContent = '';
    stopPreview();
    setProcessBusy(true);
    try {
      status('Processing WAV…');
      const source = track.source;
      const result = await api('process-apply', readProcessPayload(track));
      await refreshLibrary(false, false);
      if (!getProject()?.tracks.includes(track) || track.source !== source) {
        status('Project or source changed · WAV saved to the library · ' + result.path);
        return;
      }
      const nextSource = { kind: 'wav', path: result.path };
      if (asNewTrack) {
        addTrack(result.name, nextSource);
        status('Track created · ' + result.path);
      } else {
        await replaceTrackSource(track, nextSource);
        status('Processed WAV applied · ' + result.path);
      }
      resetProcessForm();
    } catch (error) {
      $('proc-error').textContent = error.message;
      status(error.message, true);
    } finally {
      setProcessBusy(false);
    }
  }

  $('proc-apply').onclick = () => applyProcess(false);
  $('proc-new-track').onclick = () => applyProcess(true);

  const WAV_PRESETS = {
    sub:           { stretch: 1, win: 0.25, tilt: 0,  highpass: 28,  lowpass: 180,   gain: 0, norm: true,  normDb: -3, fadeIn: 0,    fadeOut: 0,    curve: 'linear',      reverse: false },
    velvet:        { stretch: 1, win: 0.25, tilt: -3, highpass: 40,  lowpass: 2200,  gain: 0, norm: true,  normDb: -3, fadeIn: 0,    fadeOut: 0,    curve: 'linear',      reverse: false },
    air:           { stretch: 1, win: 0.25, tilt: 3,  highpass: 280, lowpass: 12000, gain: 0, norm: true,  normDb: -3, fadeIn: 0,    fadeOut: 0,    curve: 'linear',      reverse: false },
    reverse:       { stretch: 1, win: 0.25, tilt: 0,  highpass: 0,   lowpass: 20000, gain: 0, norm: false, normDb: -3, fadeIn: 0.08, fadeOut: 0.15, curve: 'cosine',      reverse: true },
    paulstretch:   { stretch: 4, win: 0.35, tilt: -3, highpass: 60,  lowpass: 8000,  gain: 0, norm: true,  normDb: -3, fadeIn: 1.5,  fadeOut: 2.0,  curve: 'exponential', reverse: false },
    halo:          { stretch: 8, win: 0.60, tilt: -5, highpass: 70,  lowpass: 5500,  gain: 0, norm: true,  normDb: -4, fadeIn: 2.5,  fadeOut: 3.0,  curve: 'exponential', reverse: false },
    'slow-attack': { stretch: 1, win: 0.25, tilt: -2, highpass: 40,  lowpass: 12000, gain: 0, norm: true,  normDb: -3, fadeIn: 2.0,  fadeOut: 2.0,  curve: 'exponential', reverse: false },
  };
  for (const btn of document.querySelectorAll('[data-wav-preset]')) {
    btn.onclick = () => {
      const p = WAV_PRESETS[btn.dataset.wavPreset];
      if (!p) return;
      const track = activeTrack();
      const buf = track ? getTrackBuffer(track.id) : null;
      let stretch = p.stretch;
      if (buf && buf.duration * stretch > 295) {
        stretch = Math.max(1, Math.floor((295 / buf.duration) * 2) / 2);
      }
      let fadeIn = p.fadeIn, fadeOut = p.fadeOut;
      if (buf && fadeIn + fadeOut > buf.duration * stretch * 0.9) {
        const ratio = (buf.duration * stretch * 0.85) / (fadeIn + fadeOut);
        fadeIn = Math.round(fadeIn * ratio * 100) / 100;
        fadeOut = Math.round(fadeOut * ratio * 100) / 100;
      }
      $('proc-stretch').value = String(stretch);
      $('proc-stretch-window').value = String(p.win);
      $('proc-tilt').value = String(p.tilt);
      $('proc-highpass').value = String(p.highpass);
      $('proc-lowpass').value = String(p.lowpass);
      $('proc-gain').value = String(p.gain);
      $('proc-norm-on').checked = p.norm;
      $('proc-norm-db').disabled = !p.norm;
      $('proc-norm-db').value = String(p.normDb);
      $('proc-fade-in').value = String(fadeIn);
      $('proc-fade-out').value = String(fadeOut);
      $('proc-fade-curve').value = p.curve;
      $('proc-reverse').checked = p.reverse;
      paintProcessValues();
    };
  }

  // ---- 4. NEW SOUND CREATOR DIALOG ----
  const creatorDialog = $('creator-dialog');
  let creation = 0;

  function buildCustomRecipe() {
    const preset = $('creator-preset').value;
    const bars = Number($('creator-bars').value) || 2;
    const duration = Math.min(30, Math.max(0.05, Math.round(getBarSeconds() * bars * 1000) / 1000));
    const layer = { preset, duration, level_db: -8, ...parsePitchInput($('creator-note').value) };
    const effects = {};
    const drive = Number($('creator-drive').value);
    const reverb = Number($('creator-reverb').value);
    const delay = Number($('creator-delay').value);
    const lowpass = Number($('creator-lowpass').value);
    if (drive > 1.01) effects.drive = drive;
    if (reverb > 0.005) { effects.reverb_mix = reverb; effects.reverb_seconds = 1.9; }
    if (delay > 0.005) {
      effects.delay_mix = delay;
      effects.delay_seconds = Math.min(2, Math.round((getBarSeconds() / 4) * 0.75 * 1000) / 1000);
      effects.delay_feedback = 0.35;
    }
    if (lowpass < 20000) effects.lowpass_hz = lowpass;
    return {
      title: $('creator-name').value.trim() || preset,
      loopBars: bars,
      recipe: {
        duration,
        seed: Math.floor(Math.random() * 999999) + 1,
        peak_db: -4,
        layers: [layer],
        ...(Object.keys(effects).length ? { effects } : {}),
      },
    };
  }

  function paintCreatorSliders() {
    $('creator-drive-val').textContent = fmtNum.format(Number($('creator-drive').value)) + '×';
    $('creator-reverb-val').textContent = Math.round(Number($('creator-reverb').value) * 100) + '%';
    $('creator-delay-val').textContent = Math.round(Number($('creator-delay').value) * 100) + '%';
    $('creator-lowpass-val').textContent = fmtHz(Number($('creator-lowpass').value));
    const details = getLibrary()?.presetDetails ?? {};
    $('creator-preset-desc').textContent = details[$('creator-preset').value] ?? '';
  }

  function populateCreator() {
    const lib = getLibrary();
    const presets = lib?.presets ?? [];
    const currentVal = $('creator-preset').value;
    $('creator-preset').replaceChildren(...presets.map(p => new Option(p, p)));
    $('creator-preset').value = presets.includes(currentVal) ? currentVal : (presets.includes('pad') ? 'pad' : presets[0] ?? '');
    paintCreatorSliders();

    // Templates
    const templates = buildTemplates(getBarSeconds());
    const grid = $('creator-templates');
    grid.replaceChildren();
    for (const tpl of templates) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'template-card';
      const title = document.createElement('strong');
      title.textContent = tpl.title;
      const desc = document.createElement('span');
      desc.textContent = tpl.desc;
      card.append(title, desc);
      card.onclick = () => createTrack(tpl);
      grid.append(card);
    }
  }

  function openCreator() {
    populateCreator();
    $('creator-error').textContent = '';
    creatorDialog.showModal();
  }

  $('open-creator').onclick = () => openCreator();
  $('creator-close').onclick = () => creatorDialog.close();
  creatorDialog.addEventListener('close', () => {
    creation++;
    stopPreview();
  });

  for (const id of ['creator-drive', 'creator-reverb', 'creator-delay', 'creator-lowpass']) {
    $(id).addEventListener('input', paintCreatorSliders);
  }
  $('creator-preset').addEventListener('change', () => {
    paintCreatorSliders();
    const p = $('creator-preset').value;
    if ($('creator-name').value === 'New synth' || getLibrary()?.presets?.includes($('creator-name').value.toLowerCase())) {
      $('creator-name').value = p[0].toUpperCase() + p.slice(1);
    }
  });

  $('creator-audition').onclick = async () => {
    if (previewButton === $('creator-audition')) { stopPreview(); return; }
    $('creator-error').textContent = '';
    const request = ++previewRequest;
    $('creator-audition').disabled = true;
    try {
      const { recipe } = buildCustomRecipe();
      await audio.wake();
      const buffer = await audio.buffer({ kind: 'recipe', recipe });
      playAudioBuffer(request, buffer, $('creator-audition'));
    } catch (error) {
      $('creator-error').textContent = error.message;
    } finally {
      $('creator-audition').disabled = false;
    }
  };

  async function createTrack(template) {
    const request = ++creation;
    $('creator-error').textContent = '';
    try {
      const { title, recipe, loopBars } = template ?? buildCustomRecipe();
      const source = { kind: 'recipe', recipe };
      // A recipe refused by the engine would also block subsequent project saves.
      await audio.buffer(source);
      if (request !== creation || !creatorDialog.open) return;
      addTrack(title, source, loopBars);
      creatorDialog.close();
      openDspTab();
    } catch (error) {
      if (request === creation) $('creator-error').textContent = error.message;
    }
  }
  $('creator-add').onclick = () => createTrack();

  paintProcessValues();

  return {
    syncTrack(track) {
      stopPreview();
      resetProcessForm();
      renderKeyboard();
      void refreshAnalysis(track);
    },
    renderKeyboard,
    invalidateAnalysis(source) {
      analysisCache.delete(JSON.stringify(source));
    },
    stopPreview,
  };
}
