import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LaunchControl, checkMapping} from '../web/live/midi.mjs';

function surface(platform, navigation, cloudFocus) {
  const events = [], statuses = [], reports = [];
  const controls = Array.from({length:8}, () => ({level:80, filter:80, space:80, gesture:80}));
  const midi = new LaunchControl({
    navigation, cloudFocus,
    read: (i,key) => controls[i][key],
    action(...args) {
      events.push(args);
      const [type,i,key,value] = args;
      if (type === 'input') controls[i][key] = value;
    },
    status: info => statuses.push(info),
    report: info => reports.push(info),
  }, platform);
  const send = (cc,...values) => values.forEach(raw => midi.feed([0xbf,cc,raw]));
  return {midi, controls, events, statuses, reports, send};
}

test('mode 16 accepts only complete CC 5 to 52 on the sixteenth channel', () => {
  const {midi, events, statuses} = surface();
  for (const data of [
    null, [], [0xf8], [0xfe], [0xbf,5], [0xbf,5,0,1], [0xb0,5,102], [0xbe,37,127],
    [0x9f,45,127], [0xbf,4,0], [0xbf,53,127], [0xbf,116,127], [0xbf,118,127],
    [0xbf,65,127], [0xbf,102,127], [0xbf,103,127], [0xbf,106,127], [0xbf,107,127],
    [0xbf,5,-1], [0xbf,5,128], [0xbf,5.5,102], [0xbf,5,NaN], [0xbf,5,'102'],
  ]) midi.feed(data);
  assert.deepEqual(events, []);
  assert.deepEqual(statuses, []);
});

test('all shortcuts stay silent during calibration and Momentary ignores releases', () => {
  const commands = [];
  const {midi, send, reports, events} = surface(undefined, (...args) => commands.push(args));
  const buttons = [106, 107, 103, 102, 65];
  midi.monitor = true;
  for (const cc of buttons) send(cc, 127, 0);
  assert.deepEqual(reports, []);
  midi.monitor = false;
  for (const cc of [53, 63, 66, 104, 116, 118]) send(cc, 127, 0);
  midi.feed([0xbe, 107, 127]);
  midi.feed([0xbf, 65, 128]);
  assert.deepEqual(commands, []);
  for (const cc of buttons) send(cc, 0, 127, 127, 64, 0);
  send(65, 127, 0);
  assert.deepEqual(commands, [
    ['bank',-1], ['bank',1], ['track',-1], ['track',1], ['focus'], ['focus'],
  ]);
  assert.deepEqual(events, []);
});

test('mapping check works offline and leaves another surface and its pickup untouched', t => {
  const {midi, events, statuses, send} = surface();
  send(5, 0);
  const feed = LaunchControl.prototype.feed;
  const seen = new Set();
  const spy = t.mock.method(LaunchControl.prototype, 'feed', function(packet) {
    assert.notEqual(this, midi);
    assert.equal(this.navigator, null);
    assert.equal(this.connected, false);
    seen.add(packet[1]);
    return feed.call(this, packet);
  });
  assert.deepEqual(checkMapping(), {checked:48, passed:48, failed:[]});
  spy.mock.restore();
  assert.deepEqual([...seen], Array.from({length:48}, (_,i) => i + 5));
  assert.deepEqual(events, []);
  assert.equal(statuses.length, 1);
  send(5, 110);
  assert.deepEqual(events, [['input',0,'level',87]]);
});

test('mapping check identifies jumps, wrong channels, misrouting and decoder errors by CC', t => {
  const feed = LaunchControl.prototype.feed;
  t.mock.method(LaunchControl.prototype, 'feed', function([status,cc,value]) {
    if (cc === 6 && value === 0) this.action('input',1,'level',0);
    if (cc === 13 && status === 0xbe) status = 0xbf;
    if (cc === 39) throw Error('broken control');
    if (cc === 50) cc = 51;
    return feed.call(this,[status,cc,value]);
  });
  assert.deepEqual(checkMapping(), {checked:48, passed:44, failed:[6,13,39,50]});
});

