import {barSeconds} from '../audio.js';
import {clamp, knobRows as rows, shortcut, songPads as pads, validTrim} from './session.mjs';
import {assignableEffects, bankChannels, bindKnob, effects, loadSet, resetChannel, saveSet} from './set.mjs';
import {SongMixer} from './song-audio.mjs';
import {createSongSurface} from './song-surface.mjs';
import {editGroups} from './groups.mjs';

export {rows};
const keys = ['PageUp', 'PageDown', 'g', 'f', 'b'];

export function songShortcut(event) {
  const intent = shortcut(event);
  if (intent && intent[0] !== 'scene') return intent;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat || event.isComposing) return;
  const index = keys.findIndex(k => k.toLowerCase() === event.key.toLowerCase());
  if (index >= 0) return ['scene', index];
}

export function loopAt(seconds, bars, project) {
  const bar = barSeconds(project);
  const last = Math.ceil(project.bars / bars) - 1;
  const block = clamp(Math.floor(seconds / bar / bars + 1e-9), 0, last);
  return {start:block * bars * bar, end:Math.min(project.bars, (block+1)*bars) * bar};
}

// Physical column numbers are local to the current bank. In Focus, only
// the three encoder rows follow the selected channel, never the faders.
export class Console {
  constructor(set) {
    this.set = set;
    this.pages = Math.ceil(set.tracks.length / 8);
    this.bank = this.trackBank = this.index = 0;
    this.trackIndex = this.groupIndex = 0;
    this.focus = false;
  }
  get groups() { return this.bank === this.pages; }
  get visible() { return bankChannels(this.set,this.bank); }
  get selected() { return this.visible[this.index]; }
  page(bank, index) {
    const wasGroups = this.groups;
    if (wasGroups) this.groupIndex = this.index;
    else this.trackIndex = this.index;
    this.bank = clamp(bank, 0, this.pages);
    if (!this.groups) this.trackBank = this.bank;
    const recall = this.groups ? this.groupIndex : wasGroups ? this.trackIndex : 0;
    this.index = clamp(index ?? recall, 0, this.visible.length - 1);
  }
  step(by) {
    if (this.groups) return this.page(this.bank,this.index+by);
    const n = clamp(this.bank*8 + this.index + by, 0, this.set.tracks.length - 1);
    this.page(Math.floor(n/8), n%8);
  }
  control(i, field) {
    const channel = this.visible[i];
    if (field === 'level') return channel && {channel, key:'level', label:'Volume', initial:80};
    const row = rows.indexOf(field);
    const effect = this.focus ? effects[row*8+i] : assignableEffects.find(e => e.key === channel?.knobs[row]);
    if (effect) return {channel:this.focus ? this.selected : channel, ...effect};
  }
  describe(row,i,focusButtons = false) {
    if (row === 5) return {name:i === 2 && this.groups ? 'Tracks' : pads[i], key:['←','→','Grp','Focus','Loop'][i]};
    const c = this.control(i,rows[row] ?? 'level');
    if (!c) return {name:'Unused',key:''};
    const button = focusButtons ? 'Focus · 2× Mute' : 'Mute';
    const name = c.channel.name + ' · ' + (row === 4 ? button : c.label);
    return {name, key:'', effect:c.key};
  }
}

