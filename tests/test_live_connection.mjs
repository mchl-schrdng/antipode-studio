import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {commandLayout, setupConnection} from '../web/live/connection.mjs';
import {Session} from '../web/live/session.mjs';
import {createSong} from '../web/live/song.mjs';
import {createScenes} from '../web/live/scenes.mjs';

test('the panel follows the physical rows and covers every standalone control exactly once', () => {
  const rows = commandLayout();
  assert.deepEqual(rows.map(({label,kind,controls}) => [label,kind,controls[0].cc]), [
    ['Row 1','knobs',13], ['Row 2','knobs',21], ['Row 3','knobs',29],
    ['Volume','faders',5], ['Mute','keys',37], ['Pads','keys',45],
  ]);
  for (const {controls} of rows) {
    assert.equal(controls.length, 8);
    controls.forEach(({cc}, i) => assert.equal(cc, controls[0].cc + i));
  }
  const pads = rows.at(-1).controls;
  assert.deepEqual(pads.map(p => p.key), ['01','02','03','04','05','Play','Record','Silence']);
  assert.deepEqual(pads.slice(5).map(p => p.name), ['Play / stop','Record','Silence']);
  assert.deepEqual(pads.slice(0, 5).map(p => p.name), [
    'Previous / Scene 01', 'Next / Scene 02', 'Groups / Scene 03', 'Focus / Scene 04', 'Loop / Scene 05',
  ]);
  assert.equal(rows[2].controls[7].name, 'Channel 08 · Row 3');
});

const bank = {names:['Cloud'], gestures:['Stretch'], scenes:[{name:'Intro'}]};

test('Live labels include the source, assigned gesture and unused scene slots', () => {
  const rows = commandLayout(bank);
  assert.deepEqual(rows.map(row => row.controls[0].name), [
    'Channel 01 · Cloud · Filter', 'Channel 01 · Cloud · Space', 'Channel 01 · Cloud · Stretch',
    'Channel 01 · Cloud · Volume', 'Channel 01 · Cloud · Mute · Hold to lock or unlock', 'Scene 01 · Intro',
  ]);
  assert.equal(rows.at(-1).controls[4].name, 'Scene 05 · Unused');
  assert.equal(commandLayout({...bank, scenes:[]}).at(-1).controls[0].name, 'Scene 01 · Unused');
});

test('a Focus override can name the knobs without replacing Scene faders, mutes or pads', () => {
  const describe = (row, index) => row < 3 && {name:'Focus ' + (row * 8 + index + 1), key:''};
  const rows = commandLayout({...bank, describe});
  assert.equal(rows[2].controls[7].name, 'Focus 24');
  assert.deepEqual(rows.slice(3), commandLayout(bank).slice(3));
});

// Use the bundled template and simulated MIDI inputs without an audio context.
function panel(t, live, localStorage = null, fetch = assert.fail) {
  function element(tag) {
    const classes = new Set();
    return {
      getElementById:element, querySelector:element, querySelectorAll:() => [],
      children:tag ? [{}, {}, {}, {}] : [], append(...nodes) { this.children.push(...nodes); },
      appendChild:child => child, prepend() {}, before() {}, remove() {},
      firstChild:{}, firstElementChild:{}, lastElementChild:{}, previousElementSibling:{},
      dataset:{}, style:{setProperty() {}},
      setAttribute(key, value) { this[key] = value; },
      replaceChildren(...options) { this.children = options; this.value = options[0]?.value; },
      focus() { this.onfocus(); },
      classList: {
        add: key => classes.add(key), remove: key => classes.delete(key),
        contains: key => classes.has(key),
        toggle: (key,on) => on ? classes.add(key) : classes.delete(key),
      },
    };
  }
  const html = readFileSync(new URL('../web/live/index.html', import.meta.url), 'utf8');
  const input = {name:'LCXL3 MIDI', id:'in', state:'connected', open:t.mock.fn(), close:t.mock.fn()};
  const request = t.mock.fn(async () => ({inputs:new Map([[input.id,input]])}));
  const platform = {
    document: {createElement:element}, navigator: {requestMIDIAccess:request},
    Option: class { constructor(name, value) { this.text = name; this.value = value; } },
    fetch, localStorage,
  };
  for (const [key,value] of Object.entries(platform)) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true, value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  function mount(session) {
    const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id]) => [id, element()]));
    const $ = id => ids.get(id);
    $('mapping').open = true;
    const connection = setupConnection({getElementById:$}, typeof session === 'function' ? session() : session);
    t.after(() => connection.close());
    return {$, connection};
  }
  return {...mount(live), mount, input, request};
}

