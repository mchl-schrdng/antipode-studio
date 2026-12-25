import test from 'node:test';
import assert from 'node:assert/strict';
import {Session, loadSettings, saveSettings, scenes, shortcut, defaults, gainDb, cutoffHz, format, sourceId} from '../web/live/session.mjs';
import {Mixer} from '../web/live/audio.mjs';

const bpm = 202 * 240 / 337;
const ids = [...Array.from({length:10}, (_,i) => sourceId(i+1)), 'neb01b', 'neb02b', 'neb03b'];
const bank = {bpm, clips: Object.fromEntries(ids.map(id => [id, {gainDb:0, bars:8, buffer:{id, duration:8*240/bpm}}]))};

test('The live grid keeps unrounded tempo and covers ten sources', () => {
  const song = new Session(bank.bpm);
  assert.ok(Math.abs(song.bar*202 - 337) < 1e-10);
  const slots = new Set(scenes.flatMap(s=>s.slots).filter(Boolean));
  slots.add(10);
  assert.equal(slots.size,10);
  assert.ok([...slots].every(id => !!bank.clips[sourceId(id)]));
});

test('A pending request can be cancelled, replaced, and committed once', () => {
  const s = new Session(120);
  s.request(1,0);
  assert.equal(s.scene,1);
  assert.equal(s.start(10),true);
  s.request(2,10.05);
  assert.equal(s.beatsLeft(10.05),4);
  s.request(2,10.3);
  assert.equal(s.pending,null);
  s.request(2,10.5);
  s.request(3,10.6);
  assert.deepEqual(s.pending,{scene:3,at:12});
  assert.equal(s.request(4,11.95),false);
  assert.equal(s.advance(11.999),false);
  assert.equal(s.advance(12),true);
  assert.equal(s.advance(12.1),false);
  assert.equal(s.scene,3);
  assert.equal(s.request(3,12.1),true);
  assert.equal(s.pending,null);
});

test('the original mix lands on the queued beat, even when relaunching the current scene', () => {
  for (const automatic of [true,false]) {
    const s = new Session(120,{automatic});
    s.quantum = 2;
    s.navigate('select',3);
    s.controls[2].mute = true;
    Object.assign(s.controls[6],{level:0,freeze:100,filter:0,gesture:99});
    const outgoing = s.controls;
    s.start(1);
    s.request(2,2);
    assert.ok(s.request(2,2.2,true));
    assert.equal(s.pending.at,5);
    assert.deepEqual(s.pending.controls,defaults(automatic));
    outgoing[0].level = 15;
    assert.equal(s.advance(4.99),false);
    assert.equal(s.controls,outgoing);
    assert.equal(s.advance(5),true);
    assert.deepEqual(s.controls,defaults(automatic));
    assert.equal(s.index,3);
    assert.equal(s.focus,true);
    assert.equal(s.startTime,1);
    s.controls[4].mute = true;
    s.request(2,5.5,true);
    assert.equal(s.pending.at,9);
    assert.ok(s.advance(9));
    assert.equal(s.controls[4].mute,false);
  }
});

test('cancel, replace, stop and the transition lock never leak a pending reset', () => {
  const s = new Session(120);
  s.controls[3].mute = true;
  s.start(0);
  s.request(2,.1,true);
  s.request(2,.5);
  assert.equal(s.pending,null);
  s.request(2,.7,true);
  s.request(3,1);
  assert.equal(s.request(3,1.95,true),false);
  assert.equal(s.advance(2),true);
  assert.equal(s.controls[3].mute,true);
  s.request(2,2.2,true);
  s.stop(true);
  assert.equal(s.request(2,3,true),false);
  assert.equal(s.advance(4),false);
  assert.equal(s.controls[3].mute,true);
  s.stop();
  assert.equal(s.request(1,4,true),true);
  assert.deepEqual(s.controls, defaults());
  assert.equal(s.scene,1);
});

test('After the scheduling boundary, target the next complete interval', () => {
  const s = new Session(120);
  s.quantum = 4;
  s.start(.1);
  s.request(2,8.05);
  assert.equal(s.pending.at,16.1);
  s.advance(16.1);
  assert.equal(s.scene,2);
});

