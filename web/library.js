const $ = id => document.getElementById(id);

export function createLibrary({ catalogue, refresh, sourceForPreset, add, audition, stopAudition, report }) {
  const dialog = $('library-dialog');
  let kind = 'wav', items = [], selectedKey;

  function current() {
    return items.find(item => item.key === selectedKey);
  }

  function choose(key) {
    if (selectedKey !== key) stopAudition();
    selectedKey = key;
    for (const row of $('library-results').children) {
      if (row.tagName === 'BUTTON') row.setAttribute('aria-pressed', String(row.dataset.key === key));
    }
    $('add-track').disabled = $('audition-sound').disabled = !current();
  }

  function render() {
    const { sounds, presets, presetDetails = {} } = catalogue();
    const query = $('library-search').value.trim().toLocaleLowerCase();
    items = kind === 'wav'
      ? sounds.map(sound => ({
        key: sound.path, name: sound.name, detail: sound.path,
        type: sound.hasRecipe ? 'WAV + recette' : sound.hasGuitarScore ? 'WAV + guitare' : 'WAV',
        source: { kind, path: sound.path },
      }))
      : presets.map(preset => ({
        key: preset, name: preset, detail: presetDetails[preset] || '', type: 'Synthèse', source: sourceForPreset(preset),
      }));
    items = items.filter(item => (item.name + ' ' + item.detail).toLocaleLowerCase().includes(query));
    const list = $('library-results');
    list.replaceChildren();
    for (const item of items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'sound-row';
      row.dataset.key = item.key;
      for (const [style, text] of [['sound-title', item.name], ['sound-path', item.detail], ['sound-kind', item.type]]) {
        const span = document.createElement('span');
        span.className = style;
        span.textContent = text;
        row.append(span);
      }
      row.addEventListener('click', () => choose(item.key));
      list.append(row);
    }
    if (!items.length) {
      const message = document.createElement('p');
      message.className = 'library-empty';
      message.textContent = query ? 'Aucun son ne correspond à ta recherche.' : 'Les WAV créés par Antipode apparaîtront ici.';
      list.append(message);
    }
    choose(current()?.key ?? items[0]?.key);
    $('library-wavs').setAttribute('aria-pressed', String(kind === 'wav'));
    $('library-presets').setAttribute('aria-pressed', String(kind === 'preset'));
  }

  for (const [id, value] of [['library-wavs', 'wav'], ['library-presets', 'preset']]) {
    $(id).addEventListener('click', () => { kind = value; render(); });
  }
  $('library-search').addEventListener('input', render);
  $('open-library').addEventListener('click', () => {
    $('library-error').textContent = '';
    $('library-search').value = '';
    render();
    dialog.showModal();
    $('library-search').focus();
    refresh().catch(report);
  });
  $('close-library').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', stopAudition);
  $('refresh-library').addEventListener('click', () => refresh(true).catch(report));
  $('audition-sound').addEventListener('click', () => {
    const item = current();
    if (item) audition(item.source).catch(report);
  });
  $('add-track').addEventListener('click', () => {
    const item = current();
    if (!item) return;
    try { add(item.name, item.source); dialog.close(); }
    catch (error) { report(error); }
  });
  return () => { if (dialog.open) render(); };
}