test('exploring the disconnected map needs no MIDI permission or musical action', t => {
  const {$,request} = panel(t);
  assert.match($('map-check').textContent, /Simulation.*48 \/ 48/);
  assert.equal($('assignment').hidden, true);
  const layout = $('layout');
  const pads = layout.children.filter(el => el.type === 'button');
  assert.equal(pads.length, 48);
  pads[46].onclick();
  assert.equal($('command').textContent, 'Record');
  layout.onkeydown({key:'ArrowUp', target:pads[46], preventDefault() {}});
  assert.equal($('command').textContent, 'Channel 07 · Mute');
  assert.equal(pads.filter(p => p.tabIndex === 0).length, 1);
  assert.equal(request.mock.callCount(), 0);
});

test('standalone monitoring counts unique physical CCs separately and releases the input', async t => {
  const {$,input,connection} = panel(t);
  await $('scan-web').onclick();
  assert.equal(input.open.mock.callCount(), 0);
  await $('connect').onclick();
  assert.equal($('test').hidden, true);
  assert.equal($('link-state').textContent, 'Silent test');
  assert.match($('map-check').textContent, /Hardware.*0 \/ 48/);
  const send = input.onmidimessage;
  send({data:[0xbe,5,80]});
  send({data:[0xbf,51,127]});
  send({data:[0xbf,51,0]});
  assert.match($('map-check').textContent, /Hardware.*1 \/ 48/);
  assert.equal($('command').textContent, 'Record');
  assert.match($('report').textContent, /CC 51.*0–127/);
  await connection.close();
  assert.equal(input.close.mock.callCount(), 1);
  assert.equal(input.onmidimessage, null);
  send({data:[0xbf,50,127]});
  assert.equal($('command').textContent, 'Record');
});

test('both Live modes offer temporary DAW mode by explicit selection, standalone checks do not', async t => {
  const calls = [];
  const daw = {id:'d', name:'LCXL3 1 DAW Out · Hold to lock', daw:true};
  const main = {id:'a', name:'LCXL3 MIDI'};
  const scan = async (_, options) => {
    const request = JSON.parse(options.body);
    calls.push(request);
    return {ok:true, json:async () => ({devices:request.daw ? [daw] : [main]})};
  };
  const check = panel(t, null, null, scan);
  const song = check.mount({describe:() => ({name:'Song',key:''})});
  const {$} = check.mount(bank);
  await check.$('scan').onclick();
  assert.equal(check.$('port').value,main.id);
  for (const [find,label] of [[song.$,/Focus LEDs$/],[$,/Hold to lock$/]]) {
    await find('scan').onclick();
    assert.match(find('connection').textContent,/temporary DAW mode.*preset stays unchanged/);
    assert.equal(find('port').value,'');
    assert.match(find('port').children[1].text,label);
    assert.equal(find('connect').hidden,true);
  }
  assert.deepEqual(calls,[{action:'scan'},{action:'scan',daw:true},{action:'scan',daw:true}]);
  $('port').value = daw.id;
  $('port').onchange();
  assert.equal($('connect').hidden,false);
  await $('scan-web').onclick();
  assert.equal($('port').value,check.input.id);
  assert.doesNotMatch($('connection').textContent,/DAW/);
  assert.equal(calls.length,3);
});

