const $ = id => document.getElementById(id);
const fields = { 'layer-start': 'start', 'layer-duration': 'duration', 'layer-level': 'level_db' };
const NO_GLIDE_PRESETS = new Set(['kick', 'noise', 'wind']);
const fmtNum = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

const FX_DEFAULTS = {
  highpass_hz: 0,
  lowpass_hz: 20000,
  drive: 1,
  delay_mix: 0,
  delay_seconds: 0.375,
  delay_feedback: 0.35,
  reverb_mix: 0,
  reverb_seconds: 1.8,
};

function fmtHz(hz) {
  if (hz === 0) return '0 Hz';
  return hz >= 1000 ? fmtNum.format(hz / 1000) + ' kHz' : Math.round(hz) + ' Hz';
}

function fmtPan(pan) {
  if (Math.abs(pan) < 0.005) return 'C';
  return Math.round(Math.abs(pan) * 100) + (pan < 0 ? ' G' : ' D');
}

function parsePitchInput(raw, label = 'note') {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (/^[A-G][#b]?[0-8]$/i.test(value)) {
    return { note: value[0].toUpperCase() + value.slice(1).toLowerCase() };
  }
  const match = value.match(/^(\d+(?:[.,]\d+)?)\s*(?:Hz)?$/i);
  if (!match) {
    throw new Error('Entre une ' + label + ' comme D3 ou une fréquence comme 220 Hz.');
  }
  const frequency = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(frequency) || frequency < 20 || frequency > 8000) {
    throw new Error('La fréquence doit être comprise entre 20 et 8000 Hz.');
  }
  return { frequency };
}

function randomSeed() {
  return Math.floor(Math.random() * 999999) + 1;
}

function activeFxCount(effects) {
  if (!effects || typeof effects !== 'object') return 0;
  let count = 0;
  if ((effects.highpass_hz ?? 0) > 0) count++;
  if ((effects.lowpass_hz ?? 20000) < 20000) count++;
  if ((effects.drive ?? 1) > 1.001) count++;
  if ((effects.delay_mix ?? 0) > 0.001) count++;
  if ((effects.reverb_mix ?? 0) > 0.001) count++;
  return count;
}

function cleanEffects(recipe) {
  if (!recipe.effects || typeof recipe.effects !== 'object') return;
  const fx = recipe.effects;
  for (const [key, fallback] of Object.entries(FX_DEFAULTS)) {
    if (fx[key] === fallback || fx[key] === undefined) delete fx[key];
  }
  if (!Object.keys(fx).length) delete recipe.effects;
}

