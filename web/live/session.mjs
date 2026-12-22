/** Pure performance model. Times are AudioContext seconds, bars start at zero. */
export const songPads = ['Previous', 'Next', 'Groups', 'Focus', 'Loop'];
export const gestures = ['Stretch','Stretch','Stretch','Attack','Tone','Dub echo','I → II','Hall'];
export const scenes = [
  {name:'Orbits',      key:'O', slots:[1, 2, 3, 0, 0, 0, 0, 0]},
  {name:'Fusion',      key:'F', slots:[1, 2, 3, 0, 0, 7, 0, 0]},
  {name:'Impact',      key:'D', slots:[0, 0, 0, 4, 5, 6, 0, 9]},
  {name:'Trance',      key:'T', slots:[0, 0, 0, 4, 5, 6, 8, 9]},
  {name:'Dissolution', key:'R', slots:[1, 2, 3, 0, 0, 0, 0, 0]},
];
export const sourceId = slot => 'neb' + String(slot).padStart(2, '0');
export const previews = [1,2,3,4,5,7,8,9];
export const clamp = (n, low = 0, high = 1) => Math.min(high, Math.max(low,n));
export const choices = ['filter','space','gesture','level'];
export const LOCK = .08;
export const fields = {filter:'Filter', space:'Space', level:'Volume', mute:'Mute'};

export function defaults(automatic = false) {
  if (automatic) return Array.from({length: 8}, () =>
    ({filter: 100, space: 0, gesture: 0, level: 80, mute: false}));
  const cutoff = [85,73,91,100,69,92,76,88];
  const sends = [18,31,42,0,2,24,32,49];
  const gestures = [12,22,32,26,38,25,30,44];
  return cutoff.map((filter, i) => ({
    filter, space:sends[i], gesture:gestures[i], level:80, mute:false
  }));
}

// Fader unity at 80%, extra resolution near the original balance.
export function gainDb(level) {
  if (level <= 0) return -Infinity;
  return level > 80 ? (level - 80) * .15 : 40 * Math.log10(level / 80);
}
export const cutoffHz = amount => 100 * 200 ** (amount / 100);
const number = new Intl.NumberFormat('en-US',{maximumFractionDigits:1});
export function format(field, value) {
  if (field === 'filter') {
    const hz = cutoffHz(value);
    return hz < 1000 ? Math.round(hz) + ' Hz' : number.format(hz / 1000) + ' kHz';
  }
  if (field === 'mute') return value ? 'Muted' : 'Unmuted';
  if (field === 'level') return !value ? '−∞ dB' : (value > 80 ? '+' : '') + number.format(gainDb(value)) + ' dB';
  return Math.round(value) + '%';
}

export class Session {
  constructor(bpm, bank = {}) {
    this.scenes = bank.scenes ?? scenes;
    this.bar = 240 / bpm;
    this.quantum = 1;
    this.startTime = null;
    this.scene = 0;
    this.pending = null;
    this.silent = false;
    this.automatic = Boolean(bank.automatic);
    this.controls = defaults(this.automatic);
  }
  get playing() {return this.startTime !== null;}
  bars(now) {return this.playing ? Math.max(0, now - this.startTime) / this.bar : 0;}
  start(at) {
    if (this.playing || this.silent) return false;
    this.startTime = at;
    return true;
  }
  stop(silence = false) {
    this.startTime = null;
    this.pending = null;
    this.silent = silence;
  }
  advance(now) {
    if (!this.pending || now < this.pending.at) return false;
    this.scene = this.pending.scene;
    this.pending = null;
    return true;
  }
  request(scene, now) {
    if (!this.scenes[scene] || this.silent) return false;
    if (!this.playing) {
      this.scene = scene;
      return true;
    }
    this.advance(now);
    if (this.pending && this.pending.at - now <= LOCK) return false;
    if (this.scene === scene || this.pending?.scene === scene) {
      this.pending = null;
      return true;
    }
    const width = this.bar * this.quantum;
    const slot = Math.max(1, Math.ceil((now + LOCK - this.startTime) / width));
    this.pending = {scene, at:this.startTime + slot * width};
    return true;
  }
  beatsLeft(now) {
    return this.pending ? Math.max(1, Math.ceil((this.pending.at - now) * 4 / this.bar - 1e-8)) : 0;
  }
}

// Numbers refer to the top row even when the French keyboard sends & é " ' …
export function shortcut({key,code,shiftKey,ctrlKey,altKey,metaKey,repeat,isComposing}) {
  if (ctrlKey || altKey || metaKey || repeat || isComposing) return;
  if (shiftKey && key === 'Escape') return ['panic'];
  if (shiftKey && key.toLowerCase() === 'r') return ['take'];
  if (/^(Digit|Numpad)[1-8]$/.test(code)) return ['mute', Number(code.at(-1)) - 1];
  if (shiftKey) return;
  if (code === 'Space') return ['transport'];
  const scene = scenes.findIndex(s => s.key === key.toUpperCase());
  if (scene !== -1) return ['scene', scene];
}

// Performance controls belong to the local player. Never change a project
// revision, persist the transport, or restore a mute on a different arrangement.
export function loadSettings(project, automatic) {
  try {
    const state = JSON.parse(localStorage.getItem('antipode.live.v1.' + project.id));
    if (state?.revision !== project.revision || ![1,2,4,8].includes(state.quantum)
      || !Number.isFinite(state.monitor) || state.monitor < 0 || state.monitor > 1
      || !Array.isArray(state.controls) || state.controls.length !== 8) return;
    // A prepared bank can replace automatic scenes without a project edit.
    // Older sessions did not store their bank type.
    if (automatic !== undefined && state.automatic !== undefined && state.automatic !== automatic) return;
    if (state.controls.every(c => typeof c?.mute === 'boolean' &&
        choices.every(key => Number.isInteger(c[key]) && c[key] >= 0 && c[key] <= 100))) return state;
  } catch { /* Storage is optional. */ }
}

export function saveSettings(project, session, monitor) {
  try {
    const {controls, quantum, automatic} = session;
    localStorage.setItem('antipode.live.v1.' + project.id,
      JSON.stringify({revision:project.revision, controls, quantum, monitor, automatic}));
  } catch { /* A private browser may disable persistence. */ }
}
