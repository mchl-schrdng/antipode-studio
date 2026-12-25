import test from 'node:test';
import assert from 'node:assert/strict';
import {Session, assignableEffects, defaults, effects, knobRows, loadSettings, saveSettings, shortcut} from '../web/live/session.mjs';
import {LaunchControl} from '../web/live/midi.mjs';
import {createScenes} from '../web/live/scenes.mjs';

test('a late second pad tap cannot restart and unmute a scene on the following grid', t => {
  // Keep the real scene actions and control the audio clock without a MIDI device.
  const element = () => ({
    getElementById:element, querySelector:element, querySelectorAll:() => [],
    classList:{toggle() {}}, dataset:{}, style:{setProperty() {}}, lastElementChild:{},
    children:[{}, {}, {}, {}], setAttribute() {}, appendChild:element,
    append() {}, before() {}, prepend() {}, replaceChildren() {},
  });
  const platform = {document:{createElement:element}, localStorage:{getItem:() => null}};
  for (const [key,value] of Object.entries(platform)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key]);
  }
  const bank = {bpm:120, names:['Kick'], sources:['Kick'], clips:{}};
  for (const repaint of [false,true]) {
    const game = createScenes(element(),{},bank,{}, {show() {}, sync() {}});
    const {session,mixer} = game;
    mixer.schedule = t.mock.fn();
    mixer.ctx = {currentTime:15.9};
    mixer.master = {read:() => 0};
    session.quantum = 8;
    session.controls[0].mute = true;
    session.start(0);
    const pad = kind => game.action(kind,1,undefined,undefined,true);
    pad('scene');
    assert.equal(session.pending.at,16);
    mixer.ctx.currentTime = 16.1;
    if (repaint) game.paint();
    pad('sceneOriginal');
    assert.equal(session.scene,1);
    assert.equal(session.pending,null);
    assert.equal(mixer.schedule.mock.callCount(),1);
    assert.equal(session.controls[0].mute,true);

    // A fresh double tap on the current scene can still reset it.
    mixer.ctx.currentTime = 17;
    pad('scene');
    pad('sceneOriginal');
    assert.equal(session.pending.at,32);
    assert.equal(session.pending.controls[0].mute,false);
  }
});

test('Focus shares the Song layout, with exactly one Dub send per channel', () => {
  for (const automatic of [true,false]) {
    const session = new Session(120,{automatic});
    for (let index = 0; index < 8; index++) {
      session.navigate('select',index);
      assert.equal(session.focus,true);
      const keys = new Set();
      for (const [n,effect] of effects.entries()) {
        const col = n % 8, row = knobRows[Math.floor(n/8)];
        const c = session.control(col,row);
        const useMacro = effect.key === 'dub' && (automatic || index === 5);
        assert.deepEqual(c,{index,key:useMacro ? 'gesture' : effect.key,label:effect.label});
        assert.equal(session.read(col,row),defaults(automatic)[index][c.key]);
        assert.ok(Number.isInteger(session.read(col,row)));
        keys.add(c.key);
      }
      assert.equal(keys.size,24);
      for (let i = 0; i < 8; i++) {
        assert.equal(session.control(i,'level').index,i);
        assert.equal(session.control(i,'mute').index,i);
      }
    }
    const dub = session.control(1,'space');
    session.controls[7][dub.key] = 66;
    session.navigate('select',7);
    assert.equal(session.focus,false);
    assert.equal(session.read(7,'gesture'),automatic ? 66 : 44);
  }
});

test('channel FX reset restores the bank sound without moving the mix or a pending transition', () => {
  for (const automatic of [true,false]) {
    const s = new Session(120,{automatic});
    s.start(1);
    s.request(2,1.25);
    const queued = s.pending;
    s.navigate('select',4);
    for (const [i,c] of s.controls.entries()) {
      for (const {key} of assignableEffects) c[key] = 77;
      Object.assign(c,{gesture:98,level:i*12,mute:i%2 === 0});
    }
    const expected = structuredClone(s.controls);
    for (const [i,base] of defaults(automatic).entries()) {
      const {level,mute} = expected[i];
      expected[i] = {...base,level,mute};
      s.resetEffects(i);
      assert.deepEqual(s.controls,expected);
      assert.equal(s.index,4);
      assert.equal(s.focus,true);
      assert.equal(s.pending,queued);
      assert.equal(s.startTime,1);
    }
  }
});