export function createSong(root, project, buffers, audio, {action, rearm, show, onLimit, onEnded}) {
  if (!project.tracks.some(t => t.starts.length)) throw Error('Place a clip on the timeline to play the song.');
  const missing = project.tracks.find(t => t.starts.length && !buffers.has(t.id));
  if (missing) throw Error('Missing audio · ' + missing.name);
  const set = loadSet(project);
  const desk = new Console(set);
  // Start on the eight faders only when they cover the entire arrangement.
  if (set.tracks.every(t => t.group !== null)) desk.page(desk.pages);
  const mixer = new SongMixer({audio,project,buffers,set,onEnded,onLimit});
  const session = {playing:false, silent:false};
  const surface = createSongSurface(root, project, buffers, desk, mixer, action, rows, pads);
  let timer;
  function save() {
    clearTimeout(timer);
    if (!saveSet(project,set)) show('Temporary settings · Storage unavailable',6000);
  }
  function changed() {
    clearTimeout(timer);
    timer = setTimeout(save,400);
  }
  function rebuild(dialsOnly = false) {
    if (dialsOnly) rows.forEach(field => rearm(undefined,field));
    else rearm();
    surface.build();
  }
  function organize() {
    if (root.querySelector('dialog[open]')) return;
    editGroups(root,set,() => {
      mixer.sync();
      changed();
      desk.page(set.tracks.some(t => t.group !== null) ? desk.pages : desk.trackBank);
      rebuild();
    },project.id);
  }
  function navigation(kind,by) {
    const previousBank = desk.bank;
    if (kind === 'track') desk.step(by);
    if (kind === 'bank') {
      if (desk.groups || desk.bank+by < 0 || desk.bank+by >= desk.pages) return;
      desk.page(desk.bank+by);
    }
    if (kind === 'focus') desk.focus = !desk.focus;
    rebuild(previousBank === desk.bank);
  }
  function pad(index) {
    if (index < 2) return navigation('bank',index ? 1 : -1);
    if (index === 2) {
      if (!desk.groups && !set.tracks.some(t => t.group !== null)) return organize();
      desk.page(desk.groups ? desk.trackBank : desk.pages);
      rebuild();
    }
    if (index === 3) navigation('focus');
    if (index === 4) {
      mixer.setLoop(mixer.loop ? null : loopAt(mixer.position(),surface.length(),project));
      surface.sync();
    }
  }
  function update(kind,i,field,value,fromMidi) {
    const channel = desk.visible[i];
    switch (kind) {
      case 'scene': return pad(i);
      case 'groups': return organize();
      case 'select':
        if (!channel) return;
        desk.focus = !desk.focus || desk.index !== i;
        desk.index = i;
        return rebuild(true);
      case 'bind':
        bindKnob(channel,rows.indexOf(field),value);
        desk.index = i;
        changed();
        return rebuild(true);
      case 'seek': {
        const {loop} = mixer;
        if (loop && (i < loop.start || i >= loop.end)) mixer.setLoop(null);
        mixer.seek(i);
        return surface.sync();
      }
      case 'length':
        if (mixer.loop) mixer.setLoop(loopAt(mixer.position(),surface.length(),project));
        return surface.sync();
      case 'clearSolo':
        for (const c of [...set.tracks,...set.groups]) c.solo = false;
        mixer.sync();
        return surface.sync();
      case 'mute': case 'solo':
        if (!channel) return;
        channel[kind] = !channel[kind];
        mixer.touch(channel);
        changed();
        return surface.sync();
      case 'trim': case 'input': {
        const trim = kind === 'trim';
        if (trim && (!desk.focus || desk.index !== i || !validTrim(field,value))) return;
        const control = trim ? {channel:desk.selected, key:field} : desk.control(i,field);
        if (!control) return;
        if (!fromMidi && !trim) rearm(i,field);
        const {channel, key} = control;
        const previous = channel.params[key];
        channel.params[key] = value;
        try { mixer.touch(channel); }
        catch (error) {
          channel.params[key] = previous;
          show(error.message,6000);
          return;
        }
        if (key === 'cloud' && value === 0) delete channel.params.cloudLegacy;
        if (trim) surface.sync();
        else surface.input(i,field);
        changed();
        break;
      }
      case 'reset':
        return surface.askReset();
      case 'restore':
        for (const c of [...set.tracks, ...set.groups]) {
          if (!i || c === i) resetChannel(c,project.tracks.find(t => t.id === c.id)?.muted);
        }
        mixer.sync();
        changed();
        rebuild();
        show(i ? 'Channel reset' : 'Arrangement mix restored');
        break;
    }
  }
  return {
    session, mixer, bpm:project.bpm, monitor:set.monitor, shortcut:songShortcut, action:update,
    midi:{
      read:(i,field) => {
        const c = desk.control(i,field);
        return c ? c.channel.params[c.key] : 0;
      },
      focused:() => desk.focus,
      describe:(row,i,focusButtons) => desk.describe(row,i,focusButtons),
      pickup:surface.pickup, navigation,
    },
    play(at) {
      const cursor = mixer.position();
      const start = mixer.play(cursor >= mixer.duration ? 0 : cursor,at);
      session.playing = true;
      return start;
    },
    stop(panic,ended) {
      session.playing = false;
      session.silent = panic;
      if (ended) mixer.seek(0);
    },
    info:surface.info, sync:surface.sync, paint:surface.paint, save,
  };
}