test('a DAW connection updates the map, accepts holds and restores Toggle after disconnect', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const calls = [], actions = [];
  let release;
  const fetch = async (_, options) => {
    const request = JSON.parse(options.body);
    calls.push(request);
    if (request.action === 'scan') return {ok:true, json:async () => ({devices:[
      {id:'d',name:'LCXL3 1 DAW Out · Hold to lock',daw:true},
      {id:'a',name:'LCXL3 MIDI'},
    ]})};
    if (request.action === 'poll') {
      if (calls.length > 3) {
        await new Promise(resolve => { release = resolve; });
        return {ok:true, json:async () => ({events:[]})};
      }
      return {ok:true, json:async () => ({events:[[191,45,127],[191,45,0],[191,37,127]]})};
    }
    return {ok:true, json:async () => ({token:'daw',cloudLed:true})};
  };
  const storage = {getItem:key => key === 'antipode.live.button-mode' ? 'toggle' : 'focus',setItem:t.mock.fn()};
  const {$} = panel(t,{...bank,wake() {},pickup() {},navigation() {},focused:() => true,
    action:(...args) => actions.push(args)},storage,fetch);
  const upper = $('layout').children.find(el => el.title?.endsWith('CC 37'));
  await $('scan').onclick();
  assert.deepEqual($('port').children.map(option => option.value),['a','d']);
  assert.equal($('port').value,'a');
  assert.equal(calls.length,1);
  $('port').value = 'd';
  $('port').onchange();
  await $('connect').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls[1],{action:'connect',id:'d',navigation:true,daw:true});
  assert.equal($('button-mode').hidden,true);
  assert.equal($('test').hidden,false);
  assert.match($('connection').textContent,/Temporary DAW mode/);
  assert.match($('device').textContent,/Hold Lock/);
  assert.match($('map-note').textContent,/Hold for 0.55 s/);
  assert.match(upper.title,/Hold to lock/);
  t.mock.timers.tick(550);
  assert.deepEqual(actions,[['scene',0],['lock',0]]);
  assert.equal(calls.at(-1).cloudFocus,true);
  for (const expected of [false,true]) {
    $('test').onclick();
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.at(-1).cloudFocus,expected);
  }
  await $('disconnect').onclick();
  release();
  assert.match(upper.title,/3× to lock/);
  assert.equal($('buttons').value,'toggle');
  assert.equal(storage.setItem.mock.callCount(),0);
  await $('scan').onclick();
  await $('connect').onclick();
  assert.deepEqual(calls.filter(c => c.action === 'connect').at(-1),{action:'connect',id:'a',navigation:true});
  assert.equal($('button-mode').hidden,false);
  assert.match($('map-note').textContent,/Triple-tap/);
  await $('disconnect').onclick();
  release();
});

test('Live silences the input during calibration and recovers when the port vanishes', async t => {
  const action = t.mock.fn(), show = t.mock.fn();
  const {$,input} = panel(t, {...bank, action, show, pickup() {}, wake() {}});
  await $('scan-web').onclick();
  await $('connect').onclick();
  $('test').onclick();
  const send = input.onmidimessage;
  for (let cc = 5; cc <= 52; cc++) send({data:[0xbf,cc,127]});
  assert.equal(action.mock.callCount(), 0);
  assert.match($('map-check').textContent, /Hardware.*48 \/ 48/);
  $('mapping').onclose();
  send({data:[0xbf,50,127]});
  assert.deepEqual(action.mock.calls[0].arguments, ['transport']);
  input.state = 'disconnected';
  input.onstatechange();
  assert.equal(input.close.mock.callCount(), 1);
  assert.equal($('disconnect').hidden, true);
  assert.equal($('device').textContent, 'Keyboard and mouse');
  assert.match($('map-check').textContent, /Simulation.*48 \/ 48/);
  assert.equal(show.mock.callCount(), 1);
  send({data:[0xbf,52,127]});
  assert.equal(action.mock.callCount(), 1);
});