test('Hardware navigation and quantized scene changes leave the same channel in Focus', () => {
  const s = new Session(120,{automatic:true});
  s.start(1);
  const controller = new LaunchControl({
    read:(i,field) => s.read(i,field),
    navigation:(kind,by) => s.navigate(kind,by),
    action(kind,i,field,value) {
      if (kind === 'scene') return s.request(i,1.25);
      const {index,key} = s.control(i,field);
      s.controls[index][key] = value;
    },
  });
  const button = cc => {
    controller.feed([191,cc,127]);
    controller.feed([191,cc,0]);
  };
  button(103);
  assert.equal(s.index,0);
  button(102);
  button(107);
  button(107);
  assert.equal(s.focus,true);
  assert.equal(s.index,1);
  button(48);
  assert.deepEqual(s.pending,{scene:3,at:3});
  controller.feed([191,19,64]);
  controller.feed([191,19,127]);
  assert.equal(s.controls[1].pan,100);
  assert.equal(s.controls[6].pan,50);
  for (const [cc,key] of [[30,'morph'],[31,'rift'],[32,'gong'],[33,'cloud'],[34,'spectre'],[35,'warp']]) {
    controller.feed([191,cc,90]);
    assert.equal(s.controls[1][key],0, 'wait for pickup');
    controller.feed([191,cc,0]);
    controller.feed([191,cc,127]);
    assert.equal(s.controls[1][key],100);
    if (cc !== 30) assert.equal(s.controls[cc - 29][key],0, 'the physical column is untouched');
  }
  s.advance(3);
  assert.equal(s.scene,3);
  assert.equal(s.index,1);
  assert.equal(s.read(6,'filter'),100);
  assert.deepEqual(Array.from({length:8},(_,i) => s.read(i,'gesture')),[0,100,100,100,100,100,100,0]);
  assert.equal(s.controls[1].cloudSize,26);
  assert.equal(s.controls[1].cloudDensity,39);
  button(106);
  assert.equal(s.focus,false);
  button(65);
  assert.equal(s.focus,true);
  for (let i=0;i<10;i++) button(102);
  assert.equal(s.index,7);
  button(65);
  assert.equal(s.focus,false);
  assert.deepEqual(shortcut({key:'f',code:'KeyF'}),['scene',1]);
});

test('Legacy scene mixes acquire neutral Focus values and keep their original macros', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const project = {id:'legacy',revision:6};
  const old = {filter:80,space:43,gesture:9,mute:true,level:25};
  let saved = JSON.stringify({revision:6,monitor:.55,quantum:4,controls:Array(8).fill(old)});
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:() => saved,setItem:(_,text) => { saved=text; },
  }});
  t.after(() => descriptor ? Object.defineProperty(globalThis,'localStorage',descriptor) : delete globalThis.localStorage);
  const s = new Session(120,{automatic:true});
  s.controls = loadSettings(project,true).controls;
  assert.deepEqual(s.controls[2],{...defaults(true)[2],...old});
  s.navigate('select',2);
  assert.equal(s.read(1,'space'),9);
  Object.assign(s.controls[2],{cloud:35,spectre:83,warp:41,morph:25,rift:98,gong:72,
    cloudSize:46,cloudDensity:58,cloudSpray:71,resonatorRoot:62,resonatorChord:91});
  saveSettings(project,s,.55);
  const restored = loadSettings(project,true);
  assert.deepEqual(restored.controls,s.controls);
  assert.equal(restored.focus,undefined);
  saved = saved.replace('"cloud":35','"cloud":101');
  assert.equal(loadSettings(project,true),undefined);
});
