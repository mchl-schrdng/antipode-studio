const $ = id => document.getElementById(id);
const fmtNum = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const fmtHzNum = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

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

const GUITAR_TEMPLATES = {
  chug: {
    name: 'Drop C Heavy',
    tone: 'heavy',
    tuning: 'drop C',
    gain: 7.5,
    feel: 0.72,
    body: 0.35,
    bars: [
      'm0! m0 . m0 m0! . p3 - m0! m0 . m0 p5 - p3 .',
      'm0! m0 . m0 m0! . p3 - m0! m0 p6 - p5 - p3 .',
    ],
  },
  groove: {
    name: 'Groove Palm-Mute',
    tone: 'heavy',
    tuning: 'drop D',
    gain: 7,
    feel: 0.8,
    body: 0.25,
    bars: [
      'm0! . m0? m0 p0! . x . m0! m0? p3 - . m0? h5 .',
      'm0! . m0? m0 p5! . p3 - m0! . m0? x n7@2>10 - - .',
    ],
  },
  arpeggio: {
    name: 'Arpège Clean',
    tone: 'clean',
    tuning: 'standard E',
    gain: 4,
    feel: 0.65,
    body: 0.2,
    bars: [
      'n0@6~ . n2@5~ . n2@4~ . n0@3~ . n0@2~ . n0@3~ . n2@4~ . n2@5~ .',
      'n3@6~ . n2@5~ . n0@4~ . n0@3~ . n3@2~ . n0@3~ . n0@4~ . n2@5~ .',
    ],
  },
};

function fmtHz(hz) {
  if (!hz) return '0 Hz';
  return hz >= 1000 ? fmtHzNum.format(hz / 1000) + ' kHz' : Math.round(hz) + ' Hz';
}

function fmtCentroid(hz) {
  if (hz == null) return 'Silence';
  const label = hz < 250 ? 'Sombre' : hz <= 1500 ? 'Chaud' : 'Brillant';
  return `${fmtHz(hz)} · ${label}`;
}

function fmtStereo(balance) {
  if (balance == null) return '—';
  if (Math.abs(balance) < 0.025) return 'Centré';
  return `${Math.round(Math.abs(balance) * 100)}% ${balance < 0 ? 'G' : 'D'}`;
}