test('Song and Scenes share the button mode while silent testing stays independent', async t => {
  const saved = new Map();
  const storage = {getItem:key => saved.get(key), setItem:(key,value) => saved.set(key,value)};
  const navigation = t.mock.fn();
  const live = {...bank, action:assert.fail, navigation, pickup() {}, wake() {}};
  const song = panel(t, {...live, scenes:undefined, describe:() => ({name:'Song', key:''})}, storage);
  const mode = song.$('buttons');
  assert.equal(mode.value, 'press');
  mode.value = 'toggle';
  mode.onchange();
  await song.connection.close();

  const {$, connection} = song.mount(live);
  assert.equal($('buttons').value, 'toggle');
  assert.match($('map-check').textContent, /Simulation.*48 \/ 48/);
  await $('scan-web').onclick();
  await $('connect').onclick();
  const send = (cc, value) => song.input.onmidimessage({data:[0xbf,cc,value]});
  $('test').onclick();
  send(65, 127);
  send(51, 0);
  assert.equal(navigation.mock.callCount(), 0);
  assert.match($('map-check').textContent, /Hardware.*1 \/ 48/);
  $('mapping').onclose();
  send(65, 0);
  assert.deepEqual(navigation.mock.calls[0].arguments, ['focus']);
  $('buttons').value = 'press';
  $('buttons').onchange();
  await connection.close();
  assert.equal(song.mount(live).$('buttons').value, 'press');
});

test('Song keeps immediate Mute by default, shares Focus + Mute and never locks a channel', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const actions = [];
  const {$,input} = panel(t,{
    describe:() => ({name:'Song',key:''}), pickup() {}, wake() {}, action:(...args) => actions.push(args),
  });
  await $('scan-web').onclick();
  await $('connect').onclick();
  const send = (cc,...values) => values.forEach(value => input.onmidimessage({data:[0xbf,cc,value]}));
  assert.equal($('upper-row').hidden,false);
  assert.match($('device').textContent,/Mute · Pad 4 Focus/);
  send(39,127);
  assert.deepEqual(actions.pop(),['mute',2]);
  send(39,0);
  $('upper-action').value = 'focus';
  $('upper-action').onchange();
  assert.match($('device').textContent,/1× Focus · 2× Mute · Pad 4 Focus/);
  send(43,127);
  t.mock.timers.tick(600);
  assert.deepEqual(actions,[]);
  send(43,0);
  t.mock.timers.tick(300);
  assert.deepEqual(actions.pop(),['select',6]);
  send(43,127,0,127,0);
  assert.deepEqual(actions.pop(),['mute',6]);
  send(42,127,0);
  send(46,127,0); // Pending selection cannot leak onto the next bank.
  t.mock.timers.tick(300);
  send(48,127,0);
  assert.deepEqual(actions,[['scene',1],['scene',3]]);
  $('buttons').value = 'toggle';
  $('buttons').onchange();
  send(41,0,127);
  t.mock.timers.tick(600);
  assert.deepEqual(actions.slice(2),[['mute',4]]);
});

