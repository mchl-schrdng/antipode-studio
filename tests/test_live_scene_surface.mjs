import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSurface} from '../web/live/surface.mjs';
import {Session, sourceId} from '../web/live/session.mjs';

function element() {
  const children = new Map(), classes = new Set();
  function child(key) {
    if (!children.has(key)) children.set(key,element());
    return children.get(key);
  }
  return {
    children:[{}, {}, {}, {}], lastElementChild:{}, dataset:{}, style:{setProperty() {}},
    getElementById:child, querySelector:child, querySelectorAll:() => [],
    classList:{
      toggle:(name,on) => on ? classes.add(name) : classes.delete(name),
      contains:name => classes.has(name),
    },
    setAttribute(key,value) { this[key] = value; },
    append(...items) { this.children.push(...items); },
    appendChild:item => item, before() {}, prepend() {}, replaceChildren() {}, showModal() { this.open = true; }, close() { this.open = false; },
  };
}

test('scene locks follow the playing clip, including a queued switch and a same-scene return', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:element}});
  t.after(() => previous ? Object.defineProperty(globalThis,'document',previous) : delete globalThis.document);
  const root = element(), channels = [];
  root.getElementById('bank').append = node => channels.push(node);
  const names = ['Kick','Bass','Perc','Hats','Synth','Pad','Orbit','FX'];
  const scenes = [
    {name:'Blue',key:'O',slots:[100,101,102,103,104,105,106,0]},
    {name:'Red',key:'F',slots:[110,111,112,113,114,115,106,117]},
  ];
  const clips = {};
  for (const slot of scenes.flatMap(s => s.slots).filter(Boolean)) {
    clips[sourceId(slot)] = {title:'Clip ' + slot, label:'Source ' + slot, peaks:[slot/120]};
  }
  const bank = {
    names, sources:names, scenes, clips, automatic:true,
    previews:[100,101,102,103,104,105,106,117], locked:names.map(name => name === 'Orbit'),
  };
  const session = new Session(128,bank);
  const action = t.mock.fn();
  const view = createSurface(root,session,bank,action);
  const at = (i,key) => channels[i].querySelector(key);
  const morph = at(0,'.morph-mark');
  const hint = root.getElementById('macro-note');
  session.navigate('select',0);
  view.dials();
  session.controls[0].morph = 74;
  view.input(1,'gesture');
  view.readout(1,'gesture');
  assert.equal(hint.textContent,'Bypass · 08 empty');
  assert.equal(morph.hidden,true);
  const lock = at(1,'.scene-lock');
  const wave = at(1,'.wave').innerHTML;
  assert.equal(lock['aria-label'],'Lock · Bass');
  assert.equal(lock['aria-pressed'],'false');
  assert.equal(at(7,'.scene-lock').disabled,true);
  lock.onclick();
  assert.deepEqual(action.mock.calls[0].arguments,['lock',1]);
  session.start(0);
  session.request(1,0.2);
  session.toggleLock(1,0.4);
  view.sync();
  assert.equal(lock['aria-pressed'],'true');
  assert.equal(channels[1].classList.contains('coming'),false);
  assert.equal(channels[0].classList.contains('coming'),true);
  assert.equal(at(7,'.state').textContent,'Queued');
  assert.equal(at(7,'.scene-lock').disabled,true);
  assert.equal(hint.textContent,'Bypass · 08 empty');

  session.advance(2);
  view.sync();
  assert.equal(at(1,'.wave').innerHTML,wave);
  assert.equal(at(1,'.channel-title b').textContent,'Clip 101');
  assert.equal(at(1,'.state').textContent,'Scene 01');
  assert.match(lock['aria-description'],/Blue/);
  assert.equal(at(6,'.state').textContent,'Loop');
  assert.equal(at(6,'.scene-lock')['aria-pressed'],'true');
  assert.equal(at(7,'.scene-lock').disabled,false);
  assert.equal(hint.textContent,'From 08 · Clip 117');
  assert.equal(morph.hidden,false);

  session.toggleLock(1,2.1);
  session.request(1,2.2);
  view.sync();
  assert.equal(at(1,'.wave').innerHTML,wave);
  assert.equal(channels[1].classList.contains('coming'),true);
  session.advance(4);
  view.sync();
  assert.equal(lock['aria-pressed'],'false');
  assert.notEqual(at(1,'.wave').innerHTML,wave);
  assert.equal(at(1,'.channel-title b').textContent,'Clip 111');
  assert.equal(at(1,'.state').textContent,'Loop');
});

