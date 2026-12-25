import {clock, icon, meterRatio} from './surface.mjs';
import {setupConnection} from './connection.mjs';
import {createLibrary} from './library.mjs';

// Both ways to play share one transport, MIDI input and take lifecycle.
export function createPerformance(root, {project, audio}, createGame, data, listening = {}) {
  const $ = id => root.getElementById(id);
  const desk = root.querySelector('.desk');
  const meterBar = root.querySelector('.output i');
  $('song-title').textContent = project.title;
  let disposed = false, finishing, messageTimer;
  let frame, request = 0, preparing = false, capturing = false, finalising = false;
  let takeStart = 0, flash = '', expires = 0, outputPeak = 0;
  const game = createGame(root, project, data, audio, {
    action, show, sync, start,
    rearm: (...args) => connection.rearm(...args),
    onLimit: () => finishTake(mixer.time),
    onEnded: end => stop(false, end),
  });
  const {mixer, session} = game;
  const connection = setupConnection(root, {
    ...game.midi, show, wake: () => audio.wake(),
    action: (kind,i,key,value) => action(kind,i,key,value,true),
  });
  const library = createLibrary(root, project, {
    monitor: () => listening.level,
    beforeListen() { if (session.playing || preparing) stop(false); },
    show,
  });
  function show(text, duration = 3000) {
    flash = text;
    expires = performance.now() + duration;
    status();
    clearTimeout(messageTimer);
    messageTimer = setTimeout(status,duration + 20);
  }

  function status() {
    const {playing,silent} = session;
    let text = playing ? 'Playing' : 'Ready to play';
    if (capturing) text = 'Recording';
    text = game.info() || text;
    if (preparing) text = 'Preparing audio…';
    if (finalising) text = 'Saving take…';
    if (silent) text = 'Silenced · Press Rearm to play';
    if (performance.now() < expires) text = (silent ? 'Silenced · ' : '') + flash;
    if ($('status').textContent !== text) $('status').textContent = $('status').title = text;
    if (capturing) {
      const now = clock(Math.max(0,mixer.time-takeStart));
      if ($('take-time').textContent !== now) $('take-time').textContent = now;
    }
  }

  function sync() {
    const {playing,silent,pending} = session;
    $('take-time').hidden = !capturing;
    desk.classList.toggle('playing',playing);
    desk.classList.toggle('quiet',silent);
    desk.classList.toggle('pending',!!pending);
    desk.classList.toggle('recording',capturing);
    const title = playing || preparing ? 'Stop' : 'Play';
    const symbol = playing || preparing ? 'stop' : 'play';
    $('play').innerHTML = icon(symbol,23);
    $('play').setAttribute('aria-label',title);
    $('play').title = title + ' · Space';
    $('transport').innerHTML = icon(symbol) + '<span>'+title+'</span>';
    $('record').setAttribute('aria-pressed',String(capturing));
    $('record').querySelector('span').textContent = capturing ? 'Finish' : 'Record';
    $('record').title = (capturing ? 'Finish' : 'Start') + ' recording · Shift + R';
    $('record').disabled = silent || preparing || finalising;
    $('transport').disabled = $('play').disabled = silent;
    $('panic').innerHTML = icon(silent?'lock':'panic') + '<span>'+(silent?'Rearm':'Silence')+'</span>';
    $('panic').title = silent ? 'Rearm without starting playback' : 'Silence all audio · Shift + Esc';
    // Changing performance releases the MIDI port and the current mixer.
    root.querySelector('.modes [aria-pressed=false]').disabled = playing || preparing || finalising;
    game.sync();
    status();
  }

  function paint() {
    const peak = game.paint();
    outputPeak = session.playing ? Math.max(peak,outputPeak*.91) : 0;
    meterBar.style.transform = 'scaleX('+meterRatio(outputPeak)+')';
    status();
    if (session.playing) frame = requestAnimationFrame(paint);
  }

  async function start(withTake = false) {
    if (preparing || session.silent) return;
    const wasPlaying = session.playing;
    const id = ++request;
    preparing = true;
    expires = 0;
    sync();
    try {
      library.pause();
      await mixer.prepare();
      if (id !== request) return;
      if (withTake) await mixer.recorder.prepare();
      if (id !== request) return;
      const at = wasPlaying ? mixer.time + .075 : game.play(mixer.time + .075);
      if (!wasPlaying) paint();
      if (withTake) {
        takeStart = at;
        mixer.recorder.start(at);
        capturing = true;
      }
    } catch (error) {
      if (id !== request) return;
      if (!wasPlaying) stop(false);
      show(error.message || 'Could not start playback.',6000);
      console.error(error);
    } finally {
      if (id === request) {
        preparing = false;
        sync();
      }
    }
  }

  function finishTake(when) {
    if (!capturing) return;
    finishing = complete(when);
  }

  async function complete(when) {
    capturing = false;
    finalising = true;
    sync();
    try {
      const result = await mixer.recorder.finish(when);
      if (result) await library.save(result);
      else show('Take too short');
    } catch (error) {
      show(error.message,6000);
    } finally {
      finalising = false;
      sync();
    }
  }

  function stop(panic, endedAt) {
    request++;
    preparing = false;
    cancelAnimationFrame(frame);
    connection.cancelTaps();
    game.stop(panic, endedAt !== undefined);
    const end = mixer.stop(panic);
    finishTake(endedAt ?? end);
    sync();
    paint();
  }

  function action(kind,i,key,value,fromMidi = false) {
    if (disposed) return;
    if (kind === 'scene' && !fromMidi) connection.clearSceneTap();
    switch (kind) {
      case 'transport':
        if (session.playing || preparing) stop(false);
        else start();
        break;
      case 'take':
        if (capturing) finishTake(mixer.time);
        else if (!finalising) start(true);
        break;
      case 'panic':
        library.pause();
        stop(true);
        break;
      default: game.action(kind,i,key,value,fromMidi);
    }
  }

  function volume(v) {
    if (v > 0) listening.last = v;
    listening.level = v;
    mixer.monitorAt(v);
    library.volume(v);
    $('monitor').value = Math.round(v*100);
    $('monitor').style.setProperty('--volume',v*100+'%');
    $('listen').innerHTML = icon(v ? 'sound' : 'panic');
    $('listen').setAttribute('aria-label',v ? 'Mute monitors' : 'Unmute monitors');
    $('listen').title = v ? 'Mute monitors while recording continues' : 'Unmute monitors';
  }
  $('monitor').oninput = event => volume(event.target.valueAsNumber/100);
  $('listen').onclick = () => volume(listening.level ? 0 : listening.last ?? .1);
  $('tempo').textContent = game.bpm.toLocaleString('en-US',{maximumFractionDigits:2})+' BPM';
  $('play').onclick = $('transport').onclick = () => action('transport');
  $('record').onclick = () => action('take');
  $('panic').onclick = () => {
    if (session.silent) {
      connection.cancelTaps();
      expires = 0;
      session.silent = false;
      sync();
    } else action('panic');
  };
  $('reset').onclick = () => action('reset');
  $('reduce').onclick = () => {
    const compact = $('bank').classList.toggle('compact');
    $('reduce').setAttribute('aria-pressed',String(!compact));
    $('reduce').title = compact ? 'Show knobs' : 'Enlarge faders';
  };
  $('help').onclick = () => $('guide').showModal();
  $('skip').onclick = () => $('console').focus();
  for (const modal of root.querySelectorAll('dialog')) {
    modal.querySelector('.close').onclick = () => modal.close();
    modal.onclick = e => { if (e.target === modal) modal.close(); };
  }
  function keydown(event) {
    if (event.defaultPrevented) return;
    const intent = game.shortcut(event);
    if (!intent) return;
    if (intent[0] !== 'panic') {
      const target = event.composedPath()[0];
      if (target.closest('dialog,input,select,textarea,[contenteditable]')) return;
      if (event.code === 'Space' && target.closest('button,a')) return;
    }
    event.preventDefault();
    action(...intent);
  }
  function beforeUnload(event) {
    if (capturing || finalising) event.preventDefault();
  }
  window.addEventListener('keydown',keydown);
  window.addEventListener('beforeunload',beforeUnload);
  volume(listening.level ?? game.monitor);
  sync();
  paint();

  return {
    async dispose() {
      disposed = true;
      window.removeEventListener('keydown', keydown);
      const disconnected = connection.close();
      stop(false);
      library.pause();
      for (const modal of root.querySelectorAll('dialog[open]')) modal.close();
      game.save();
      try { await Promise.all([finishing,disconnected]); }
      finally {
        window.removeEventListener('beforeunload', beforeUnload);
        clearTimeout(messageTimer);
        library.dispose();
        mixer.dispose();
      }
    },
  };
}