for (const [mode,create] of [['Song',createSong],['Scenes',createScenes]]) {
  test(mode + ' · Focus colours and routes knobs 2–7, then rearms pickup on channel changes', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const storage = {getItem:key => key === 'antipode.live.scenes.upper-row' ? 'focus' : null, setItem() {}};
    const names = ['Kick','Bass','Perc','Hats','Acid','Pad','Orbit','Fault'];
    const tracks = names.map(name => ({id:name,name,starts:[0],loopBars:8,offset:0}));
    const project = {id:'test',bpm:128,bars:8,tracks};
    const buffer = {sampleRate:100,length:100,numberOfChannels:1,getChannelData:() => new Float32Array(100)};
    const data = create === createSong ? new Map(names.map(name => [name,buffer])) : {
      bpm:128, names, sources:names, clips:{}, automatic:true,
      macros:names.map(name => name === 'Orbit' ? 'cloud' : 'gesture'),
      gestures:names.map(name => name === 'Orbit' ? 'Cloud' : 'Dub'),
    };
    let game;
    const {$,connection,input} = panel(t,() => {
      game = create(document.createElement('main'),project,data,{},{
        action:(...args) => game.action(...args), rearm:(...args) => connection.rearm(...args), show() {}, sync() {},
      });
      return {...game.midi,wake() {},action:(kind,i,field,value) => game.action(kind,i,field,value,true)};
    },storage);
    if (create === createSong) {
      t.after(game.save);
      game.action('bind',6,'gesture','cloud');
    }
    const channels = game.session.controls ?? game.mixer.set.tracks.map(track => track.params);
    await $('scan-web').onclick();
    await $('connect').onclick();
    const upper = $('layout').children.find(el => el.title?.endsWith('CC 43'));
    assert.match(upper.title,/Orbit · Focus · 2× Mute/);
    const send = (cc,...values) => values.forEach(value => input.onmidimessage({data:[0xbf,cc,value]}));
    const tap = cc => { send(cc,127,0); t.mock.timers.tick(300); };
    const marked = key => $('layout').children.filter(el => el.classList.contains(key)).map(el => el.title);
    const cloud = () => marked('cloud');
    assert.deepEqual(cloud(),['Orbit · Cloud · CC 35']);
    tap(43);
    assert.equal(game.midi.focused(),true);
    for (const [cc,label] of [[30,'Morph'],[31,'Rift'],[32,'Gong']]) {
      const key = label.toLowerCase();
      assert.deepEqual(marked(key),['Orbit · ' + label + ' · CC ' + cc]);
      send(cc,0,127);
      assert.equal(channels[6][key],100);
      assert.equal(channels[cc-29][key],0);
    }
    assert.deepEqual(cloud(),['Orbit · Cloud · CC 33']);
    assert.deepEqual(marked('spectre'),['Orbit · Spectre · CC 34']);
    assert.deepEqual(marked('warp'),['Orbit · Warp · CC 35']);
    send(34,0,127);
    send(35,0,64);
    assert.deepEqual([channels[6].spectre,channels[6].warp],[100,50]);
    assert.deepEqual([channels[6].cloudSize,channels[6].cloudDensity],[26,39]);
    send(33,113);
    assert.equal(channels[6].cloud,0);
    send(33,0,89);
    send(9,102,64);
    assert.equal(channels[4].level,50);
    assert.equal(channels[6].level,80);
    assert.equal(channels[6].cloud,70);
    tap(42);
    assert.deepEqual(cloud(),['Pad · Cloud · CC 33']);
    for (const [cc,key] of [[30,'morph'],[31,'rift'],[32,'gong']]) {
      send(cc,120);
      assert.equal(channels[5][key],0);
      send(cc,0,64);
      assert.equal(channels[5][key],50);
      assert.equal(channels[6][key],100);
    }
    send(34,115);
    send(35,71);
    assert.deepEqual([channels[5].spectre,channels[5].warp],[0,0]);
    send(34,0,25);
    send(35,0,38);
    assert.deepEqual([channels[5].spectre,channels[5].warp],[20,30]);
    assert.deepEqual([channels[6].spectre,channels[6].warp],[100,50]);
    send(33,75);
    assert.equal(channels[5].cloud,0);
    send(33,0,38);
    tap(43);
    send(33,40);
    assert.deepEqual(channels.map(c => c.cloud),[0,0,0,0,0,30,70,0]);
    send(33,89,87);
    assert.equal(channels[6].cloud,69);
    tap(43);
    assert.equal(game.midi.focused(),false);
    for (const key of ['morph','rift','gong','spectre','warp']) assert.deepEqual(marked(key),[]);
    assert.deepEqual(cloud(),['Orbit · Cloud · CC 35']);
    send(35,87,40);
    assert.equal(channels[6].cloud,31);
  });
}