test('the first fader message after a mix recall must pick up the new level before writing', () => {
  const writes = [];
  let target = 0, reset = false;
  const midi = new LaunchControl({
    read:() => target,
    beforeInput() {
      if (!reset) return;
      reset = false;
      target = 80;
      midi.rearm();
    },
    action:(...args) => writes.push(args),
  });
  midi.feed([191,5,0]);
  reset = true;
  midi.feed([191,5,5]);
  assert.deepEqual(writes,[['input',0,'level',0]]);
  midi.feed([191,5,102]);
  assert.deepEqual(writes.at(-1),['input',0,'level',80]);
});

test('32 absolute controls map left to right with the full range', () => {
  const {send, events} = surface();
  const expected = [];
  for (const [row,field] of ['level','filter','space','gesture'].entries()) {
    for (let i = 0; i < 8; i++) {
      send(5 + row * 8 + i, 102, 102, 0, 127);
      for (const value of [80,0,100]) expected.push(['input',i,field,value]);
    }
  }
  assert.deepEqual(events, expected);
});

test('pickup needs proximity within two MIDI steps or crossing in either direction', () => {
  const {send, controls, events, statuses} = surface();
  send(5, 0, 99);
  assert.deepEqual(statuses.at(-1).pickup, {index:0,field:'level',value:78,target:80});
  assert.equal(controls[0].level, 80);
  send(5, 100, 0);
  assert.equal(statuses.at(-1).pickup, null);
  send(13, 127, 105);
  assert.equal(controls[0].filter, 80);
  send(13, 104);
  send(6, 90, 110);
  send(7, 111, 95);
  assert.deepEqual(events, [
    ['input',0,'level',79], ['input',0,'level',0], ['input',0,'filter',82],
    ['input',1,'level',87], ['input',2,'level',75],
  ]);
});

test('mouse, strip and full reset rearm only the intended controls', () => {
  const {send, controls, events, midi} = surface();
  for (const cc of [5,6,13]) send(cc, 102);
  controls[0].level = 15;
  midi.rearm(0, 'level');
  for (const cc of [5,6,13]) send(cc, 127);
  assert.equal(controls[0].level, 15);
  assert.equal(controls[1].level, 100);
  assert.equal(controls[0].filter, 100);
  midi.rearm(0);
  for (const cc of [5,6,13]) send(cc, 0);
  assert.equal(controls[0].filter, 100);
  assert.equal(controls[1].level, 0);
  midi.rearm();
  const count = events.length;
  for (const cc of [5,6,13]) send(cc, 64);
  assert.equal(events.length, count);
});

test('all buttons fire once per rising edge and never from duplicate values', () => {
  const {send, events} = surface();
  for (let cc = 37; cc <= 52; cc++) send(cc, 0, 127, 127, 64, 0, 0);
  assert.deepEqual(events, [
    ...Array.from({length:8}, (_,i) => ['mute',i]),
    ...Array.from({length:5}, (_,i) => ['scene',i]),
    ['transport'], ['take'], ['panic'],
  ]);
  send(50, 127, 0, 127);
  assert.deepEqual(events.slice(16), [['transport'],['transport']]);
});

test('Toggle accepts an initial zero on latched buttons and ignores duplicate states', () => {
  const commands = [];
  const {midi, send, events} = surface(undefined, (...args) => commands.push(args));
  midi.toggle = true;
  for (const cc of [37, 48, 50, 65]) send(cc, 0, 0, 127, 127, 0);
  assert.deepEqual(events, [
    ...Array(3).fill(['mute',0]), ...Array(3).fill(['scene',3]), ...Array(3).fill(['transport']),
  ]);
  assert.deepEqual(commands, Array(3).fill(['focus']));
  midi.toggle = false;
  send(37, 0);
  send(65, 0);
  assert.equal(events.length, 9);
  assert.equal(commands.length, 3);
});

test('mixed mode treats the upper row as momentary in Song without changing latched pads', () => {
  const {midi,send,events} = surface();
  midi.buttonMode = 'mixed';
  send(37,0,127,0);
  send(44,0,127,0);
  send(45,0,127);
  send(52,0,127);
  assert.deepEqual(events,[['mute',0],['mute',7],['scene',0],['scene',0],['panic'],['panic']]);
});

test('Track and Page always act on press even in Toggle mode', () => {
  const commands = [];
  const {midi, send} = surface(undefined, (...args) => commands.push(args));
  midi.toggle = true;
  for (const cc of [106, 107, 103, 102]) send(cc, 0, 127, 127, 64, 0);
  assert.deepEqual(commands, [['bank',-1], ['bank',1], ['track',-1], ['track',1]]);
});

