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
export const knobRows = ['filter','space','gesture'];
export const choices = [...knobRows,'level'];
const LOCK = .08;
export const fields = {filter:'Filter', space:'Space', level:'Volume', mute:'Mute'};
// Absolute channel in a scene, song or group bank, independent of the current page.
export const morphSourceIndex = 7;

// Focus follows the three physical rows. The faders always control level.
export const effects = [
  ['filter', 'Filter', 100], ['highpass', 'Low cut'], ['q', 'Resonance'],
  ['eqLow', 'Lows', 50], ['eqMid', 'Mids', 50], ['eqHigh', 'Highs', 50],
  ['pan', 'Pan', 50], ['pitch', 'Pitch', 50],

  ['space', 'Space'], ['dub', 'Dub'], ['delay', 'Delay'], ['delayBeats', 'Division', 40],
  ['feedback', 'Feedback', 47], ['phaser', 'Phaser'], ['flanger', 'Flanger'], ['grain', 'Sweep'],

  ['freeze', 'Freeze'], ['morph', 'Morph'], ['rift', 'Rift'], ['gong', 'Gong'],
  ['cloud', 'Cloud'], ['spectre', 'Spectre'], ['warp', 'Warp'], ['resonator', 'Resonator'],
].map(([key, label, initial = 0]) => ({key, label, initial}));