async function sceneButtons(t, mode = 'press') {
  t.mock.timers.enable({apis:['setTimeout']});
  const values = new Map([['antipode.live.button-mode',mode]]);
  const storage = {getItem:key => values.get(key),setItem:(key,value) => values.set(key,value)};
  const session = new Session(120,{automatic:true});
  const actions = [];
  const live = {...bank, scenes:session.scenes, pickup() {}, wake() {}, read:session.read.bind(session), action(kind,i,...args) {
    actions.push([kind,i,...args]);
    if (kind === 'select') session.navigate(kind,i);
    if (kind === 'mute') session.controls[i].mute = !session.controls[i].mute;
  }};
  const {$,input,connection,mount} = panel(t,live,storage);
  await $('scan-web').onclick();
  await $('connect').onclick();
  const send = (cc,...values) => values.forEach(value => input.onmidimessage({data:[0xbf,cc,value]}));
  assert.equal($('upper-action').value,'mute');
  $('upper-action').value = 'focus';
  $('upper-action').onchange();
  return {$,connection,mount,live,session,actions,send};
}

test('a single press on any Scene channel focuses after 300 ms and the assignment persists', async t => {
  const {$,connection,mount,live,session,actions,send} = await sceneButtons(t,'toggle');
  const button = $('layout').children.find(el => el.title?.endsWith('CC 37'));
  assert.match(button.title,/Cloud · Focus/);
  const original = structuredClone(session.controls);
  for (let i=0;i<8;i++) {
    send(37+i,0);
    t.mock.timers.tick(299);
    assert.equal(actions.length,i);
    t.mock.timers.tick(1);
    assert.equal(session.index,i);
    assert.equal(session.focus,true);
  }
  send(44,127);
  t.mock.timers.tick(300);
  assert.equal(session.focus,false);
  assert.deepEqual(session.controls,original);
  await connection.close();
  const next = mount(live);
  assert.equal(next.$('upper-action').value,'focus');
  await next.$('scan-web').onclick();
  await next.$('connect').onclick();
  send(42,127);
  t.mock.timers.tick(300);
  assert.deepEqual(actions.at(-1),['select',5]);
  next.$('upper-action').value = 'mute';
  next.$('upper-action').onchange();
  send(42,0);
  t.mock.timers.tick(300);
  assert.deepEqual(actions.at(-1),['mute',5]);
  assert.equal(session.controls[5].mute,true);
  await next.connection.close();
  assert.equal(mount(live).$('upper-action').value,'mute');
});

test('double presses mute and unmute channel 3 without stealing Focus from channel 2', async t => {
  const {session,actions,send} = await sceneButtons(t,'toggle');
  send(38,127);
  t.mock.timers.tick(300);
  for (const muted of [true,false]) {
    send(39,0);
    t.mock.timers.tick(299);
    send(39,127);
    assert.equal(session.controls[2].mute,!muted);
    t.mock.timers.tick(300);
    assert.equal(session.controls[2].mute,muted);
  }
  assert.deepEqual(actions,[['select',1],['mute',2],['mute',2]]);
  send(40,127,0);
  t.mock.timers.tick(300);
  assert.deepEqual(actions.slice(3),[['mute',3]]);
  assert.equal(session.index,1);
  assert.equal(session.focus,true);
});

test('simultaneous double taps on two channels toggle each mute once', async t => {
  const {actions,send} = await sceneButtons(t,'toggle');
  send(37,127);
  send(44,0);
  t.mock.timers.tick(130);
  send(37,0);
  send(44,127);
  t.mock.timers.tick(300);
  assert.deepEqual(actions,[['mute',0],['mute',7]]);
});

test('Momentary taps resolve on release and scene pads and faders stay immediate', async t => {
  const {actions,send} = await sceneButtons(t);
  send(37,127,0);
  send(46,127,0);
  send(5,102);
  assert.deepEqual(actions,[['scene',1],['input',0,'level',80]]);
  t.mock.timers.tick(300);
  send(38,127,0);
  t.mock.timers.tick(100);
  send(38,127,0);
  t.mock.timers.tick(300);
  assert.deepEqual(actions.slice(2),[['select',0],['mute',1]]);
});

