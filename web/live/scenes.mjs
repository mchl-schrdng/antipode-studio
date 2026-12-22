import {Session, defaults, shortcut, loadSettings, saveSettings} from './session.mjs';
import {Mixer} from './audio.mjs';
import {createSurface} from './surface.mjs';

export function createScenes(root, project, bank, audio, {action, rearm, show, sync, onLimit}) {
  const $ = id => root.getElementById(id);
  const {names} = bank;
  const session = new Session(bank.bpm, bank);
  const {scenes} = session;
  const settings = loadSettings(project, session.automatic);
  if (settings) {
    session.controls = settings.controls;
    session.quantum = settings.quantum;
    $('grid').value = session.quantum;
  }
  const mixer = new Mixer(bank, onLimit, audio);
  const surface = createSurface(root, session, bank, action);
  $('grid').onchange = e => {session.quantum = Number(e.target.value);};

  function advance(at = mixer.time) {
    if (session.advance(at)) {
      mixer.commit();
      sync();
    }
  }

  function change(kind,i,key,value,fromMidi) {
    switch (kind) {
      case 'scene': {
        const now = mixer.time;
        advance(now);
        if (session.request(i,now)) {
          if (session.playing) mixer.schedule(session.pending);
          sync();
        }
        break;
      }
      case 'mute': return action('input',i,'mute',!session.controls[i].mute);
      case 'input':
        if (!fromMidi) rearm(i,key);
        session.controls[i][key] = value;
        mixer.touch(i,session.controls[i]);
        surface.input(i,key);
        surface.focus(i,key);
        if (key === 'mute' || key === 'level') surface.sync();
        break;
      case 'reset':
        rearm(i);
        if (i === undefined) session.controls = defaults(bank.automatic);
        else session.controls[i] = defaults(bank.automatic)[i];
        session.controls.forEach((v,n) => mixer.touch(n,v));
        surface.reset();
        show(i === undefined ? 'Initial settings restored' : names[i] + ' · settings restored');
        break;
    }
  }

  return {
    session, mixer, bpm:bank.bpm, monitor:settings?.monitor ?? mixer.monitor,
    midi:{read:(i,key) => session.controls[i][key], pickup:surface.pickup,
      scenes, names, gestures:surface.gestures},
    shortcut, action:change,
    play(at) {
      mixer.begin(session, at);
      session.start(at);
      return at;
    },
    stop(panic) { session.stop(panic); },
    info() {
      const {pending} = session;
      if (!pending) return;
      const beats = session.beatsLeft(mixer.time);
      const count = 'in ' + beats + (beats === 1 ? ' beat' : ' beats');
      if ($('countdown').textContent !== count) $('countdown').textContent = count;
      const warning = !bank.automatic && scenes[pending.scene].slots[3] && (session.controls[3].mute || !session.controls[3].level);
      return scenes[pending.scene].name + ' ' + count + (warning ? ' · Channel 4 muted' : '');
    },
    sync() {
      $('grid').disabled = !!session.pending;
      surface.sync();
    },
    paint() {
      advance();
      surface.paint(mixer.time,mixer.live);
      return session.playing ? mixer.master.read() : 0;
    },
    save() { saveSettings(project,session,mixer.monitor); },
  };
}
