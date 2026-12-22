import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {commandLayout, setupConnection} from '../web/live/connection.mjs';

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
    'Channel 01 · Cloud · Volume', 'Channel 01 · Cloud · Mute', 'Scene 01 · Intro',
  ]);
  assert.equal(rows.at(-1).controls[4].name, 'Scene 05 · Unused');
  assert.equal(commandLayout({...bank, scenes:[]}).at(-1).controls[0].name, 'Scene 01 · Unused');
});

// Use the IDs from the bundled template. Only the panel's own DOM operations
// and one Web MIDI input are needed, without a browser or an audio context.
function panel(t, live) {
  function element() {
    const classes = new Set();
    return {
      children: [], append(child) { this.children.push(child); },
      setAttribute(key, value) { this[key] = value; },
      replaceChildren(option) { this.value = option?.value; },
      focus() { this.onfocus(); },
      classList: {
        add: key => classes.add(key), remove: key => classes.delete(key),
        contains: key => classes.has(key),
        toggle: (key,on) => on ? classes.add(key) : classes.delete(key),
      },
    };
  }
  const html = readFileSync(new URL('../web/live/index.html', import.meta.url), 'utf8');
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id]) => [id, element()]));
  const $ = id => ids.get(id);
  const input = {name:'LCXL3 MIDI', id:'in', state:'connected', open:t.mock.fn(), close:t.mock.fn()};
  const request = t.mock.fn(async () => ({inputs:new Map([[input.id,input]])}));
  const platform = {
    document: {createElement:element}, navigator: {requestMIDIAccess:request},
    Option: class { constructor(name, value) { this.value = value; } },
    fetch: assert.fail,
  };
  for (const [key,value] of Object.entries(platform)) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true, value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  $('mapping').open = true;
  const connection = setupConnection({getElementById:$}, live);
  t.after(() => connection.close());
  return {$, input, request, connection};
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