test('Safety stop clears queued scenes and preserves mutes and gain until rearmed', () => {
  const s = new Session(120);
  s.start(0);
  s.controls[3].mute = true;
  s.controls[0].level = 0;
  s.request(2,1.9);
  s.stop(true);
  assert.equal(s.pending,null);
  assert.equal(s.start(3),false);
  assert.equal(s.request(2,3),false);
  s.stop();
  s.start(4);
  s.request(2,5);
  s.advance(6);
  assert.equal(s.scene,2);
  assert.ok(s.controls[3].mute);
  assert.equal(s.controls[0].level,0);
  assert.equal(s.bars(6),1);
});

test('Sensible control endpoints, unity and silence', () => {
  assert.equal(gainDb(defaults()[0].level),0);
  assert.equal(gainDb(100),3);
  assert.equal(gainDb(0),-Infinity);
  assert.equal(cutoffHz(0),100);
  assert.equal(cutoffHz(100),20000);
  assert.equal(format('level',0),'−∞ dB');
  assert.equal(format('filter',100),'20 kHz');
});

test('AZERTY keys and shortcut priority', () => {
  assert.deepEqual(shortcut({key:'é',code:'Digit2'}),['mute',1]);
  assert.deepEqual(shortcut({key:'R',shiftKey:true}),['take']);
  assert.deepEqual(shortcut({key:'r'}),['scene',4]);
  assert.deepEqual(shortcut({key:'Escape',shiftKey:true}),['panic']);
  for (const flag of ['ctrlKey','metaKey','repeat','isComposing','altKey']) {
    assert.equal(shortcut({key:'d',[flag]:true}),undefined);
  }
});

function instrument() {
  const starts = [];
  const param = () => ({value:1,setTargetAtTime(){},setValueAtTime(){},linearRampToValueAtTime(){},cancelScheduledValues(){}});
  const node = () => ({connect: other=>other,disconnect(){},gain:param()});
  const ctx = {
    currentTime:1,
    createGain:node,createConvolver:node,createDelay:()=>({...node(),delayTime:param()}),
    createBiquadFilter:()=>({...node(),Q:param(),frequency:param()}),
    createAnalyser:node,
    createBufferSource() {
      return {...node(),playbackRate:param(),start(at){this.at=at; starts.push(this);},stop(at){this.stopped=at;}};
    },
  };
  const mixer = new Mixer(bank);
  mixer.ctx = ctx;
  mixer.input = node();
  mixer.output = node();
  mixer.space = {};
  mixer.vault = {};
  return {mixer,ctx,starts};
}

test('automatic scenes use one shared room, including during a cancelled change', async () => {
  const {ctx,starts} = instrument();
  const clip = {gainDb:0, bars:2, buffer:{duration:4}};
  const automatic = {automatic:true, bpm:120, clips:{neb100:clip,neb108:clip},
    scenes:[100,108].map(id => ({slots:[id,0,0,0,0,0,0,0]}))};
  const impulses = [];
  ctx.sampleRate = 1000;
  ctx.createWaveShaper = ctx.createGain;
  ctx.createBuffer = (_,length) => {
    impulses.push(length);
    return {getChannelData:() => new Float32Array(length)};
  };
  const mixer = new Mixer(automatic, null, {context:ctx, wake:async()=>{}, liveBus:ctx.createGain});
  await mixer.prepare();
  assert.deepEqual(impulses,[3800]);
  mixer.begin(new Session(120,automatic),1);
  mixer.schedule({scene:1,at:3});
  mixer.schedule(null);
  assert.equal(starts[0].buffer,clip.buffer);
  assert.equal(starts[1].stopped,ctx.currentTime);
  mixer.stop(true);
});