test('a hold locks each channel once, without changing Focus or mute on release', async t => {
  const {$,actions,session,send} = await sceneButtons(t);
  assert.match($('map-note').textContent,/Hold for 0.55 s/);
  for (let i=0;i<8;i++) send(37+i,0,127,127);
  t.mock.timers.tick(549);
  assert.deepEqual(actions,[]);
  t.mock.timers.tick(1);
  for (let i=0;i<8;i++) send(37+i,0,0);
  t.mock.timers.tick(900);
  assert.deepEqual(actions,Array.from({length:8},(_,i) => ['lock',i]));
  assert.equal(session.focus,false);
  assert.ok(session.controls.every(c => !c.mute));
  // A second press held after a quick tap takes priority over both tap actions.
  send(38,127,0,127);
  t.mock.timers.tick(600);
  send(38,0);
  assert.deepEqual(actions.slice(8),[['lock',1]]);
});

test('a short mute and a full hold work independently with Toggle scene pads', async t => {
  const {$,actions,send} = await sceneButtons(t,'mixed');
  $('upper-action').value = 'mute';
  $('upper-action').onchange();
  send(40,127);
  send(37,127);
  t.mock.timers.tick(549);
  send(37,0);
  assert.deepEqual(actions,[['mute',0]]);
  t.mock.timers.tick(1);
  send(40,0);
  send(45,0,127);
  assert.deepEqual(actions.slice(1),[['lock',3],['scene',0],['sceneOriginal',0]]);
});

test('Toggle locks on the extra tap without briefly muting or focusing', async t => {
  const {$,actions,send} = await sceneButtons(t,'toggle');
  assert.match($('map-note').textContent,/Triple-tap/);
  send(38,0);
  t.mock.timers.tick(250);
  send(38,127);
  t.mock.timers.tick(250);
  assert.deepEqual(actions,[]);
  send(38,0);
  assert.deepEqual(actions,[['lock',1]]);
  $('upper-action').value = 'mute';
  $('upper-action').onchange();
  assert.match($('map-note').textContent,/Double-tap to lock/);
  send(38,127,0);
  t.mock.timers.tick(700);
  assert.deepEqual(actions,[['lock',1],['lock',1]]);
});

test('held buttons never bleed through stop, silent testing, disconnect or teardown', async t => {
  const {$,connection,actions,send} = await sceneButtons(t);
  send(37,127);
  connection.cancelTaps();
  send(37,0);
  send(38,127);
  $('test').onclick();
  send(38,0,127);
  t.mock.timers.tick(600);
  $('test').onclick();
  send(38,0);
  send(39,127);
  await $('disconnect').onclick();
  await $('scan-web').onclick();
  await $('connect').onclick();
  send(39,0);
  send(40,127);
  await connection.close();
  t.mock.timers.tick(800);
  assert.deepEqual(actions,[]);
});

test('a Toggle scene pad launches immediately and only a second tap within 300 ms recalls the original', async t => {
  const {actions,send} = await sceneButtons(t,'toggle');
  let now = 0;
  t.mock.method(performance,'now',() => now);
  send(45,0);
  assert.deepEqual(actions,[['scene',0]]);
  now += 299;
  send(45,127);
  assert.deepEqual(actions,[['scene',0],['sceneOriginal',0]]);
  send(45,0);
  now += 301;
  send(45,127);
  assert.deepEqual(actions.slice(2),[['scene',0],['scene',0]]);
});

test('Momentary scene pads ignore releases and only the most recent pad can double-tap', async t => {
  const {$,actions,send} = await sceneButtons(t);
  $('upper-action').value = 'mute';
  $('upper-action').onchange();
  send(46,127,0);
  send(49,127,0);
  send(46,127,0);
  assert.deepEqual(actions,[['scene',1],['scene',4],['scene',1]]);
  send(46,127,0);
  assert.deepEqual(actions.slice(3),[['sceneOriginal',1]]);
});

test('silent testing and reconnecting both clear the previous scene tap', async t => {
  const {$,actions,send} = await sceneButtons(t);
  send(45,127,0);
  $('test').onclick();
  send(45,127,0);
  $('test').onclick();
  send(45,127,0);
  await $('disconnect').onclick();
  await $('scan-web').onclick();
  await $('connect').onclick();
  send(45,127,0);
  assert.deepEqual(actions,[['scene',0],['scene',0],['scene',0]]);
});