test('Focus macros follow the playing clip, stay marked in Mix and clear on reset', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:element}});
  t.after(() => previous ? Object.defineProperty(globalThis,'document',previous) : delete globalThis.document);
  const root = element(), channels = [];
  root.getElementById('bank').append = node => channels.push(node);
  const names = ['Kick','Bass','Perc','Hats','Acid','Pad','Orbit','Fault'];
  const slots = [1,2,3,4,5,6,7,8];
  const bank = {
    names, sources:names, automatic:true, previews:slots,
    scenes:[{name:'One',slots},{name:'Two',slots:[1,2,3,4,5,6,9,8]}],
    clips:{neb07:{title:'Orbit',peaks:[.7]},neb09:{title:'Return',peaks:[.3]}},
  };
  const session = new Session(128,bank);
  const action = t.mock.fn();
  const view = createSurface(root,session,bank,action);
  const marker = (i,key='cloud') => channels[i].querySelector('.' + key + '-mark');
  const target = root.getElementById('target');
  session.navigate('select',6);
  view.dials();
  view.selection();
  assert.equal(target.textContent,'Focus 07 · Orbit');
  assert.equal(root.getElementById('parameter').textContent,'Cloud');
  const caption = channels[4].querySelector('.dials').children.at(-1).children.at(-1);
  caption.onclick();
  assert.equal(root.getElementById('trim-title').textContent,'Cloud 07');
  assert.equal(root.getElementById('cloudSize-value').textContent,'141 ms');
  assert.equal(root.getElementById('cloudDensity-value').textContent,'20 grains/s');
  assert.equal(root.getElementById('cloudSpray-value').textContent,'35%');
  const size = root.getElementById('cloudSize');
  size.valueAsNumber = 66;
  size.oninput();
  assert.deepEqual(action.mock.calls[0].arguments,['trim',6,'cloudSize',66]);
  session.controls[6].level = 0;
  session.controls[6].cloudLegacy = true;
  for (const [i,key,label] of [[1,'morph','Morph'],[2,'rift','Rift'],[3,'gong','Gong'],
    [5,'spectre','Spectre'],[6,'warp','Warp']]) {
    const knob = channels[i].querySelector('.dials').children.at(-1).children.at(-2);
    assert.ok(knob.classList.contains(key));
    assert.equal(knob['aria-label'],'Orbit · ' + label);
    session.controls[6][key] = 71;
    view.input(i,'gesture');
    view.readout(i,'gesture');
    assert.equal(root.getElementById('parameter').textContent,label);
    assert.equal(root.getElementById('value').textContent,'71%');
    assert.equal(root.getElementById('macro-note').textContent,'Fader down');
    assert.equal(marker(6,key).hidden,false);
    assert.equal(marker(5,key).hidden,true);
  }
  session.controls[6].cloud = 52;
  view.input(4,'gesture');
  view.readout(4,'gesture');
  assert.equal(root.getElementById('macro-note').textContent,'Fader down');
  assert.equal(marker(6).hidden,false);
  assert.equal(marker(4).hidden,true);
  session.request(1,0);
  view.sync();
  assert.equal(target.textContent,'Focus 07 · Return');
  assert.equal(root.getElementById('value').textContent,'52%');
  session.navigate('focus');
  view.dials();
  view.selection();
  assert.equal(root.getElementById('effect-trims').open,false);
  assert.equal(root.getElementById('macro-note').hidden,true);
  const macros = ['morph','rift','gong','cloud','spectre','warp'];
  for (const key of macros) assert.equal(marker(6,key).hidden,false);
  session.resetEffects(6);
  view.reset();
  for (const key of macros) assert.equal(marker(6,key).hidden,true);
});
