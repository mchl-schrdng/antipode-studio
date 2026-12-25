// The Mac bridge maps the optional DAW input to the same CCs as preset 16.
// Web MIDI uses the primary input only.
const rows = ['level', 'filter', 'space', 'gesture'];
const transport = ['transport', 'take', 'panic'];
const shortcuts = {
  106: ['bank', -1], 107: ['bank', 1], // Page ↑ ↓
  103: ['track', -1], 102: ['track', 1], // Track ← →
  65: ['focus'], // Solo/Arm
};
const lost = 'Controller disconnected · Use the keyboard';
const busy = 'Another window is using the Launch Control.';
const percent = raw => Math.round(raw * 100 / 127);

function primaryInput(input) {
  const name = input.name || '';
  return input.state === 'connected' && !/DAW|DIN|MIDIIN[ _-]*2/i.test(name)
    && /(?:launch[ _-]*control|lc)[ _-]*xl[ _-]*(?:mk[ _-]*)?3(?!\d)/i.test(name);
}

// Keep the lock for the lifetime of the selected port, never during discovery.
function claim(locks) {
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    locks.request('antipode-launch-control', {ifAvailable:true}, lock => {
      if (!lock) return reject(new Error(busy));
      return new Promise(release => resolve(release));
    }).catch(reject);
  });
}

async function native(action, fields, fetch) {
  let response, body;
  try {
    response = await fetch('/api/live/midi', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,...fields}), mode:'same-origin',
      signal:AbortSignal.timeout(4000), keepalive:action === 'disconnect',
    });
    body = await response.json();
  } catch {
    throw new Error('The local MIDI service is not responding.');
  }
  if (!response.ok || body?.error) throw new Error(body?.error || 'Could not access MIDI.');
  return body;
}

export class LaunchControl {
  #ports = new Map();
  #link = null;
  #scan = 0;
  #last = new Map();
  #caught = new Set();
  #buttons = new Map();
  #ranges = new Map();
  #pickup = null;
  #monitor = false;
  #buttonMode = 'press';

  constructor({read, action, navigation, beforeInput, channelButton, cloudFocus, status = () => {}, report = () => {}},
              {navigator = globalThis.navigator, fetch = globalThis.fetch} = {}) {
    this.read = read;
    this.beforeInput = beforeInput;
    this.action = action;
    this.channelButton = channelButton;
    this.cloudFocus = cloudFocus;
    this.navigation = navigation;
    this.status = status;
    this.report = report;
    this.navigator = navigator;
    this.post = (action, fields) => native(action, fields, fetch);
  }