export function createRecipeEditor({
  activeTrack,
  presets,
  presetDetails = () => ({}),
  capabilities = () => ({ materials: [], layerAutomation: false }),
  getBarSeconds = () => 2.5,
  hasSidecar,
  loadSidecar,
  onAudition,
  onSaveWav,
  onRender = () => {},
  apply,
  status,
}) {
  const selection = new WeakMap();
  const pending = new Set();
  const waiters = new Set();
  const sidecars = new WeakMap();
  const dialog = $('recipe-dialog');

  let displayed, original;
  let subTab = 'layers';
  let autoAudition = false;

  function finished(track) {
    pending.delete(track);
    if (!pending.size) {
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
  }

  function sourceOf(track) {
    return track?.source?.kind === 'recipe' ? track.source : sidecars.get(track)?.source;
  }

  function setPressed(id, value) {
    $(id)?.setAttribute?.('aria-pressed', String(Boolean(value)));
  }

  function setSelectedTab(tab) {
    subTab = tab;
    $('recipe-sub-layers')?.setAttribute?.('aria-selected', String(tab === 'layers'));
    $('recipe-sub-fx')?.setAttribute?.('aria-selected', String(tab === 'fx'));
    if ($('recipe-layers-pane')) $('recipe-layers-pane').hidden = tab !== 'layers';
    if ($('recipe-fx-pane')) $('recipe-fx-pane').hidden = tab !== 'fx';
  }

  function renderLayerTimeline(layers, totalDuration, selectedIndex) {
    const host = $('layer-timeline');
    if (!host || typeof document.createElement !== 'function') return;
    host.replaceChildren();
    const total = Math.max(0.02, Number(totalDuration) || 1);
    layers.forEach((layer, idx) => {
      const start = Math.max(0, Number(layer?.start ?? 0));
      const dur = Math.max(0.02, Number(layer?.duration ?? total));
      const leftPct = Math.min(98, (start / total) * 100);
      const widthPct = Math.max(3, Math.min(100 - leftPct, (dur / total) * 100));
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'layer-strip' + (idx === selectedIndex ? ' is-selected' : '');
      item.title = `${idx + 1} · ${layer?.material ? 'mat:' + layer.material : (layer?.preset || 'couche')} (${start}s → ${(start + dur).toFixed(2)}s)`;
      item.onclick = () => {
        const track = activeTrack();
        if (!track) return;
        selection.set(track, idx);
        $('layer-error').textContent = '';
        render();
      };
      const tag = document.createElement('span');
      tag.className = 'layer-strip-label';
      const src = layer?.material ? `${layer.material} (${layer.gesture || 'strike'})` : (layer?.preset || 'couche');
      const pitch = layer?.note ?? (layer?.frequency ? `${Math.round(layer.frequency)}Hz` : '');
      tag.textContent = `${idx + 1} · ${src}${pitch ? ' · ' + pitch : ''}`;
      const barTrack = document.createElement('span');
      barTrack.className = 'layer-strip-track';
      const bar = document.createElement('i');
      bar.style.left = leftPct.toFixed(2) + '%';
      bar.style.width = widthPct.toFixed(2) + '%';
      barTrack.append(bar);
      const db = document.createElement('span');
      db.className = 'layer-strip-db';
      db.textContent = `${layer?.level_db ?? -12} dB`;
      item.append(tag, barTrack, db);
      host.append(item);
    });
  }

  function render() {
    const track = activeTrack();
    if (track && sidecars.get(track)?.path !== track.source.path) sidecars.delete(track);
    const source = sourceOf(track);
    const isRecipe = !!source;
    if (track !== displayed) {
      if (dialog?.open) dialog.close();
      $('layer-error').textContent = '';
      displayed = track;
    }

    $('recipe-editor').hidden = !isRecipe;
    $('recipe-wav').hidden = track?.source.kind !== 'wav';
    if ($('wav-process-box')) $('wav-process-box').hidden = isRecipe;

    const badge = $('recipe-badge');
    if (badge) {
      if (!track) {
        badge.hidden = true;
      } else if (isRecipe) {
        const count = Array.isArray(source.recipe?.layers) ? source.recipe.layers.length : 0;
        badge.textContent = String(count);
        badge.hidden = !count;
      } else {
        badge.textContent = 'WAV';
        badge.hidden = false;
      }
    }

    if (track?.source.kind === 'wav') {
      const available = hasSidecar(track.source.path);
      $('recipe-load').hidden = isRecipe || !available;
      $('recipe-load').disabled = pending.has(track);
      $('recipe-wav-label').textContent = isRecipe
        ? 'WAV original · appliquer une modification remplacera sa source par la recette.'
        : available
          ? 'Une recette Antipode accompagne ce WAV.'
          : 'WAV audio · sculpte-le avec process_audio ci-dessous.';
    }

    if (!isRecipe) return;

    const recipe = source.recipe ?? {};
    const layers = Array.isArray(recipe.layers) ? recipe.layers : [];
    const index = Math.max(0, Math.min(selection.get(track) ?? 0, layers.length - 1));
    selection.set(track, index);
    const layer = layers[index];
    const busy = pending.has(track);
    const caps = capabilities() ?? {};
    const materials = Array.isArray(caps.materials) ? caps.materials : [];
    const isMaterial = Boolean(layer && 'material' in layer);

    // Global recipe fields
    if ($('recipe-duration')) {
      $('recipe-duration').value = recipe.duration ?? 2;
      $('recipe-duration').disabled = busy;
    }
    if ($('recipe-peak')) {
      $('recipe-peak').value = recipe.peak_db ?? -3;
      $('recipe-peak').disabled = busy;
    }
    if ($('recipe-seed')) {
      $('recipe-seed').value = recipe.seed ?? 0;
      $('recipe-seed').disabled = busy;
    }
    if ($('recipe-seed-rand')) $('recipe-seed-rand').disabled = busy;
    if ($('recipe-save-wav')) $('recipe-save-wav').disabled = busy;
    setPressed('recipe-auto-audition', autoAudition);

    // Layer list & timeline
    renderLayerTimeline(layers, recipe.duration, index);
    $('layer-picker').replaceChildren(...layers.map((item, i) => {
      const label = item?.material ? `mat:${item.material}` : (item?.preset || 'Couche');
      return new Option((i + 1) + ' · ' + label, String(i));
    }));
    $('layer-picker').selectedIndex = index;
    $('layer-picker').disabled = busy || !layers.length;
    $('layer-add').disabled = busy || layers.length >= 16;
    if ($('layer-dup')) $('layer-dup').disabled = busy || !layer || layers.length >= 16;
    $('layer-remove').disabled = busy || layers.length < 2;

    // Source kind (preset vs material if supported by engine)
    if ($('layer-source-kind-wrap')) {
      $('layer-source-kind-wrap').hidden = materials.length === 0;
      if ($('layer-source-kind')) {
        $('layer-source-kind').value = isMaterial ? 'material' : 'preset';
        $('layer-source-kind').disabled = busy || !layer;
      }
    }
    if ($('preset-wrap')) $('preset-wrap').hidden = isMaterial;
    if ($('layer-material-wrap')) $('layer-material-wrap').hidden = !isMaterial;
    if ($('layer-gesture-wrap')) $('layer-gesture-wrap').hidden = !isMaterial;
    if ($('layer-damping-wrap')) $('layer-damping-wrap').hidden = !isMaterial;

    $('preset').replaceChildren(...presets().map(name => new Option(name, name)));
    $('preset').value = layer?.preset ?? '';
    const details = presetDetails() ?? {};
    if ($('preset-desc')) {
      $('preset-desc').textContent = isMaterial
        ? `Corps modal résonant (${layer.material}) excité par ${layer.gesture === 'rub' ? 'frottement continu' : 'impact'}.`
        : (details[layer?.preset] ?? '');
    }

    if ($('layer-material') && materials.length) {
      $('layer-material').replaceChildren(...materials.map(name => new Option(name, name)));
      $('layer-material').value = layer?.material ?? materials[0];
      $('layer-material').disabled = busy || !layer;
    }
    if ($('layer-gesture')) {
      $('layer-gesture').value = layer?.gesture ?? 'strike';
      $('layer-gesture').disabled = busy || !layer;
    }
    if ($('layer-damping')) {
      const damp = layer?.damping ?? 0.2;
      $('layer-damping').value = String(damp);
      $('layer-damping').disabled = busy || !layer;
      if ($('layer-damping-val')) $('layer-damping-val').textContent = Math.round(damp * 100) + ' %';
    }

    // Pitch & glide
    $('note').value = layer?.note ?? layer?.frequency ?? '';
    $('note').placeholder = '220 Hz';
    const noGlide = isMaterial || NO_GLIDE_PRESETS.has(layer?.preset);
    if ($('note-end')) {
      $('note-end').value = noGlide ? '' : (layer?.note_end ?? layer?.frequency_end ?? '');
      $('note-end').placeholder = noGlide ? 'Indisponible' : 'Fixe';
      $('note-end').disabled = busy || !layer || noGlide;
    }

    // Core timing & level fields (kept exact for test_recipes.mjs)
    for (const [id, key] of Object.entries(fields)) {
      $(id).value = layer?.[key] ?? (key === 'start' ? 0 : key === 'level_db' ? -12 : '');
    }
    for (const id of ['preset', 'note', ...Object.keys(fields)]) $(id).disabled = busy || !layer;

    // Extended layer parameters (fades, pan, pan_end, filters, seed)
    if ($('layer-fade-in')) {
      $('layer-fade-in').value = layer?.fade_in ?? '';
      $('layer-fade-in').disabled = busy || !layer;
    }
    if ($('layer-fade-out')) {
      $('layer-fade-out').value = layer?.fade_out ?? '';
      $('layer-fade-out').disabled = busy || !layer;
    }
    const pan = layer?.pan ?? 0;
    const panEnd = layer?.pan_end ?? pan;
    if ($('layer-pan')) {
      $('layer-pan').value = String(pan);
      $('layer-pan').disabled = busy || !layer;
      if ($('layer-pan-val')) $('layer-pan-val').textContent = fmtPan(pan);
    }
    if ($('layer-pan-end')) {
      $('layer-pan-end').value = String(panEnd);
      $('layer-pan-end').disabled = busy || !layer;
      if ($('layer-pan-end-val')) $('layer-pan-end-val').textContent = fmtPan(panEnd);
    }
    const lhp = layer?.highpass_hz ?? 0;
    const llp = layer?.lowpass_hz ?? 20000;
    if ($('layer-highpass')) {
      $('layer-highpass').value = String(lhp);
      $('layer-highpass').disabled = busy || !layer;
      if ($('layer-highpass-val')) $('layer-highpass-val').textContent = fmtHz(lhp);
    }
    if ($('layer-lowpass')) {
      $('layer-lowpass').value = String(llp);
      $('layer-lowpass').disabled = busy || !layer;
      if ($('layer-lowpass-val')) $('layer-lowpass-val').textContent = fmtHz(llp);
    }
    if ($('layer-seed')) {
      $('layer-seed').value = layer?.seed ?? '';
      $('layer-seed').disabled = busy || !layer;
    }
    if ($('layer-seed-rand')) $('layer-seed-rand').disabled = busy || !layer;

    // Master recipe effects
    const fx = recipe.effects ?? {};
    const fxBadge = $('recipe-fx-badge');
    const fxCount = activeFxCount(fx);
    if (fxBadge) {
      fxBadge.textContent = String(fxCount);
      fxBadge.hidden = !fxCount;
    }
    const fxBindings = [
      ['rfx-highpass', 'highpass_hz', v => fmtHz(v)],
      ['rfx-lowpass', 'lowpass_hz', v => fmtHz(v)],
      ['rfx-drive', 'drive', v => fmtNum.format(v) + '×'],
      ['rfx-delay-mix', 'delay_mix', v => Math.round(v * 100) + ' %'],
      ['rfx-delay-seconds', 'delay_seconds', v => fmtNum.format(v) + ' s'],
      ['rfx-delay-feedback', 'delay_feedback', v => Math.round(v * 100) + ' %'],
      ['rfx-reverb-mix', 'reverb_mix', v => Math.round(v * 100) + ' %'],
      ['rfx-reverb-seconds', 'reverb_seconds', v => fmtNum.format(v) + ' s'],
    ];
    for (const [id, key, format] of fxBindings) {
      const input = $(id);
      if (!input) continue;
      const value = fx[key] ?? FX_DEFAULTS[key];
      input.value = String(value);
      input.disabled = busy;
      if ($(id + '-val')) $(id + '-val').textContent = format(value);
    }
    if ($('rfx-reset')) $('rfx-reset').disabled = busy || !fxCount;

    $('recipe-open').disabled = busy;
    $('recipe-apply').disabled = busy;
    $('recipe-reset').disabled = busy;
    $('recipe-json').readOnly = busy;
    onRender();
  }

  async function submit(track, source, index, raw = false) {
    if (!track || pending.has(track)) return;
    const target = $(raw ? 'recipe-error' : 'layer-error');
    target.textContent = '';
    pending.add(track);
    render();
    try {
      const changed = JSON.stringify(sourceOf(track)?.recipe) !== JSON.stringify(source.recipe);
      const saved = !changed || await apply(track, source);
      if (saved) {
        selection.set(track, index);
        if (raw && dialog?.open && displayed === track) dialog.close();
        if (changed && autoAudition && activeTrack() === track) {
          onAudition?.(track);
        }
      }
    } catch (error) {
      if (activeTrack() === track) {
        target.textContent = error.message;
        status(error.message, true);
      }
    } finally {
      finished(track);
      render();
    }
  }

  function edit(change) {
    const track = activeTrack();
    if (!sourceOf(track) || pending.has(track)) return;
    const source = structuredClone(sourceOf(track));
    const index = selection.get(track) ?? 0;
    try {
      const nextIndex = change(source.recipe, index);
      void submit(track, source, nextIndex ?? index);
    } catch (error) {
      $('layer-error').textContent = error.message;
      render();
    }
  }

  // Sub-tabs
  if ($('recipe-sub-layers')) $('recipe-sub-layers').onclick = () => setSelectedTab('layers');
  if ($('recipe-sub-fx')) $('recipe-sub-fx').onclick = () => setSelectedTab('fx');

  // Auto-audition toggle
  if ($('recipe-auto-audition')) {
    $('recipe-auto-audition').onclick = () => {
      autoAudition = !autoAudition;
      setPressed('recipe-auto-audition', autoAudition);
    };
  }

  // Save rendered recipe as WAV + JSON in library
  if ($('recipe-save-wav')) {
    $('recipe-save-wav').onclick = async () => {
      const track = activeTrack();
      const source = sourceOf(track);
      if (!track || !source || pending.has(track) || !onSaveWav) return;
      pending.add(track);
      render();
      try {
        await onSaveWav(track, source.recipe);
      } catch (error) {
        if (activeTrack() === track) {
          $('layer-error').textContent = error.message;
          status(error.message, true);
        }
      } finally {
        finished(track);
        render();
      }
    };
  }

  // Global recipe controls
  if ($('recipe-duration')) {
    $('recipe-duration').onchange = () => edit(recipe => {
      const next = $('recipe-duration').valueAsNumber;
      if (!Number.isFinite(next) || next < 0.02 || next > 30) {
        throw new Error('La durée de recette doit être comprise entre 0,02 et 30 s.');
      }
      const prev = recipe.duration;
      recipe.duration = Math.round(next * 1000) / 1000;
      for (const layer of recipe.layers ?? []) {
        const start = layer.start ?? 0;
        if (start >= recipe.duration - 0.02) {
          layer.start = 0;
          layer.duration = Math.min(layer.duration, recipe.duration);
        } else if (start + layer.duration > recipe.duration || (start === 0 && Math.abs(layer.duration - prev) < 0.02)) {
          layer.duration = Math.max(0.02, Math.round((recipe.duration - start) * 1000) / 1000);
        }
      }
    });
  }

  for (const button of document.querySelectorAll?.('[data-dur-bars]') ?? []) {
    button.onclick = () => {
      const bars = Number(button.dataset.durBars);
      const target = Math.min(30, Math.max(0.02, Math.round(getBarSeconds() * bars * 1000) / 1000));
      if ($('recipe-duration')) {
        $('recipe-duration').value = String(target);
        $('recipe-duration').onchange();
      }
    };
  }

  if ($('recipe-peak')) {
    $('recipe-peak').onchange = () => edit(recipe => {
      const value = $('recipe-peak').valueAsNumber;
      if (!Number.isFinite(value) || value < -60 || value > -1) {
        throw new Error('La crête cible doit être entre -60 et -1 dBFS.');
      }
      recipe.peak_db = value;
    });
  }

  if ($('recipe-seed')) {
    $('recipe-seed').onchange = () => edit(recipe => {
      const value = Math.round($('recipe-seed').valueAsNumber);
      if (!Number.isFinite(value) || value < 0 || value > 4294967295) {
        throw new Error('La graine doit être un entier entre 0 et 4294967295.');
      }
      recipe.seed = value;
    });
  }
  if ($('recipe-seed-rand')) {
    $('recipe-seed-rand').onclick = () => edit(recipe => { recipe.seed = randomSeed(); });
  }

  // Sidecar loading
  $('recipe-load').onclick = async () => {
    const track = activeTrack();
    if (track?.source.kind !== 'wav' || pending.has(track)) return;
    const path = track.source.path;
    pending.add(track);
    render();
    try {
      const recipe = await loadSidecar(path);
      if (track.source.path === path) sidecars.set(track, { path, source: { kind: 'recipe', recipe } });
    } catch (error) {
      if (activeTrack() === track) status(error.message, true);
    } finally {
      finished(track);
      render();
    }
  };

  // Layer selection & management
  $('layer-picker').onchange = () => {
    const track = activeTrack();
    if (!track) return;
    selection.set(track, $('layer-picker').selectedIndex);
    $('layer-error').textContent = '';
    render();
  };
  $('layer-add').onclick = () => edit(recipe => {
    const layers = recipe.layers ??= [];
    layers.push({ preset: presets().includes('tone') ? 'tone' : presets()[0], duration: recipe.duration });
    return layers.length - 1;
  });
  if ($('layer-dup')) {
    $('layer-dup').onclick = () => edit((recipe, index) => {
      if (recipe.layers.length >= 16) throw new Error('Limite de 16 couches atteinte.');
      const copy = structuredClone(recipe.layers[index]);
      recipe.layers.splice(index + 1, 0, copy);
      return index + 1;
    });
  }
  $('layer-remove').onclick = () => edit((recipe, index) => {
    if (recipe.layers.length <= 1) throw new Error('Garde au moins une couche.');
    recipe.layers.splice(index, 1);
    return Math.min(index, recipe.layers.length - 1);
  });

  // Layer source controls
  if ($('layer-source-kind')) {
    $('layer-source-kind').onchange = () => edit((recipe, index) => {
      const layer = recipe.layers[index];
      const kind = $('layer-source-kind').value;
      const mats = capabilities()?.materials ?? [];
      if (kind === 'material' && mats.length) {
        delete layer.preset;
        delete layer.note_end;
        delete layer.frequency_end;
        layer.material = mats[0];
        layer.gesture = 'strike';
        layer.damping = 0.2;
      } else {
        delete layer.material;
        delete layer.gesture;
        delete layer.damping;
        layer.preset = presets().includes('tone') ? 'tone' : presets()[0];
      }
    });
  }

  $('preset').onchange = () => edit((recipe, index) => {
    const layer = recipe.layers[index];
    layer.preset = $('preset').value;
    if (NO_GLIDE_PRESETS.has(layer.preset)) {
      delete layer.note_end;
      delete layer.frequency_end;
    }
  });

  if ($('layer-material')) {
    $('layer-material').onchange = () => edit((recipe, index) => {
      recipe.layers[index].material = $('layer-material').value;
    });
  }
  if ($('layer-gesture')) {
    $('layer-gesture').onchange = () => edit((recipe, index) => {
      recipe.layers[index].gesture = $('layer-gesture').value;
    });
  }
  if ($('layer-damping')) {
    $('layer-damping').oninput = () => {
      if ($('layer-damping-val')) $('layer-damping-val').textContent = Math.round(Number($('layer-damping').value) * 100) + ' %';
    };
    $('layer-damping').onchange = () => edit((recipe, index) => {
      recipe.layers[index].damping = Number($('layer-damping').value);
    });
  }

  // Note & pitch glide
  $('note').onchange = () => edit((recipe, index) => {
    const layer = recipe.layers[index];
    delete layer.note;
    delete layer.frequency;
    const parsed = parsePitchInput($('note').value, 'note');
    if (parsed) Object.assign(layer, parsed);
  });

  if ($('note-end')) {
    $('note-end').onchange = () => edit((recipe, index) => {
      const layer = recipe.layers[index];
      delete layer.note_end;
      delete layer.frequency_end;
      const parsed = parsePitchInput($('note-end').value, 'note de fin');
      if (parsed?.note) layer.note_end = parsed.note;
      else if (parsed?.frequency !== undefined) layer.frequency_end = parsed.frequency;
    });
  }

  // Timing & level
  for (const [id, key] of Object.entries(fields)) {
    $(id).onchange = () => edit((recipe, index) => {
      if (!Number.isFinite($(id).valueAsNumber)) throw new Error('Entre une valeur numérique.');
      recipe.layers[index][key] = $(id).valueAsNumber;
    });
  }

  // Fades
  for (const [id, key] of [['layer-fade-in', 'fade_in'], ['layer-fade-out', 'fade_out']]) {
    const input = $(id);
    if (!input) continue;
    input.onchange = () => edit((recipe, index) => {
      const layer = recipe.layers[index];
      if (!String(input.value).trim()) {
        delete layer[key];
        return;
      }
      if (!Number.isFinite(input.valueAsNumber) || input.valueAsNumber < 0) {
        throw new Error('Entre une durée de fondu positive en secondes.');
      }
      layer[key] = input.valueAsNumber;
    });
  }

  // Layer sliders (smooth live readout on input, render commit on change + dblclick reset)
  const layerSliders = [
    ['layer-pan', 'pan', v => fmtPan(v), 0],
    ['layer-pan-end', 'pan_end', v => fmtPan(v), 0],
    ['layer-highpass', 'highpass_hz', v => fmtHz(v), 0],
    ['layer-lowpass', 'lowpass_hz', v => fmtHz(v), 20000],
  ];
  for (const [id, key, format, fallback] of layerSliders) {
    const input = $(id);
    if (!input) continue;
    input.oninput = () => {
      if ($(id + '-val')) $(id + '-val').textContent = format(Number(input.value));
    };
    input.onchange = () => edit((recipe, index) => {
      const layer = recipe.layers[index];
      const val = Number(input.value);
      if (key === 'pan') {
        const hadCustomEnd = layer.pan_end !== undefined && layer.pan_end !== (layer.pan ?? 0);
        if (Math.abs(val) < 0.005) delete layer.pan; else layer.pan = val;
        if (!hadCustomEnd) delete layer.pan_end;
      } else if (key === 'pan_end') {
        const basePan = layer.pan ?? 0;
        if (Math.abs(val - basePan) < 0.005) delete layer.pan_end; else layer.pan_end = val;
      } else if (key === 'highpass_hz') {
        if (val <= 0) delete layer.highpass_hz; else layer.highpass_hz = val;
      } else if (key === 'lowpass_hz') {
        if (val >= 20000) delete layer.lowpass_hz; else layer.lowpass_hz = val;
      }
    });
    input.ondblclick = () => {
      input.value = String(fallback);
      input.oninput();
      input.onchange();
    };
  }

  // Layer seed
  if ($('layer-seed')) {
    $('layer-seed').onchange = () => edit((recipe, index) => {
      const layer = recipe.layers[index];
      if (!String($('layer-seed').value).trim()) {
        delete layer.seed;
        return;
      }
      const value = Math.round($('layer-seed').valueAsNumber);
      if (!Number.isFinite(value) || value < 0 || value > 4294967295) {
        throw new Error('La graine de couche doit être comprise entre 0 et 4294967295.');
      }
      layer.seed = value;
    });
  }
  if ($('layer-seed-rand')) {
    $('layer-seed-rand').onclick = () => edit((recipe, index) => {
      recipe.layers[index].seed = randomSeed();
    });
  }

  // Master recipe effects
  const rfxSliders = [
    ['rfx-highpass', 'highpass_hz', v => fmtHz(v)],
    ['rfx-lowpass', 'lowpass_hz', v => fmtHz(v)],
    ['rfx-drive', 'drive', v => fmtNum.format(v) + '×'],
    ['rfx-delay-mix', 'delay_mix', v => Math.round(v * 100) + ' %'],
    ['rfx-delay-seconds', 'delay_seconds', v => fmtNum.format(v) + ' s'],
    ['rfx-delay-feedback', 'delay_feedback', v => Math.round(v * 100) + ' %'],
    ['rfx-reverb-mix', 'reverb_mix', v => Math.round(v * 100) + ' %'],
    ['rfx-reverb-seconds', 'reverb_seconds', v => fmtNum.format(v) + ' s'],
  ];
  for (const [id, key, format] of rfxSliders) {
    const input = $(id);
    if (!input) continue;
    input.oninput = () => {
      if ($(id + '-val')) $(id + '-val').textContent = format(Number(input.value));
    };
    input.onchange = () => edit(recipe => {
      recipe.effects ??= {};
      recipe.effects[key] = Number(input.value);
      cleanEffects(recipe);
    });
    input.ondblclick = () => {
      input.value = String(FX_DEFAULTS[key]);
      input.oninput();
      input.onchange();
    };
  }
  for (const button of document.querySelectorAll?.('[data-delay-div]') ?? []) {
    button.onclick = () => {
      const div = Number(button.dataset.delayDiv);
      const sec = Math.min(2, Math.max(0.01, Math.round((getBarSeconds() / 4) * div * 1000) / 1000));
      if ($('rfx-delay-seconds')) {
        $('rfx-delay-seconds').value = String(sec);
        $('rfx-delay-seconds').oninput();
        $('rfx-delay-seconds').onchange();
      }
    };
  }
  if ($('rfx-reset')) {
    $('rfx-reset').onclick = () => edit(recipe => { delete recipe.effects; });
  }

  // Quick recipe sculpting macros (transpose, flip stereo, darker, mutate)
  const NOTE_ORDER = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT_MAP = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };
  function shiftNote(noteStr, semitones) {
    if (typeof noteStr !== 'string') return noteStr;
    const m = noteStr.trim().match(/^([A-Ga-g])([#b]?)([0-8])$/);
    if (!m) return noteStr;
    const raw = m[1].toUpperCase() + m[2];
    const norm = FLAT_MAP[raw] || raw;
    const idx = NOTE_ORDER.indexOf(norm);
    if (idx < 0) return noteStr;
    const midi = Math.max(4, Math.min(107, (Number(m[3]) + 1) * 12 + idx + semitones));
    return NOTE_ORDER[midi % 12] + (Math.floor(midi / 12) - 1);
  }
  function shiftFreq(hz, semitones) {
    return Math.round(Math.min(8000, Math.max(20, hz * Math.pow(2, semitones / 12))) * 100) / 100;
  }
  for (const button of document.querySelectorAll?.('[data-recipe-sculpt]') ?? []) {
    button.onclick = () => {
      const action = button.dataset.recipeSculpt;
      const semi = action === 'oct-down' ? -12 : action === 'semi-down' ? -1 : action === 'semi-up' ? 1 : action === 'oct-up' ? 12 : 0;
      edit(recipe => {
        if (semi !== 0) {
          for (const l of recipe.layers) {
            if (l.preset === 'noise' || l.preset === 'wind') continue;
            if (l.note) l.note = shiftNote(l.note, semi);
            else if (l.frequency != null) l.frequency = shiftFreq(l.frequency, semi);
            if (l.note_end) l.note_end = shiftNote(l.note_end, semi);
            else if (l.frequency_end != null) l.frequency_end = shiftFreq(l.frequency_end, semi);
          }
        } else if (action === 'flip-pan') {
          for (const l of recipe.layers) {
            const p = l.pan ?? 0;
            const pe = l.pan_end;
            if (pe != null) { l.pan = Math.round(-p * 100) / 100; l.pan_end = Math.round(-pe * 100) / 100; }
            else if (p !== 0) { l.pan = Math.round(-p * 100) / 100; }
          }
        } else if (action === 'darker') {
          recipe.effects = recipe.effects || {};
          const lp = recipe.effects.lowpass_hz ?? 12000;
          recipe.effects.lowpass_hz = Math.max(240, Math.round(lp * 0.65));
          recipe.effects.drive = Math.min(12, Math.round(((recipe.effects.drive ?? 1) + 0.8) * 10) / 10);
        } else if (action === 'mutate') {
          recipe.seed = Math.floor(Math.random() * 999999) + 1;
          for (const l of recipe.layers) {
            const jitter = (Math.random() - 0.5) * 0.36;
            l.pan = Math.max(-1, Math.min(1, Math.round(((l.pan ?? 0) + jitter) * 100) / 100));
            if (l.lowpass_hz) {
              l.lowpass_hz = Math.max(180, Math.min(20000, Math.round(l.lowpass_hz * (0.82 + Math.random() * 0.36))));
            }
          }
        }
      });
    };
  }

  // Raw JSON modal
  function resetJSON() {
    original = sourceOf(activeTrack());
    $('recipe-json').value = JSON.stringify(original?.recipe, null, 2);
    $('recipe-error').textContent = '';
  }
  $('recipe-open').onclick = () => { resetJSON(); dialog.showModal(); };
  $('recipe-close').onclick = () => dialog.close();
  $('recipe-reset').onclick = resetJSON;
  $('recipe-apply').onclick = () => {
    const track = activeTrack();
    try {
      if (!track || sourceOf(track) !== original) throw new Error('La recette a changé. Recharge sa version actuelle avant de modifier le JSON.');
      const recipe = JSON.parse($('recipe-json').value);
      void submit(track, { kind: 'recipe', recipe }, selection.get(track) ?? 0, true);
    } catch (error) {
      $('recipe-error').textContent = error.message;
    }
  };

  render.busy = () => Boolean(dialog?.open) || pending.size > 0 ||
    $('recipe-editor').contains(document.activeElement) && Boolean(document.activeElement?.matches?.('input'));
  render.settled = () => pending.size ? new Promise(resolve => waiters.add(resolve)) : Promise.resolve();
  render.unsaved = () => pending.size > 0 || Boolean(dialog?.open) && $('recipe-json').value !== JSON.stringify(original?.recipe, null, 2);
  render.currentRecipe = () => sourceOf(activeTrack())?.recipe ?? null;
  render.activeLayerIndex = () => selection.get(activeTrack()) ?? 0;
  render.setActiveLayerNote = noteName => edit((recipe, index) => {
    const layer = recipe.layers[index];
    if (!layer || layer.preset === 'noise') return;
    delete layer.frequency;
    layer.note = noteName;
  });
  return render;
}
