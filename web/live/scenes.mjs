import {Session, defaults, knobRows, shortcut, loadSettings, saveSettings, validTrim} from './session.mjs';
import {Mixer} from './audio.mjs';
import {createSurface} from './surface.mjs';

export function createScenes(root, project, bank, audio, {action, rearm, show, sync, start, onLimit}) {
  const $ = id => root.getElementById(id);
  const {names} = bank;
  const session = new Session(bank.bpm, bank);
  const {scenes} = session;
  // An eight-column bank can replace automatic regions without a project edit.
  // Keep the previous faders and mutes available if the bank is removed.
  const mix = bank.version === 2 ? {...project, id:project.id + '.matrix'} : project;
  const settings = loadSettings(mix, session.automatic);
  const monitor = settings?.monitor ?? loadSettings(project)?.monitor;
  if (settings) {
    session.controls = settings.controls;
    session.quantum = settings.quantum;
    $('grid').value = session.quantum;
  }
  const mixer = new Mixer(bank, onLimit, audio);
  const surface = createSurface(root, session, bank, action);
  $('grid').onchange = e => {session.quantum = Number(e.target.value);};

  function showOriginalMix() {
    // Pickup for held strips must stay caught while the other faders reset.
    if (!session.locked.some(Boolean)) rearm();
    else {
      session.locked.forEach((held,i) => {
        if (held) return;
        rearm(i,'level');
        if (!session.focus) rearmKnobs(i);
      });
      if (session.focus && !session.locked[session.index]) rearmKnobs();
    }
    surface.reset();
    show('Original mix · ' + scenes[session.scene].name,1500);
  }

  function advance(at = mixer.time) {
    const pending = session.pending;
    if (!session.advance(at)) return;
    mixer.commit();
    if (pending.controls) showOriginalMix();
    sync();
  }

  function rearmKnobs(column) {
    for (const field of knobRows) rearm(column,field);
  }

  function navigate(kind, by) {
    const {index, focus} = session;
    session.navigate(kind, by);
    if (focus === session.focus && index === session.index) return;
    if (focus || session.focus) {
      rearmKnobs();
      surface.dials();
    }
    surface.selection();
  }

  let padLaunch;
  function change(kind,i,field,value,fromMidi) {
    const now = mixer.time;
    advance(now);
    switch (kind) {
      case 'scene': case 'sceneOriginal': {
        const original = kind === 'sceneOriginal';
        // A second tap can upgrade a queued launch, never requeue one that just landed.
        const late = fromMidi && original && padLaunch && padLaunch !== session.pending;
        const accepted = !late && session.request(i,now,original);
        padLaunch = fromMidi && !original ? session.pending : null;
        if (!accepted) {
          if (late || (original && session.pending)) show('Scene locked · Double-tap earlier',1500);
          return;
        }
        if (session.playing) {
          try { mixer.schedule(session.pending); }
          catch (error) {
            session.pending = null;
            show(error.message,6000);
          }
        } else if (original) {
          showOriginalMix();
          start();
        }
        sync();
        break;
      }
      case 'lock': {
        const previous = session.pending;
        if (!session.toggleLock(i,now)) {
          if (previous) show('Too close to the downbeat · Try again',1500);
          return;
        }
        if (previous) {
          if (padLaunch === previous) padLaunch = session.pending;
          try { mixer.schedule(session.pending); }
          catch (error) {
            session.locked[i] = !session.locked[i];
            session.pending = padLaunch = null;
            sync();
            return show(error.message,6000);
          }
        }
        sync();
        show(names[i] + (session.locked[i] ? ' · Locked' : ' · Unlocked'),1200);
        break;
      }
      case 'mute': return action('input',i,'mute',!session.controls[i].mute);
      case 'focus': case 'select': return navigate(kind,i);
      case 'trim': case 'input': {
        const trim = kind === 'trim';
        if (trim && (!session.focus || session.index !== i || !validTrim(field,value))) return;
        if (!fromMidi && !trim) rearm(i,field);
        const {index,key} = trim ? {index:i, key:field} : session.control(i,field);
        const channel = session.controls[index];
        const previous = channel[key];
        channel[key] = value;
        try { mixer.touch(index,channel); }
        catch (error) {
          channel[key] = previous;
          show(error.message,6000);
          return;
        }
        if (key === 'cloud' && value === 0) delete channel.cloudLegacy;
        if (trim) return surface.sync();
        surface.input(i,field);
        surface.readout(i,field);
        if (key === 'mute' || key === 'level') surface.sync();
        break;
      }
      case 'resetEffects': {
        const index = i ?? (session.focus ? session.index : undefined);
        if (index === undefined) return show('Focus a channel before resetting effects');
        session.resetEffects(index);
        mixer.touch(index,session.controls[index]);
        if (!session.focus || session.index === index) {
          rearmKnobs(session.focus ? undefined : index);
          surface.reset();
        }
        show(names[index] + ' · Effects reset');
        break;
      }
      case 'reset':
        if (i === undefined || !session.focus) rearm(i);
        else {
          if (session.index === i) rearmKnobs();
          rearm(i,'level');
        }
        defaults(session.automatic).forEach((channel,n) => {
          if (i !== undefined && i !== n) return;
          Object.assign(session.controls[n],channel);
          delete session.controls[n].cloudLegacy;
          mixer.touch(n,channel);
        });
        surface.reset();
        show(i === undefined ? 'Initial settings restored' : names[i] + ' · settings restored');
        break;
    }
  }

  return {
    session, mixer, bpm:bank.bpm, monitor:monitor ?? mixer.monitor,
    midi:{
      scenes, names, navigation:navigate, pickup:surface.pickup, beforeInput:advance,
      focused:() => session.focus,
      read:(i,field) => session.read(i,field),
      describe(row,i) {
        if (!knobRows[row]) return;
        const {index,key,label} = session.control(i,knobRows[row]);
        return {name:names[index] + ' · ' + label, key:'', effect:key};
      },
    },
    shortcut, action:change,
    play(at) {
      mixer.begin(session, at);
      session.start(at);
      return at;
    },
    stop(panic) {
      advance();
      session.stop(panic);
    },
    info() {
      const {pending} = session;
      if (!pending) return;
      const beats = session.beatsLeft(mixer.time);
      const scene = scenes[pending.scene];
      const count = (pending.controls ? 'Original · in ' : 'in ') + beats + (beats === 1 ? ' beat' : ' beats');
      if ($('countdown').textContent !== count) $('countdown').textContent = count;
      const kick = session.controls[3];
      const warning = !pending.controls && !bank.automatic && (pending.slots ?? scene.slots)[3] && (kick.mute || !kick.level);
      return scene.name + ' · ' + count + (warning ? ' · Channel 4 muted' : '');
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
    save() { saveSettings(mix,session,mixer.monitor); },
  };
}