  get connected() {return !!this.#link?.ready;}
  get webAvailable() {return typeof this.navigator?.requestMIDIAccess === 'function';}
  // The DAW layer always sends releases. Keep the saved preset mode intact.
  get buttonMode() {return this.#link?.daw ? 'press' : this.#buttonMode;}
  get toggle() {return this.buttonMode === 'toggle';}
  set toggle(value) {this.buttonMode = value ? 'toggle' : 'press';}
  set buttonMode(mode) {
    if (mode === this.#buttonMode || !['press', 'toggle', 'mixed'].includes(mode)) return;
    this.#buttonMode = mode;
    this.#buttons.clear();
  }
  get monitor() {return this.#monitor;}
  set monitor(value) {
    if (this.#monitor === !!value) return;
    this.#monitor = !!value;
    this.#ranges.clear();
    this.#buttons.clear();
    this.rearm();
  }

  #notify(message = '') {
    const {name = '', source = '', daw = false} = this.#link || {};
    this.status({connected:this.connected, name, source, daw, message, pickup:this.#pickup});
  }

  async scan(source = 'mac', {daw = false} = {}) {
    if (this.#link) throw new Error('Disconnect the controller before scanning again.');
    const scan = ++this.#scan;
    this.#ports.clear();
    let devices;
    if (source === 'web') {
      if (!this.webAvailable) throw new Error('Web MIDI is unavailable in this browser.');
      try {
        const access = await this.navigator.requestMIDIAccess({sysex:false});
        devices = [...access.inputs.values()].filter(primaryInput);
      } catch {
        throw new Error('Web MIDI access denied. Check your browser permissions.');
      }
    } else {
      const result = await this.post('scan', daw ? {daw:true} : {});
      devices = result.devices.filter(d => !d.daw);
      if (daw) devices.push(...result.devices.filter(d => d.daw === true));
    }
    if (scan !== this.#scan) return [];
    for (const device of devices) this.#ports.set(device.id, {source, device});
    return devices.map(({id,name,daw}) => daw && source === 'mac' ? {id,name,daw:true} : {id,name});
  }

  async connect(id) {
    if (this.#link) throw new Error('A MIDI connection is already active.');
    const port = this.#ports.get(id);
    if (!port) throw new Error('Scan for and select a Launch Control XL 3.');
    const {source, device} = port;
    const link = {source, name:device.name, daw:source === 'mac' && device.daw === true};
    this.#link = link;
    try {
      link.release = await claim(this.navigator?.locks);
      if (this.#link !== link) throw new Error('Connection canceled.');
      if (source === 'web') {
        if (!primaryInput(device)) throw new Error(lost);
        try {
          await device.open();
        } catch {
          throw new Error('Could not open this MIDI input.');
        }
        link.close = () => {
          device.onmidimessage = device.onstatechange = null;
          return device.close();
        };
        if (!primaryInput(device)) throw new Error(lost);
        device.onmidimessage = event => {
          if (this.#link === link) this.feed(event.data);
        };
        device.onstatechange = () => {
          if (this.#link === link && (!primaryInput(device) || device.connection === 'closed')) {
            this.disconnect(lost);
          }
        };
      } else {
        const fields = {id};
        if (this.navigation || link.daw) fields.navigation = true;
        if (link.daw) fields.daw = true;
        const {token,cloudLed} = await this.post('connect', fields);
        link.close = () => this.post('disconnect', {token});
        // Use the existing poll so the indicator never competes with MIDI input.
        const indicator = link.daw && cloudLed === true && this.cloudFocus;
        link.poll = () => this.post('poll', indicator ? {token,cloudFocus:!!indicator()} : {token});
      }
      if (this.#link !== link) throw new Error('Connection canceled.');
      this.#buttons.clear();
      this.rearm();
      link.ready = true;
      this.#notify();
      if (link.poll) this.#listen(link);
    } catch (error) {
      if (this.#link === link) this.#link = null;
      await this.#close(link);
      throw error;
    }
  }

  async #listen(link) {
    try {
      while (this.#link === link) {
        const {events} = await link.poll();
        for (const bytes of events) {
          if (this.#link !== link) return;
          this.feed(bytes);
        }
      }
    } catch {
      if (this.#link === link) await this.disconnect(lost);
    }
  }

  async #close(link) {
    try {
      await link.close?.();
    } catch {
      // Unplugged ports may already be gone. The local service also expires abandoned leases.
    } finally {
      link.release?.();
    }
  }

  async disconnect(message = '') {
    const link = this.#link;
    this.#link = null;
    this.#scan++;
    this.#ports.clear();
    this.#monitor = false;
    this.#ranges.clear();
    this.#buttons.clear();
    this.#pickup = null;
    this.rearm();
    this.#notify(message);
    // If disconnect races an open(), connect() releases the late handle itself.
    if (link?.ready) await this.#close(link);
  }

  // A mouse edit re-arms only that parameter, preserving the other hand's mix.
  rearm(index, field) {
    for (const cc of this.#last.keys()) {
      if (index !== undefined && (cc - 5) % 8 !== index) continue;
      if (field !== undefined && rows[Math.floor((cc - 5) / 8)] !== field) continue;
      this.#last.delete(cc);
      this.#caught.delete(cc);
    }
    if (this.#pickup && (index === undefined || index === this.#pickup.index)
        && (field === undefined || field === this.#pickup.field)) {
      this.#pickup = null;
      this.#notify();
    }
  }

  feed(data) {
    if (data?.length !== 3 || data[0] !== 0xbf) return;
    const [,cc,raw] = data;
    if (!Number.isInteger(cc) || cc < 5 ||
        !Number.isInteger(raw) || raw < 0 || raw > 127) return;
    const shortcut = shortcuts[cc];
    if (cc > 52 && (!shortcut || !this.navigation || this.#monitor)) return;
    if (this.#monitor) {
      const previous = this.#ranges.get(cc);
      const min = Math.min(previous?.min ?? raw, raw);
      const max = Math.max(previous?.max ?? raw, raw);
      this.#ranges.set(cc, {min,max});
      this.report({channel:16,cc,value:raw,min,max});
      return;
    }
    if (cc >= 37) {
      const pressed = raw !== 0;
      // A latched button can send zero on its first press after connecting.
      // Track and Page always send a press followed by a release.
      if (this.#buttons.get(cc) === pressed) return;
      this.#buttons.set(cc, pressed);
      // The gesture handler needs both edges of the buttons directly below the faders.
      if (cc < 45 && this.channelButton) return this.channelButton(cc - 37, pressed, this.toggle);
      const toggle = this.toggle || (cc >= 45 && this.buttonMode === 'mixed');
      const latched = toggle && (!shortcut || shortcut[0] === 'focus');
      if (!pressed && !latched) return;
      if (shortcut) this.navigation(...shortcut);
      else if (cc < 45) this.action('mute', cc - 37);
      else if (cc < 50) this.action('scene', cc - 45);
      else this.action(transport[cc - 50]);
      return;
    }

    // A scheduled scene can change the pickup target before the next paint.
    this.beforeInput?.();
    const index = (cc - 5) % 8;
    const field = rows[Math.floor((cc - 5) / 8)];
    const previous = this.#last.get(cc);
    if (raw === previous) return;
    this.#last.set(cc, raw);
    const value = percent(raw);
    if (!this.#caught.has(cc)) {
      const target = this.read(index, field);
      const goal = Math.round(target * 127 / 100);
      const crossed = previous !== undefined && (previous - goal) * (raw - goal) <= 0;
      if (!crossed && Math.abs(raw - goal) > 2) {
        this.#pickup = {index,field,value,target};
        this.#notify();
        return;
      }
      this.#caught.add(cc);
    }
    if (this.#pickup?.index === index && this.#pickup.field === field) {
      this.#pickup = null;
      this.#notify();
    }
    this.action('input', index, field, value);
  }
}

// Probe the decoder only. No port, audio graph or live control state is shared.
// The expected layout is independent of the decoder's row and transport tables.
export function checkMapping() {
  const strip = fn => Array.from({length:8}, (_,i) => fn(i));
  const expected = [
    ...['level','filter','space','gesture'].flatMap(field => strip(i => ['input',i,field,80])),
    ...strip(i => ['mute',i]),
    ...Array.from({length:5}, (_,i) => ['scene',i]),
    ['transport'], ['take'], ['panic'],
  ];
  const failed = [];
  for (const [offset, target] of expected.entries()) {
    const cc = 5 + offset;
    const events = [];
    const probe = new LaunchControl({
      read: () => 80,
      action: (...args) => events.push(args),
    }, {navigator:null, fetch:null});
    const send = value => probe.feed([0xbf,cc,value]);
    try {
      const continuous = target[0] === 'input';
      const value = continuous ? 102 : 127;
      probe.feed([0xbe,cc,value]); // Wrong channel, even at the pickup point.
      probe.feed([0x9f,cc,value]); // A note is not a controller.
      if (continuous) send(0); // Keep the software value until pickup.
      if (events.length) {
        failed.push(cc);
        continue;
      }
      send(value);
      send(value);
      if (!continuous) send(0);
      const [event] = events;
      if (events.length !== 1 || event.length !== target.length ||
          target.some((arg, i) => event[i] !== arg)) failed.push(cc);
    } catch {
      failed.push(cc); // Keep the remaining controls diagnosable.
    }
  }
  return {checked:expected.length, passed:expected.length - failed.length, failed};
}