test('Song keeps both presses of the same pad as independent commands', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const calls = [];
  const {$,input} = panel(t, {describe:() => ({name:'Song',key:''}),
    action:(...args) => calls.push(args), pickup() {}, wake() {}});
  await $('scan-web').onclick();
  await $('connect').onclick();
  for (const value of [127,0,127,0]) input.onmidimessage({data:[0xbf,48,value]});
  assert.deepEqual(calls,[['scene',3],['scene',3]]);
});

test('pending Focus is cancelled on calibration, assignment changes, disconnect and close', async t => {
  const {$,actions,send,connection} = await sceneButtons(t);
  function expectCancelled() {
    t.mock.timers.tick(300);
    assert.deepEqual(actions,[]);
  }
  send(37,127,0);
  $('test').onclick();
  $('test').onclick();
  expectCancelled();
  send(38,127,0);
  $('upper-action').value = 'mute';
  $('upper-action').onchange();
  $('upper-action').value = 'focus';
  $('upper-action').onchange();
  expectCancelled();
  send(39,127,0);
  $('buttons').value = 'toggle';
  $('buttons').onchange();
  expectCancelled();
  send(40,127);
  await $('disconnect').onclick();
  expectCancelled();
  await $('scan-web').onclick();
  await $('connect').onclick();
  send(41,127);
  await connection.close();
  expectCancelled();
});

test('the optional reset pad replaces Record only in Scenes and waits for a settled target', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const data = new Map([['antipode.live.scenes.upper-row','focus']]);
  const storage = {getItem:k => data.get(k),setItem:(k,v) => data.set(k,v)};
  const calls = [];
  const live = {...bank,action:(...args) => calls.push(args),show:t.mock.fn(),wake() {},pickup() {}};
  const {$,input,connection,mount} = panel(t,live,storage);
  await $('scan-web').onclick();
  await $('connect').onclick();
  const press = cc => {
    for (const value of [127,0]) input.onmidimessage({data:[0xbf,cc,value]});
  };
  press(51);
  assert.deepEqual(calls,[['take']]);
  $('pad-seven').value = 'reset';
  $('pad-seven').onchange();
  const button = $('layout').children.find(el => el.title?.endsWith('CC 51'));
  assert.equal(button.textContent,'Reset');
  press(38);
  press(51);
  assert.equal(live.show.mock.callCount(),1);
  t.mock.timers.tick(300);
  press(51);
  assert.deepEqual(calls,[['take'],['select',1],['resetEffects']]);
  await connection.close();
  assert.equal(mount(live).$('pad-seven').value,'reset');
  const song = mount({...live,scenes:undefined,describe:() => ({name:'Song',key:''})});
  await song.$('scan-web').onclick();
  await song.$('connect').onclick();
  press(51);
  assert.deepEqual(calls.at(-1),['take']);
});

test('blocked storage keeps Momentary by default and allows a local change', async t => {
  const action = t.mock.fn();
  const {$,input} = panel(t, {...bank, action, pickup() {}, wake() {}});
  assert.equal($('buttons').value, 'press');
  await $('scan-web').onclick();
  await $('connect').onclick();
  $('buttons').value = 'toggle';
  $('buttons').onchange();
  input.onmidimessage({data:[0xbf,48,0]});
  assert.deepEqual(action.mock.calls[0].arguments, ['scene',3]);
});

test('closing Live settings invalidates a pending scan without overriding a later selection', async t => {
  const {$,request,input} = panel(t, {...bank, action:assert.fail, show:assert.fail, pickup() {}});
  let grant;
  request.mock.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
  const late = $('scan-web').onclick();
  $('mapping').open = false;
  $('mapping').onclose();
  assert.equal($('port').hidden,true);
  assert.equal($('scan-web').disabled,false);
  $('mapping').open = true;
  await $('scan-web').onclick();
  assert.equal($('port').hidden,false);
  const prompt = $('connection').textContent;
  grant({inputs:new Map()});
  await late;
  assert.equal($('connection').textContent,prompt);
  assert.equal($('port').value,input.id);
  assert.equal(input.open.mock.callCount(),0);
});