test('Audio schedule keeps voices in phase and avoids a second one-shot on Trance', () => {
  const {mixer,ctx,starts} = instrument();
  const s = new Session(bank.bpm);
  s.request(1,0);
  mixer.begin(s,1);
  assert.ok(starts.some(node=>node.buffer.id==='neb07'));
  const air = mixer.live.voices[5];
  mixer.schedule({scene:2,at:3});
  const kick = starts.find(node=>node.buffer.id==='neb04');
  assert.equal(kick.at,3);
  assert.equal(starts.find(node=>node.buffer.id==='neb06').at,3);
  assert.equal(starts.find(node=>node.buffer.id==='neb09').loop,false);
  ctx.currentTime=3;
  mixer.commit();
  assert.notEqual(mixer.live.voices[5],air);
  const tail = mixer.live.voices[7];
  mixer.schedule({scene:3,at:5});
  ctx.currentTime=5;
  mixer.commit();
  assert.equal(mixer.live.voices[7],tail);
  assert.equal(starts.filter(node=>node.buffer.id==='neb04').length,1);
  assert.equal(starts.filter(node=>node.buffer.id==='neb09').length,1);
  assert.ok(Math.abs(kick.buffer.duration/kick.playbackRate.value - s.bar*8)<1e-10);
  mixer.stop(true);
  assert.ok(starts.every(n=>n.stopped<=5));
});

test('Replacing and cancelling scheduled transitions stops orphan voices', () => {
  const {mixer,starts} = instrument();
  const s = new Session(bank.bpm);
  mixer.begin(s,1);
  const orbit = mixer.live.voices[0];
  mixer.schedule({scene:2,at:3});
  mixer.schedule({scene:1,at:3});
  mixer.schedule(null);
  assert.equal(mixer.live.next,null);
  assert.equal(mixer.live.voices[0],orbit);
  assert.ok(starts.filter(n=>n.at===3).every(n=>n.stopped<3));
  mixer.stop(true);
});

test('One hundred transitions stay on the original clock without quantization drift', () => {
  const {mixer, ctx} = instrument();
  const s = new Session(bank.bpm);
  s.quantum = 8;
  mixer.begin(s,1);
  s.start(1);
  for (let i = 1; i <= 100; i++) {
    const scene = i % 2 ? 1 : 2;
    assert.ok(s.request(scene,ctx.currentTime));
    mixer.schedule(s.pending);
    const frame = Math.round(s.pending.at * 48000);
    assert.equal(frame, Math.round((1 + i * 8 * 337 / 202) * 48000));
    ctx.currentTime = s.pending.at;
    assert.ok(s.advance(ctx.currentTime));
    mixer.commit();
    assert.equal(mixer.live.voices[5].at, ctx.currentTime);
    if (scene === 2) {
      assert.equal(mixer.live.voices[3].at, ctx.currentTime);
      assert.equal(mixer.live.voices[4].at, ctx.currentTime);
    }
  }
  mixer.stop(true);
});

test('Scene controls reject bank changes, old revisions and corrupted settings', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  let saved;
  Object.defineProperty(globalThis,'localStorage',{configurable:true, value:{
    getItem: () => saved, setItem: (key, value) => { saved = value; },
  }});
  t.after(() => previous ? Object.defineProperty(globalThis,'localStorage',previous) : delete globalThis.localStorage);
  const s = new Session(100);
  const project = {id:'test',revision:4};
  s.controls[7].level = 57;
  s.request(2,0);
  s.start(1);
  saveSettings(project,s,0);
  assert.deepEqual(loadSettings(project, false), {revision:4, controls:s.controls, quantum:1, monitor:0, automatic:false});
  assert.equal(loadSettings(project, true), undefined);
  assert.equal(loadSettings(project).monitor, 0);
  saved = saved.replace(',"automatic":false', '');
  assert.deepEqual(loadSettings(project, false).controls, s.controls);
  assert.equal(loadSettings({...project,revision:5}),undefined);
  saved = saved.replace('"level":57','"level":1000');
  assert.equal(loadSettings(project),undefined);
  saved = '{';
  assert.equal(loadSettings(project),undefined);
});

test('An exit during wake never reconnects a stale live graph', async () => {
  const mixer = new Mixer(bank,null,{wake:async()=>{}});
  const preparing = mixer.prepare();
  mixer.dispose();
  await preparing;
  assert.equal(mixer.ctx,undefined);
  assert.equal(mixer.space,undefined);
});