test('silent calibration reports per-CC limits and re-arms without acting on the mix', () => {
  const {midi, send, reports, events} = surface();
  send(5, 102);
  midi.monitor = true;
  send(5, 87, 30);
  send(51, 127, 0);
  send(5, 60);
  assert.deepEqual(reports.at(-1), {channel:16,cc:5,value:60,min:30,max:87});
  midi.monitor = false;
  send(5, 0);
  assert.deepEqual(events, [['input',0,'level',80]]);
  midi.monitor = true;
  send(5, 3);
  assert.deepEqual(reports.at(-1), {channel:16,cc:5,value:3,min:3,max:3});
});

function webPort(name) {
  return {
    id:name, name, state:'connected', opens:0, closes:0,
    async open() {this.opens++;},
    async close() {this.closes++;},
  };
}

function web(inputs, locks) {
  const requests = [];
  const navigator = {locks, async requestMIDIAccess(options) {
    requests.push(options);
    return {inputs:new Map(inputs.map(input => [input.id,input]))};
  }};
  return {...surface({navigator, fetch:assert.fail}), requests};
}

test('Web MIDI requires a deliberate port choice, ignores DAW and never requests SysEx', async () => {
  const valid = ['LCXL3 MIDI Out', 'LCXL3 1 MIDI', 'Launch Control XL 3 MIDI', 'Launch Control XL MK3'];
  const ignored = ['LCXL3 DAW In', 'MIDIIN2 (LCXL3 1 MIDI)', 'LCXL3 DIN', 'LCXL3 DIN1', 'Launch Control XL',
    'Launch Control 3', 'LCXL30', 'Launchkey', 'virtual MIDI'];
  const inputs = [...valid, ...ignored].map(webPort);
  const {midi, events, requests, statuses} = web(inputs);
  assert.equal(midi.webAvailable, true);
  assert.equal(requests.length, 0);
  assert.deepEqual(await midi.scan('web'), valid.map(name => ({id:name,name})));
  assert.deepEqual(requests, [{sysex:false}]);
  await assert.rejects(midi.connect(ignored[0]), /select/);
  const input = inputs[0];
  await midi.connect(input.id);
  assert.equal(input.opens, 1);
  assert.equal(inputs.slice(1).some(port => port.opens), false);
  assert.equal(statuses.at(-1).source, 'web');
  assert.equal(midi.connected, true);
  const stale = input.onmidimessage;
  const packet = {data:new Uint8Array([0xbf,47,127])};
  stale(packet);
  input.state = 'disconnected';
  input.onstatechange();
  assert.equal(midi.connected, false);
  assert.match(statuses.at(-1).message, /disconnected/);
  assert.equal(input.closes, 1);
  assert.equal(input.onmidimessage, null);
  stale({data:[0xbf,52,127]});
  assert.deepEqual(events, [['scene',2]]);
  input.state = 'connected';
  await assert.rejects(midi.connect(input.id), /select/);
  await midi.scan('web');
  await midi.connect(input.id);
  input.onmidimessage(packet);
  assert.deepEqual(events, [['scene',2],['scene',2]]);
  await midi.disconnect();
});

test('unsupported or refused Web MIDI never opens a port', async () => {
  const {midi} = surface({navigator:{}});
  assert.equal(midi.webAvailable, false);
  await assert.rejects(midi.scan('web'), /unavailable/);
  const denied = surface({navigator:{requestMIDIAccess: async () => {throw new Error();}}});
  await assert.rejects(denied.midi.scan('web'), /denied/);
});

test('only one tab owns the control surface until released', async () => {
  let claimed = false;
  const locks = {async request(name, options, hold) {
    assert.equal(name, 'antipode-launch-control');
    assert.equal(options.ifAvailable, true);
    if (claimed) return hold(null);
    claimed = true;
    try {await hold({name});} finally {claimed = false;}
  }};
  const input = webPort('LCXL3');
  const first = web([input], locks).midi;
  const second = web([input], locks).midi;
  await first.scan('web');
  await second.scan('web');
  await first.connect(input.id);
  await assert.rejects(second.connect(input.id), /[Aa]nother window/);
  assert.equal(input.opens, 1);
  await first.disconnect();
  await second.connect(input.id);
  await second.disconnect();
  assert.equal(claimed, false);
});

