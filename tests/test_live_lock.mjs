import test from 'node:test';
import assert from 'node:assert/strict';
import {Session, defaults, sourceId} from '../web/live/session.mjs';
import {createScenes} from '../web/live/scenes.mjs';

function bank() {
  const names = ['Kick','Bass','Perc','Hats','Lead','Pad','Air','FX'];
  const clips = {};
  const scenes = ['A','B','C','D','E'].map((name,n) => ({
    name, key:name,
    slots:names.map((title,i) => {
      const slot = 100 + i + (i === 6 ? 0 : n * 8);
      clips[sourceId(slot)] = {title, label:String(slot), peaks:[]};
      return slot;
    }),
  }));
  return {
    automatic:true, bpm:128, bars:8, names, sources:names, scenes, clips,
    previews:scenes[0].slots, locked:names.map((_,i) => i === 6),
    gestures:['Low cut','Sweep','Dub','Flanger','Resonance','Freeze','Cloud','Dub'],
    macros:['highpass','grain','gesture','flanger','q','freeze','cloud','gesture'],
  };
}

test('independent locks keep the actual source through five scenes without rewriting the bank', () => {
  const b = bank(), before = structuredClone(b);
  const s = new Session(b.bpm,b);
  assert.deepEqual(s.locked,b.locked);
  assert.ok(s.request(1,0));
  assert.ok(s.toggleLock(1,0));
  assert.ok(s.start(0));
  s.quantum = 8;
  for (const [step, scene] of [2,3,4,0].entries()) {
    const now = step * 15;
    if (scene === 3) assert.ok(s.toggleLock(4,now));
    const current = s.slots;
    assert.ok(s.request(scene,now + .1));
    assert.equal(s.pending.at,now + 15);
    assert.equal(s.advance(now + 14.999),false);
    assert.equal(s.slots,current);
    assert.ok(s.advance(now + 15));
    assert.deepEqual(s.slots,b.scenes[scene].slots.map((slot,i) =>
      i === 1 ? b.scenes[1].slots[1] : i === 4 ? b.scenes[2].slots[4] : slot));
  }
  // Unlocking is silent. The current pad can then recall just the released source.
  assert.ok(s.toggleLock(1,60));
  assert.equal(s.slots[1],b.scenes[1].slots[1]);
  assert.ok(s.request(0,61));
  assert.ok(s.advance(75));
  assert.equal(s.slots[1],b.scenes[0].slots[1]);
  assert.equal(s.slots[4],b.scenes[2].slots[4]);
  assert.ok(s.request(0,76));
  assert.equal(s.pending,null);
  assert.deepEqual(b,before);
});

test('lock changes replace a queued plan on the same downbeat and respect the safety window', () => {
  const b = bank(), s = new Session(b.bpm,b);
  s.start(0);
  s.request(4,.25,true);
  const first = s.pending;
  assert.ok(s.toggleLock(1,.5));
  assert.equal(first.locked[1],false);
  assert.equal(s.pending.at,first.at);
  assert.equal(s.pending.slots[1],b.scenes[0].slots[1]);
  assert.equal(s.pending.controls[1],s.controls[1]);
  assert.ok(s.toggleLock(1,.75));
  assert.equal(s.pending.slots[1],b.scenes[4].slots[1]);
  assert.notEqual(s.pending.controls[1],s.controls[1]);
  const final = s.pending;
  assert.equal(s.toggleLock(1,final.at - .04),false);
  assert.equal(s.pending,final);
  assert.equal(s.locked[1],false);
  s.stop(true);
  assert.equal(s.pending,null);
  assert.equal(s.toggleLock(6,2),false);
  assert.equal(s.advance(3),false);
  assert.equal(s.scene,0);
});

test('only occupied strips can be locked, including when a later scene is empty there', () => {
  const b = bank();
  b.scenes[0].slots[3] = 0;
  b.locked[3] = true;
  const s = new Session(b.bpm,b);
  assert.equal(s.locked[3],false);
  assert.equal(s.toggleLock(3,0),false);
  s.request(2,0);
  s.toggleLock(3,0);
  s.controls[3].mute = true;
  s.request(0,0,true);
  assert.equal(s.slots[3],b.scenes[2].slots[3]);
  assert.equal(s.controls[3].mute,true);
  s.toggleLock(3,0);
  s.request(0,0);
  assert.equal(s.slots[3],0);
});

// Keep real scene actions and surface updates, with a controllable audio clock.
function desk(t) {
  const buttons = new Map();
  const element = () => ({
    getElementById:element, querySelector:element, querySelectorAll:() => [],
    classList:{toggle() {}, contains:() => false}, dataset:{}, style:{setProperty() {}},
    children:[{}, {}, {}, {}], lastElementChild:{}, appendChild:element,
    append() {}, before() {}, prepend() {}, replaceChildren() {},
    setAttribute(key,value) {
      this[key] = value;
      if (key === 'aria-label') buttons.set(value,this);
    },
  });
  const platform = {document:{createElement:element}, localStorage:{getItem:() => null}};
  for (const [key,value] of Object.entries(platform)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key]);
  }
  const rearm = t.mock.fn(), show = t.mock.fn(), start = t.mock.fn();
  const game = createScenes(element(),{},bank(),{},{
    action:(...args) => game.action(...args), sync:() => game.sync(), rearm, show, start,
  });
  const {mixer,session} = game;
  mixer.schedule = t.mock.fn();
  mixer.commit = t.mock.fn();
  mixer.ctx = {currentTime:.25};
  const midi = (kind,i,key,value) => game.action(kind,i,key,value,true);
  function land() {
    mixer.ctx.currentTime = session.pending.at;
    game.midi.beforeInput();
  }
  return {game,mixer,session,buttons,rearm,show,start,midi,land};
}