// Click a Focus caption to adjust these. All remain assignable in Mix and saved plans.
export const trimsByEffect = {
  cloud: [
    {key: 'cloudSize', label: 'Size', initial: 26},
    {key: 'cloudDensity', label: 'Density', initial: 39},
    {key: 'cloudSpray', label: 'Spread', initial: 35},
  ],
  resonator: [
    {key: 'resonatorRoot', label: 'Root', initial: 18},
    {key: 'resonatorChord', label: 'Chord', initial: 0},
  ],
};
const trims = Object.values(trimsByEffect).flat();
export const assignableEffects = [...effects, ...trims];
export function validTrim(key, value) {
  return Number.isInteger(value) && value >= 0 && value <= 100 && trims.some(trim => trim.key === key);
}
export const initialParams = {level: 80, ...Object.fromEntries(assignableEffects.map(e => [e.key, e.initial]))};
export function defaults(automatic = false) {
  if (automatic) return Array.from({length: 8}, () =>
    ({...initialParams, gesture: 0, mute: false}));
  const cutoff = [85,73,91,100,69,92,76,88];
  const sends = [18,31,42,0,2,24,32,49];
  const gestures = [12,22,32,26,38,25,30,44];
  return cutoff.map((filter, i) => ({
    ...initialParams, filter, space:sends[i], gesture:gestures[i], mute:false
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
    this.slots = this.scenes[0].slots;
    this.locked = this.slots.map((slot,i) => Boolean(slot && bank.locked?.[i]));
    this.macros = bank.macros;
    this.bar = 240 / bpm;
    this.quantum = 1;
    this.startTime = null;
    this.scene = 0;
    this.pending = null;
    this.silent = false;
    this.automatic = Boolean(bank.automatic);
    this.controls = defaults(this.automatic);
    this.gestures = bank.gestures ?? gestures;
    this.index = Math.max(0, bank.previews?.findIndex(Boolean) ?? 0);
    this.focus = false;
  }
  // Focus changes the knob destinations only. Each fader and mute keeps its column.
  control(column, field) {
    const row = knobRows.indexOf(field);
    if (!this.focus || row < 0) {
      const key = field === 'gesture' ? this.macros?.[column] ?? field : field;
      return {index:column, key, label:fields[field] ?? this.gestures[column]};
    }
    const {key, label} = effects[row * 8 + column];
    // Automatic banks and the sixth prepared channel already have a Dub send.
    const echo = key === 'dub' && (this.automatic || this.index === 5);
    return {index:this.index, key:echo ? 'gesture' : key, label};
  }
  read(column, field) {
    const {index, key} = this.control(column, field);
    return this.controls[index][key];
  }
  resetEffects(index) {
    const {level, mute} = this.controls[index];
    Object.assign(this.controls[index], defaults(this.automatic)[index], {level, mute});
    delete this.controls[index].cloudLegacy;
  }
  navigate(kind, by) {
    if (kind === 'track') this.index = clamp(this.index + by, 0, this.controls.length - 1);
    if (kind === 'focus') this.focus = !this.focus;
    if (kind === 'bank') this.focus = by > 0;
    if (kind === 'select') {
      this.focus = !this.focus || this.index !== by;
      this.index = by;
    }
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
    this.applyLaunch(this.pending);
    this.pending = null;
    return true;
  }
  // A held voice belongs to the strip, even after several scene changes.
  // Refer to the live controls so edits during the countdown survive a reset.
  launch(scene, original) {
    const plan = {scene};
    if (original) plan.controls = defaults(this.automatic);
    if (this.locked.some(Boolean)) {
      plan.locked = [...this.locked];
      plan.slots = this.scenes[scene].slots.map((slot,i) => {
        if (!plan.locked[i]) return slot;
        if (original) plan.controls[i] = this.controls[i];
        return this.slots[i];
      });
    }
    return plan;
  }
  applyLaunch(plan) {
    this.scene = plan.scene;
    this.slots = plan.slots ?? this.scenes[plan.scene].slots;
    if (plan.controls) this.controls = plan.controls;
  }
  toggleLock(index, now) {
    if (!this.slots[index] || this.silent || (this.pending && this.pending.at - now <= LOCK)) return false;
    this.locked[index] = !this.locked[index];
    if (this.pending) {
      const {scene, at, controls} = this.pending;
      this.pending = {...this.launch(scene, Boolean(controls)), at};
    }
    return true;
  }
  request(scene, now, original = false) {
    if (!this.scenes[scene] || this.silent) return false;
    if (!this.playing) {
      this.applyLaunch(this.launch(scene,original));
      return true;
    }
    this.advance(now);
    if (this.pending && this.pending.at - now <= LOCK) return false;
    // Tapping the current scene can bring a previously held clip back in sync.
    const unchanged = scene === this.scene && this.slots.every((slot,i) =>
      this.locked[i] || slot === this.scenes[scene].slots[i]);
    if (!original && (unchanged || this.pending?.scene === scene)) {
      this.pending = null;
      return true;
    }
    const width = this.bar * this.quantum;
    const slot = Math.max(1, Math.ceil((now + LOCK - this.startTime) / width));
    this.pending = {...this.launch(scene,original), at:this.startTime + slot * width};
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

// Old nonzero Cloud values mean a straight wet/dry blend. Preserve them through
// unrelated edits and saves until a release to zero or an explicit effects reset.
export const cloudVersion = 2;
export function restoreCloud(params, saved, version) {
  if (params.cloud && (version !== cloudVersion || saved?.cloudLegacy === true)) params.cloudLegacy = true;
}

// Performance controls belong to the local player. Never change a project
// revision, persist the transport, or restore a mute on a different arrangement.
export function loadSettings(project, automatic) {
  try {
    const {cloudVersion: version, ...state} = JSON.parse(localStorage.getItem('antipode.live.v1.' + project.id)) ?? {};
    if (state.revision !== project.revision || ![1,2,4,8].includes(state.quantum)
      || !Number.isFinite(state.monitor) || state.monitor < 0 || state.monitor > 1
      || !Array.isArray(state.controls) || state.controls.length !== 8) return;
    // A prepared bank can replace automatic scenes without a project edit.
    // Older sessions did not store their bank type.
    if (automatic !== undefined && state.automatic !== undefined && state.automatic !== automatic) return;
    // Older mixes have only the three macros, fader and mute.
    const controls = defaults(automatic ?? state.automatic);
    for (const [i, saved] of state.controls.entries()) {
      if (typeof saved?.mute !== 'boolean') return;
      controls[i].mute = saved.mute;
      for (const key of Object.keys(controls[i])) {
        if (key === 'mute' || (!choices.includes(key) && !Object.hasOwn(saved, key))) continue;
        const value = saved[key];
        if (!Number.isInteger(value) || value < 0 || value > 100) return;
        controls[i][key] = value;
      }
      restoreCloud(controls[i], saved, version);
    }
    return {...state, controls};
  } catch { /* Storage is optional. */ }
}

export function saveSettings(project, session, monitor) {
  try {
    const {controls, quantum, automatic} = session;
    localStorage.setItem('antipode.live.v1.' + project.id,
      JSON.stringify({revision:project.revision, controls, quantum, monitor, automatic, cloudVersion}));
  } catch { /* A private browser may disable persistence. */ }
}