function nativeSurface(respond, navigation, devices = [{id:'a',name:'LCXL3 MIDI'}], cloudFocus) {
  const calls = [];
  const fetch = async (path, options) => {
    assert.equal(path, '/api/live/midi');
    assert.equal(options.method, 'POST');
    const data = JSON.parse(options.body);
    calls.push(data);
    let result;
    if (data.action === 'scan') result = {devices};
    else if (data.action === 'disconnect') result = {ok:true};
    else result = await respond(data);
    return {ok:!result.error, json:async () => result};
  };
  return {...surface({fetch, navigator:{requestMIDIAccess:assert.fail}}, navigation, cloudFocus), calls};
}

function deferred() {
  let resolve;
  const promise = new Promise(done => {resolve = done;});
  return {promise,resolve};
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('DAW discovery requires opt-in and its momentary buttons override only the active link', async () => {
  const main = {id:'a',name:'LCXL3 MIDI'};
  const daw = {id:'d',name:'LCXL3 DAW Out',daw:true};
  const commands = [];
  const {promise,resolve} = deferred();
  const {midi,calls,events,statuses,send} = nativeSurface(
    ({action}) => action === 'connect' ? {token:'mode'} : promise,
    (...args) => commands.push(args),[daw,main]);
  midi.buttonMode = 'mixed';
  assert.deepEqual(await midi.scan(),[main]);
  await assert.rejects(midi.connect('d'),/select/);
  assert.deepEqual(await midi.scan('mac',{daw:true}),[main,daw]);
  assert.deepEqual(calls,[{action:'scan'},{action:'scan',daw:true}]);
  await midi.connect('d');
  assert.equal(statuses.at(-1).daw,true);
  assert.equal(midi.buttonMode,'press');
  for (const cc of [37,45,50,65,107]) send(cc,127,0);
  assert.deepEqual(events,[['mute',0],['scene',0],['transport']]);
  assert.deepEqual(commands,[['focus'],['bank',1]]);
  resolve({error:'Disconnected'});
  await tick();
  assert.equal(midi.connected,false);
  assert.equal(midi.buttonMode,'mixed');
  assert.equal(statuses.at(-1).daw,false);
  assert.deepEqual(calls.at(-1),{action:'disconnect',token:'mode'});
});

test('DAW polls follow Cloud Focus changes without sending extra commands', async () => {
  const daw = {id:'d',name:'LCXL3 DAW Out',daw:true};
  const {promise,resolve} = deferred();
  let focused = true;
  const {midi,calls} = nativeSurface(({action}) => {
    if (action === 'connect') return {token:'mode',cloudLed:true};
    if (!focused) return promise;
    focused = false;
    return {events:[]};
  }, undefined, [daw], () => focused);
  await midi.scan('mac',{daw:true});
  await midi.connect('d');
  await tick();
  await midi.disconnect();
  resolve({events:[]});
  assert.deepEqual(calls, [
    {action:'scan',daw:true},
    {action:'connect',id:'d',navigation:true,daw:true},
    {action:'poll',token:'mode',cloudFocus:true},
    {action:'poll',token:'mode',cloudFocus:false},
    {action:'disconnect',token:'mode'},
  ]);
});

test('Cloud Focus requires a DAW port, explicit bridge support and a callback', async () => {
  const daw = {id:'d',name:'LCXL3 DAW Out',daw:true};
  const main = {id:'a',name:'LCXL3 MIDI'};
  const focused = () => true;
  for (const [device,cloudLed,cloudFocus] of [
    [main,true,focused], [daw,undefined,focused], [daw,false,focused], [daw,1,focused], [daw,true,undefined],
  ]) {
    const {promise,resolve} = deferred();
    const {midi,calls} = nativeSurface(
      ({action}) => action === 'connect' ? {token:'mode',cloudLed} : promise,
      undefined, [device], cloudFocus);
    await midi.scan('mac',{daw:true});
    await midi.connect(device.id);
    assert.deepEqual(calls.at(-1), {action:'poll',token:'mode'});
    await midi.disconnect();
    resolve({events:[]});
  }
});

test('an unsuccessful DAW connection preserves the previous button mode', async () => {
  const {midi,calls} = nativeSurface(() => ({error:'Busy'}),undefined,
    [{id:'d',name:'LCXL3 DAW Out',daw:true}]);
  midi.buttonMode = 'toggle';
  await midi.scan('mac',{daw:true});
  await assert.rejects(midi.connect('d'),/Busy/);
  assert.equal(midi.toggle,true);
  assert.equal(midi.connected,false);
  assert.deepEqual(calls.at(-1),{action:'connect',id:'d',navigation:true,daw:true});
});

test('native connection opts into navigation only with a multitrack handler', async () => {
  const commands = [];
  const {promise,resolve} = deferred();
  let polls = 0;
  const {midi, calls} = nativeSurface(({action}) => {
    if (action === 'connect') return {token:'nav'};
    if (++polls === 1) return {events:[[191,107,127],[191,107,0]]};
    return promise;
  }, (...args) => commands.push(args));
  const [device] = await midi.scan();
  await midi.connect(device.id);
  await tick();
  assert.deepEqual(calls[1], {action:'connect',id:'a',navigation:true});
  assert.deepEqual(commands, [['bank',1]]);
  await midi.disconnect();
  resolve({events:[]});
});

test('native long poll ignores late events and releases only its own session', async () => {
  const {promise,resolve} = deferred();
  let polls = 0;
  const {midi, events, calls} = nativeSurface(({action}) => {
    if (action === 'connect') return {token:'one'};
    if (++polls === 1) return {events:[[191,45,127],[191,45,0],[191,47,127]]};
    return promise;
  });
  const [device] = await midi.scan();
  await midi.connect(device.id);
  await tick();
  assert.equal(polls, 2);
  assert.equal(midi.connected, true);
  await midi.disconnect();
  resolve({events:[[191,50,127]]});
  await tick();
  assert.deepEqual(events, [['scene',0],['scene',2]]);
  assert.deepEqual(calls, [
    {action:'scan'}, {action:'connect',id:'a'},
    {action:'poll',token:'one'}, {action:'poll',token:'one'},
    {action:'disconnect',token:'one'},
  ]);
});

test('native failures leave playback and recording untouched; reconnection requires pickup', async () => {
  let polls = 0;
  const {midi, events, statuses} = nativeSurface(({action}) => {
    if (action === 'connect') return {token:'two'};
    if (++polls === 1) return {events:[[191,5,102],[191,51,127]]};
    if (polls === 3) return {events:[[191,5,3],[191,51,127]]};
    return {error:'Overflow', code:'overflow'};
  });
  for (let n = 0; n < 2; n++) {
    await midi.scan();
    await midi.connect('a');
    await tick();
    assert.equal(midi.connected, false);
    assert.match(statuses.at(-1).message, /keyboard/);
  }
  assert.deepEqual(events, [['input',0,'level',80],['take'],['take']]);
});

test('a late native connect after Live closes cannot start polling', async () => {
  const {promise,resolve} = deferred();
  const {midi, calls} = nativeSurface(() => promise);
  await midi.scan();
  const opening = midi.connect('a');
  await tick();
  await midi.disconnect();
  resolve({token:'late'});
  await assert.rejects(opening, /canceled/);
  assert.equal(midi.connected, false);
  assert.deepEqual(calls.at(-1), {action:'disconnect',token:'late'});
  assert.equal(calls.some(({action}) => action === 'poll'), false);
});

test('cancelled browser permission prompt cannot restore a previous device list', async () => {
  const {promise,resolve} = deferred();
  const input = webPort('LCXL3');
  const {midi} = surface({navigator:{requestMIDIAccess: () => promise}});
  const devices = midi.scan('web');
  await midi.disconnect();
  resolve({inputs:new Map([[input.id,input]])});
  assert.deepEqual(await devices, []);
  await assert.rejects(midi.connect(input.id), /select/);
  assert.equal(input.opens, 0);
});

test('a late Web MIDI open is closed without consuming packets', async () => {
  const {promise,resolve} = deferred();
  const input = webPort('LCXL3');
  input.open = () => promise;
  const {midi} = web([input]);
  await midi.scan('web');
  const opening = midi.connect(input.id);
  await tick();
  await midi.disconnect();
  resolve();
  await assert.rejects(opening, /canceled/);
  assert.equal(input.closes, 1);
  assert.equal(input.onmidimessage, null);
  assert.equal(midi.connected, false);
});