test('a stopped double tap starts once with the held sources and only resets free strips', t => {
  const {session,mixer,midi,start} = desk(t);
  midi('lock',2);
  midi('input',2,'level',12);
  midi('mute',6);
  midi('mute',1);
  midi('scene',2);
  assert.equal(session.scene,2);
  assert.equal(session.controls[1].mute,true);
  assert.equal(start.mock.callCount(),0);
  midi('sceneOriginal',2);
  assert.equal(start.mock.callCount(),1);
  assert.equal(mixer.schedule.mock.callCount(),0);
  assert.equal(session.pending,null);
  assert.equal(session.slots[2],102);
  assert.equal(session.controls[2].level,12);
  assert.equal(session.controls[6].mute,true);
  assert.equal(session.controls[1].mute,false);
});

test('cancelling a replanned scene drops the launch and retains the current lock state', t => {
  const {session,mixer,midi} = desk(t);
  session.start(0);
  midi('scene',3);
  midi('lock',1);
  const {at} = session.pending;
  midi('scene',0);
  assert.equal(session.pending,null);
  assert.equal(mixer.schedule.mock.calls.at(-1).arguments[0],null);
  mixer.ctx.currentTime = at;
  assert.equal(session.advance(at),false);
  assert.equal(session.scene,0);
  assert.equal(session.locked[1],true);
  midi('scene',4);
  assert.equal(session.pending.slots[1],101);
  midi('lock',6);
  midi('lock',1);
  assert.deepEqual(session.pending,{scene:4,at:at + session.bar});
  assert.equal(mixer.schedule.mock.calls.at(-1).arguments[0],session.pending);
});

test('a panel lock during a MIDI double tap keeps the upgrade, latest edits and caught faders', t => {
  const {game,session,mixer,midi,land,buttons,rearm} = desk(t);
  const lock = buttons.get('Lock · Bass');
  assert.equal(buttons.get('Lock · Air')['aria-pressed'],'true');
  session.start(0);
  midi('scene',3);
  lock.onclick();
  assert.equal(lock['aria-pressed'],'true');
  midi('sceneOriginal',3);
  assert.equal(mixer.schedule.mock.callCount(),3);
  assert.equal(mixer.schedule.mock.calls.at(-1).arguments[0],session.pending);
  assert.ok(session.pending.controls);
  midi('input',1,'level',33);
  midi('input',1,'gesture',60);
  midi('input',6,'gesture',42);
  midi('input',0,'level',0);
  midi('mute',0);
  land();
  assert.equal(mixer.commit.mock.callCount(),1);
  assert.equal(session.scene,3);
  assert.equal(session.slots[1],101);
  assert.equal(session.controls[1].level,33);
  assert.equal(session.controls[1].grain,60);
  assert.equal(game.midi.read(6,'gesture'),42);
  assert.equal(session.controls[6].cloud,42);
  assert.deepEqual(session.controls[0],defaults(true)[0]);
  assert.match(lock.title,/From A/);
  const pickup = rearm.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(new Set(pickup),new Set([0,2,3,4,5,7]));
  assert.equal(session.focus,false);
});

test('original-mix recall in Focus preserves live resets and does not rearm held knobs', t => {
  const {session,midi,land,rearm} = desk(t);
  session.start(0);
  midi('select',6);
  midi('input',6,'level',31);
  midi('input',0,'gesture',81);
  assert.equal(session.controls[6].freeze,81);
  midi('sceneOriginal',1);
  midi('resetEffects',6);
  rearm.mock.resetCalls();
  land();
  assert.deepEqual(session.controls[6],{...defaults(true)[6],level:31});
  assert.ok(rearm.mock.calls.every(({arguments:[i,key]}) => i !== 6 && key === 'level'));
  assert.equal(rearm.mock.callCount(),7);
  assert.ok(session.focus);
  assert.equal(session.index,6);
  midi('sceneOriginal',2);
  midi('reset',6);
  land();
  assert.deepEqual(session.controls[6],defaults(true)[6]);
  assert.ok(session.locked[6]);
});

test('a failed reschedule rolls back the lock and clears the pending launch in the panel', t => {
  const {session,mixer,midi,buttons,show} = desk(t);
  session.start(0);
  midi('scene',1);
  mixer.schedule.mock.mockImplementationOnce(() => { throw Error('Cannot open clip'); });
  midi('lock',1);
  assert.equal(session.pending,null);
  assert.equal(session.scene,0);
  assert.equal(session.locked[1],false);
  assert.equal(buttons.get('Lock · Bass')['aria-pressed'],'false');
  assert.equal(show.mock.calls.at(-1).arguments[0],'Cannot open clip');
});