function buildTemplates(barSec) {
  const oneBar = Math.min(30, Math.round(barSec * 1000) / 1000);
  const twoBars = Math.min(30, Math.round(barSec * 2 * 1000) / 1000);
  const fourBars = Math.min(30, Math.round(barSec * 4 * 1000) / 1000);
  const beat = barSec / 4;
  return [
    {
      id: 'deep-kick',
      title: 'Kick Deep + Sub',
      desc: 'Frappe 4/4 sèche et rumble grave',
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
      title: 'Nappe sombre Dm',
      desc: 'Drone + pad stéréo + chœur lointain',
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
      title: 'Verre & Pluck',
      desc: 'Motif cristallin panoramiqué + écho',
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
      title: 'Top Perc Indus',
      desc: 'Bois, métal et air filtré > 1,2 kHz',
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
      title: 'Montée tension',
      desc: 'Riser + vent filtré vers l’impact',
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
      title: 'Drone tellurique',
      desc: 'Assise grave continue et organique',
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
  let previewSource = null;
  let previewButton = null;
  let kbOctave = 3;
  let kbAssign = false;
  let guitarEditTrack = null;

  function stopPreview() {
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

  async function playRawWavBuffer(arrayBuffer, button = null, playbackRate = 1) {
    stopPreview();
    await audio.wake();
    const decoded = await audio.context.decodeAudioData(arrayBuffer.slice(0));
    playAudioBuffer(decoded, button, playbackRate);
  }

  function playAudioBuffer(decoded, button = null, playbackRate = 1) {
    stopPreview();
    if (!audio.context) return;
    const src = audio.context.createBufferSource();
    const gain = audio.context.createGain();
    src.buffer = decoded;
    src.playbackRate.value = playbackRate;
    gain.gain.value = 0.72;
    src.connect(gain).connect(audio.context.destination);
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
    if (!track) { paintAnalysis(null); return; }
    const key = JSON.stringify(track.source);
    if (analysisCache.has(key)) {
      paintAnalysis(analysisCache.get(key));
      return;
    }
    const seq = ++analysisSeq;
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
      ? (kbAssign ? 'Cliquer une note l’assigne à la couche' : 'Jouer la synthèse')
      : 'Jouer le sample (pitch chroma)';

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
    await audio.wake();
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
      playAudioBuffer(buffer);
      return;
    }
    // WAV track: instantaneous chromatic Web Audio sampler playback!
    const buffer = getTrackBuffer(track.id) ?? await audio.buffer(track.source);
    const rate = 2 ** (semitonesFromC4 / 12);
    playAudioBuffer(buffer, null, rate);
  }

  $('kb-oct-down').onclick = () => { kbOctave = Math.max(1, kbOctave - 1); renderKeyboard(); };
  $('kb-oct-up').onclick = () => { kbOctave = Math.min(6, kbOctave + 1); renderKeyboard(); };
  $('kb-mode').onclick = () => { kbAssign = !kbAssign; renderKeyboard(); };

  // ---- 3. WAV PROCESS_AUDIO PANEL ----
  function readProcessPayload(track) {
    const normOn = $('proc-norm-on').checked;
    const payload = {
      source: track.source.path,
      highpass_hz: Number($('proc-highpass').value),
      lowpass_hz: Number($('proc-lowpass').value),
      gain_db: Number($('proc-gain').value),
      fade_in: Number($('proc-fade-in').value) || 0,
      fade_out: Number($('proc-fade-out').value) || 0,
      reverse: $('proc-reverse').checked,
      normalize_db: normOn ? Number($('proc-norm-db').value) : null,
    };
    const customName = $('proc-name').value.trim();
    if (customName) payload.name = customName;
    return payload;
  }

  function paintProcessValues() {
    $('proc-highpass-val').textContent = fmtHz(Number($('proc-highpass').value));
    $('proc-lowpass-val').textContent = fmtHz(Number($('proc-lowpass').value));
    const gain = Number($('proc-gain').value);
    $('proc-gain-val').textContent = `${gain > 0 ? '+' : ''}${fmtNum.format(gain)} dB`;
    const normOn = $('proc-norm-on').checked;
    $('proc-norm-db').disabled = !normOn;
    $('proc-norm-val').textContent = normOn ? `${fmtNum.format(Number($('proc-norm-db').value))} dBFS` : 'Off';
  }

  function resetProcessForm() {
    $('proc-highpass').value = '0';
    $('proc-lowpass').value = '20000';
    $('proc-gain').value = '0';
    $('proc-fade-in').value = '0';
    $('proc-fade-out').value = '0';
    $('proc-norm-on').checked = false;
    $('proc-norm-db').value = '-3';
    $('proc-reverse').checked = false;
    $('proc-name').value = '';
    $('proc-error').textContent = '';
    paintProcessValues();
  }

  for (const id of ['proc-highpass', 'proc-lowpass', 'proc-gain', 'proc-norm-db']) {
    $(id).addEventListener('input', paintProcessValues);
    $(id).addEventListener('dblclick', () => {
      $(id).value = $(id).dataset.default;
      paintProcessValues();
    });
  }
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
    try {
      const payload = readProcessPayload(track);
      delete payload.name;
      status('Calcul de l’aperçu Antipode…');
      const response = await fetch('/api/process-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Aperçu impossible.');
      }
      const bytes = await response.arrayBuffer();
      await playRawWavBuffer(bytes, $('proc-preview'));
      status('Aperçu process_audio en cours');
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
      status('Traitement WAV Antipode…');
      const result = await api('process-apply', readProcessPayload(track));
      await refreshLibrary(false, false);
      const nextSource = { kind: 'wav', path: result.path };
      if (asNewTrack) {
        addTrack(result.name, nextSource);
        status('Nouvelle piste créée : ' + result.path);
      } else {
        await replaceTrackSource(track, nextSource);
        status('WAV traité appliqué : ' + result.path);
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

  // ---- 4. NEW SOUND & GUITAR RIFF CREATOR DIALOG ----
  const creatorDialog = $('creator-dialog');

  function selectCreatorTab(tab) {
    $('creator-tab-synth').setAttribute('aria-selected', String(tab === 'synth'));
    $('creator-tab-guitar').setAttribute('aria-selected', String(tab === 'guitar'));
    $('creator-synth-pane').hidden = tab !== 'synth';
    $('creator-guitar-pane').hidden = tab !== 'guitar';
    stopPreview();
  }

  function buildCustomRecipe() {
    const preset = $('creator-preset').value;
    const bars = Number($('creator-bars').value) || 2;
    const duration = Math.min(30, Math.max(0.05, Math.round(getBarSeconds() * bars * 1000) / 1000));
    const noteRaw = $('creator-note').value.trim();
    const layer = { preset, duration, level_db: -8 };
    if (noteRaw) {
      if (/^[A-G][#b]?[0-8]$/i.test(noteRaw)) layer.note = noteRaw[0].toUpperCase() + noteRaw.slice(1).toLowerCase();
      else {
        const m = noteRaw.match(/^(\d+(?:[.,]\d+)?)\s*(?:Hz)?$/i);
        if (!m) throw new Error('Entre une note (D3) ou une fréquence (220 Hz).');
        layer.frequency = Number(m[1].replace(',', '.'));
      }
    }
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
    $('creator-reverb-val').textContent = Math.round(Number($('creator-reverb').value) * 100) + ' %';
    $('creator-delay-val').textContent = Math.round(Number($('creator-delay').value) * 100) + ' %';
    $('creator-lowpass-val').textContent = fmtHz(Number($('creator-lowpass').value));
    const details = getLibrary()?.presetDetails ?? {};
    $('creator-preset-desc').textContent = details[$('creator-preset').value] ?? '';
  }

  function paintGuitarSliders() {
    $('guitar-gain-val').textContent = fmtNum.format(Number($('guitar-gain').value));
    $('guitar-feel-val').textContent = Math.round(Number($('guitar-feel').value) * 100) + ' %';
    $('guitar-body-val').textContent = Math.round(Number($('guitar-body').value) * 100) + ' %';
  }

  function loadGuitarTemplate(tplKey) {
    const tpl = GUITAR_TEMPLATES[tplKey];
    if (!tpl) return;
    $('guitar-name').value = tpl.name;
    $('guitar-tone').value = tpl.tone;
    $('guitar-tuning').value = tpl.tuning;
    $('guitar-gain').value = String(tpl.gain);
    $('guitar-feel').value = String(tpl.feel);
    $('guitar-body').value = String(tpl.body);
    $('guitar-bars').value = tpl.bars.join('\n');
    $('guitar-dual').checked = false;
    $('guitar-right-wrap').hidden = true;
    $('guitar-right-bars').value = '';
    paintGuitarSliders();
  }

  function readGuitarScore() {
    const bars = $('guitar-bars').value.split('\n').map(line => line.trim()).filter(Boolean);
    if (!bars.length || bars.length > 8) throw new Error('Écris entre 1 et 8 mesures dans la partition.');
    const score = {
      performance_version: 4,
      tone: $('guitar-tone').value,
      tuning: $('guitar-tuning').value,
      bpm: Number($('guitar-bpm').value),
      gain: Number($('guitar-gain').value),
      feel: Number($('guitar-feel').value),
      body: Number($('guitar-body').value),
      seed: Math.max(0, Math.round(Number($('guitar-seed').value) || 0)),
      bars,
    };
    if ($('guitar-dual').checked) {
      const rightBars = $('guitar-right-bars').value.split('\n').map(line => line.trim()).filter(Boolean);
      if (rightBars.length !== bars.length) {
        throw new Error('La piste droite doit contenir exactement le même nombre de mesures (' + bars.length + ').');
      }
      score.right_bars = rightBars;
    }
    return score;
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
      card.onclick = () => {
        try {
          addTrack(tpl.title, { kind: 'recipe', recipe: tpl.recipe }, tpl.loopBars);
          creatorDialog.close();
          openDspTab();
        } catch (error) {
          $('creator-error').textContent = error.message;
        }
      };
      grid.append(card);
    }

    const hasGuitar = Boolean(lib?.capabilities?.guitar);
    $('creator-tab-guitar').hidden = !hasGuitar;
    if (hasGuitar && !$('guitar-bars').value.trim()) {
      loadGuitarTemplate('chug');
      $('guitar-bpm').value = String(getProject()?.bpm ?? 120);
    }
  }

  function openCreator(tab = 'synth', existingGuitar = null) {
    guitarEditTrack = existingGuitar?.track ?? null;
    populateCreator();
    $('creator-error').textContent = '';
    $('guitar-error').textContent = '';
    if (existingGuitar?.score) {
      const s = existingGuitar.score;
      $('guitar-name').value = existingGuitar.track.name || 'Riff guitare';
      $('guitar-tone').value = s.tone || 'heavy';
      $('guitar-tuning').value = s.tuning || 'drop C';
      $('guitar-bpm').value = String(s.bpm || getProject()?.bpm || 120);
      $('guitar-gain').value = String(s.gain ?? 7);
      $('guitar-feel').value = String(s.feel ?? 0.72);
      $('guitar-body').value = String(s.body ?? 0.25);
      $('guitar-seed').value = String(s.seed ?? 42);
      $('guitar-bars').value = Array.isArray(s.bars) ? s.bars.join('\n') : '';
      const hasRight = Array.isArray(s.right_bars) && s.right_bars.length > 0;
      $('guitar-dual').checked = hasRight;
      $('guitar-right-wrap').hidden = !hasRight;
      $('guitar-right-bars').value = hasRight ? s.right_bars.join('\n') : '';
      paintGuitarSliders();
      $('guitar-save').textContent = 'Mettre à jour la piste';
    } else {
      $('guitar-bpm').value = String(getProject()?.bpm ?? 120);
      $('guitar-save').textContent = 'Créer la piste';
    }
    selectCreatorTab(tab);
    creatorDialog.showModal();
  }

  $('open-creator').onclick = () => openCreator('synth');
  $('creator-close').onclick = () => creatorDialog.close();
  creatorDialog.addEventListener('close', stopPreview);
  $('creator-tab-synth').onclick = () => selectCreatorTab('synth');
  $('creator-tab-guitar').onclick = () => selectCreatorTab('guitar');

  for (const id of ['creator-drive', 'creator-reverb', 'creator-delay', 'creator-lowpass']) {
    $(id).addEventListener('input', paintCreatorSliders);
  }
  $('creator-preset').addEventListener('change', () => {
    paintCreatorSliders();
    const p = $('creator-preset').value;
    if ($('creator-name').value === 'Nouvelle synthèse' || getLibrary()?.presets?.includes($('creator-name').value.toLowerCase())) {
      $('creator-name').value = p[0].toUpperCase() + p.slice(1);
    }
  });

  $('creator-audition').onclick = async () => {
    if (previewButton === $('creator-audition')) { stopPreview(); return; }
    $('creator-error').textContent = '';
    $('creator-audition').disabled = true;
    try {
      const { recipe } = buildCustomRecipe();
      await audio.wake();
      const buffer = await audio.buffer({ kind: 'recipe', recipe });
      playAudioBuffer(buffer, $('creator-audition'));
    } catch (error) {
      $('creator-error').textContent = error.message;
    } finally {
      $('creator-audition').disabled = false;
    }
  };

  $('creator-add').onclick = () => {
    $('creator-error').textContent = '';
    try {
      const { recipe, loopBars } = buildCustomRecipe();
      const name = $('creator-name').value.trim() || $('creator-preset').value;
      addTrack(name, { kind: 'recipe', recipe }, loopBars);
      creatorDialog.close();
      openDspTab();
    } catch (error) {
      $('creator-error').textContent = error.message;
    }
  };

  // Guitar controls
  for (const id of ['guitar-gain', 'guitar-feel', 'guitar-body']) {
    $(id).addEventListener('input', paintGuitarSliders);
  }
  $('guitar-seed-rand').onclick = () => { $('guitar-seed').value = String(Math.floor(Math.random() * 999999) + 1); };
  $('guitar-dual').onchange = () => { $('guitar-right-wrap').hidden = !$('guitar-dual').checked; };
  for (const btn of document.querySelectorAll('[data-guitar-tpl]')) {
    btn.onclick = () => loadGuitarTemplate(btn.dataset.guitarTpl);
  }

  $('guitar-preview').onclick = async () => {
    if (previewButton === $('guitar-preview')) { stopPreview(); return; }
    $('guitar-error').textContent = '';
    $('guitar-preview').disabled = true;
    $('guitar-save').disabled = true;
    try {
      const score = readGuitarScore();
      status('Rendu de l’aperçu guitare…');
      const response = await fetch('/api/guitar-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Rendu guitare impossible.');
      }
      const bytes = await response.arrayBuffer();
      await playRawWavBuffer(bytes, $('guitar-preview'));
      status('Aperçu guitare prêt');
    } catch (error) {
      $('guitar-error').textContent = error.message;
      status(error.message, true);
    } finally {
      $('guitar-preview').disabled = false;
      $('guitar-save').disabled = false;
    }
  };

  $('guitar-save').onclick = async () => {
    $('guitar-error').textContent = '';
    stopPreview();
    $('guitar-preview').disabled = true;
    $('guitar-save').disabled = true;
    try {
      const score = readGuitarScore();
      const name = $('guitar-name').value.trim() || 'riff-guitare';
      status('Rendu et sauvegarde du riff guitare…');
      const result = await api('guitar-save', { score, name });
      await refreshLibrary(false, false);
      const source = { kind: 'wav', path: result.path };
      if (guitarEditTrack) {
        await replaceTrackSource(guitarEditTrack, source);
        status('Partition guitare mise à jour : ' + result.path);
      } else {
        addTrack(name, source, Math.min(8, Math.max(1, score.bars.length)));
        status('Riff guitare ajouté : ' + result.path);
      }
      creatorDialog.close();
    } catch (error) {
      $('guitar-error').textContent = error.message;
      status(error.message, true);
    } finally {
      $('guitar-preview').disabled = false;
      $('guitar-save').disabled = false;
    }
  };

  async function openGuitarScoreForTrack(track) {
    try {
      status('Chargement de la partition guitare…');
      const score = await api('sound-score?' + new URLSearchParams({ path: track.source.path }));
      openCreator('guitar', { track, score });
      status('Partition chargée');
    } catch (error) {
      status(error.message, true);
    }
  }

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
    openGuitarScoreForTrack,
    stopPreview,
  };
}
