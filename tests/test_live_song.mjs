import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commandLayout} from '../web/live/connection.mjs';
import {LaunchControl} from '../web/live/midi.mjs';
import {bindKnob, createSet, effects} from '../web/live/set.mjs';
import {Console, createSong, loopAt, songShortcut} from '../web/live/song.mjs';

function song(count = 10) {
  const tracks = Array.from({length:count}, (_,i) => ({
    id:'track' + i, name:'Track ' + (i + 1), muted:false, starts:[0], loopBars:4, offset:0,
  }));
  return {tracks, bpm:120, bars:18.25};
}

test('Track crosses banks in both directions and stays on the current bus page', () => {
  const set = createSet(song(19));
  const desk = new Console(set);
  desk.step(-1);
  assert.equal(desk.selected, set.tracks[0]);
  for (const track of set.tracks) {
    assert.equal(desk.selected, track);
    desk.step(1);
  }
  assert.equal(desk.selected, set.tracks.at(-1));
  desk.page(1);
  desk.step(-1);
  assert.equal(desk.selected, set.tracks[7]);
  desk.page(2,7);
  assert.equal(desk.selected, set.tracks[18]);
  desk.page(desk.pages + 1);
  assert.equal(desk.groups, true);
  desk.step(-1);
  assert.equal(desk.selected, set.groups[0]);
  desk.step(8);
  assert.equal(desk.selected, set.groups[7]);
  assert.equal(desk.trackBank, 2);
  desk.page(desk.trackBank);
  assert.equal(desk.selected, set.tracks[18]); // Return to the same strip after the bus page.
  desk.page(desk.pages);
  assert.equal(desk.selected,set.groups[7]);
});

test('Focus uses every encoder on one track or group, leaving faders on their columns', () => {
  const desk = new Console(createSet(song()));
  desk.focus = true;
  for (const page of [1, desk.pages]) {
    desk.page(page,1);
    const assigned = [];
    for (const field of ['filter','space','gesture']) {
      for (let i = 0; i < 8; i++) {
        const {channel,key} = desk.control(i,field);
        assert.equal(channel, desk.selected);
        assigned.push(key);
      }
    }
    assert.deepEqual(assigned, effects.map(e => e.key));
    for (let i = 0; i < 8; i++) {
      assert.equal(desk.control(i,'level')?.channel, desk.visible[i]);
    }
  }
});

test('the MIDI legend follows assignments, empty columns, Focus and group names', () => {
  const set = createSet(song());
  const desk = new Console(set);
  const layout = () => commandLayout({describe:desk.describe.bind(desk)});
  bindKnob(set.tracks[8], 2, 'freeze');
  desk.page(1,1);
  const rows = layout();
  assert.deepEqual(rows.slice(0,3).map(r => r.label), ['Row 1','Row 2','Row 3']);
  assert.equal(rows[2].controls[0].name, 'Track 9 · Freeze');
  for (const row of rows.slice(0,5)) assert.equal(row.controls[7].name, 'Unused');
  assert.deepEqual(rows[5].controls.map(c => c.name), [
    'Previous', 'Next', 'Groups', 'Focus', 'Loop', 'Play / stop', 'Record', 'Silence',
  ]);
  desk.focus = true;
  const focus = layout();
  assert.deepEqual(focus[2].controls.map(({cc,name}) => [cc,name]), [
    [29,'Track 10 · Freeze'], [30,'Track 10 · Morph'], [31,'Track 10 · Rift'], [32,'Track 10 · Gong'],
    [33,'Track 10 · Cloud'], [34,'Track 10 · Spectre'], [35,'Track 10 · Warp'], [36,'Track 10 · Resonator'],
  ]);
  assert.deepEqual(focus.slice(3), rows.slice(3));
  set.groups[2].name = 'Drums';
  desk.page(desk.pages,2);
  const buses = layout();
  assert.equal(buses[0].controls[0].name, 'Drums · Filter');
  assert.equal(buses[3].controls[0].name, 'Group 1 · Volume');
  assert.equal(buses[4].controls[2].name, 'Drums · Mute');
});

test('song keys replace scene triggers and preserve transport, recording, panic and AZERTY mutes', () => {
  ['PageUp','PageDown','g','F','b'].forEach((key,i) => {
    assert.deepEqual(songShortcut({key}), ['scene',i]);
  });
  for (const key of ['o','d','t','r','Escape']) assert.equal(songShortcut({key}), undefined);
  for (const flag of ['ctrlKey','metaKey','altKey','shiftKey','isComposing','repeat']) {
    assert.equal(songShortcut({key:'f',[flag]:true}), undefined);
  }
  assert.deepEqual(songShortcut({key:' ', code:'Space'}), ['transport']);
  assert.deepEqual(songShortcut({key:'R', shiftKey:true}), ['take']);
  assert.deepEqual(songShortcut({key:'Escape', shiftKey:true}), ['panic']);
  assert.deepEqual(songShortcut({key:'é', code:'Digit2'}), ['mute',1]);
});

test('loops capture the current block and stop at the actual last beat', () => {
  const project = song();
  assert.deepEqual(loopAt(-1,4,project), {start:0,end:8});
  assert.deepEqual(loopAt(15.99,4,project), {start:8,end:16});
  assert.deepEqual(loopAt(16,4,project), {start:16,end:24});
  assert.deepEqual(loopAt(36.5,4,project), {start:32,end:36.5});
  assert.deepEqual(loopAt(50,4,project), {start:32,end:36.5});
  assert.deepEqual(loopAt(0,8,{...project,bars:1.75}), {start:0,end:3.5});
});

test('loop capture changes block on the beat, not one sample before or after', () => {
  const project = {...song(), bpm:130};
  const bar = 240 / project.bpm;
  const edge = 12 * bar;
  assert.equal(loopAt(edge - 1/48000,4,project).start, 8 * bar);
  assert.equal(loopAt(edge,4,project).start, edge);
  assert.equal(loopAt(edge + 1/48000,4,project).start, edge);
});

test('an empty score or a missing active sound fails before opening a surface', () => {
  const project = song(2);
  project.tracks[0].starts = [];
  const open = () => createSong(null,project,new Map(),null,{});
  assert.throws(open, /Track 2/);
  project.tracks[1].starts = [];
  assert.throws(open, /timeline/);
});

// Keep the real song, surface and MIDI decoder. Only the DOM is inert.
function rehearsal(t, count = 10) {
  function element() {
    const nodes = new Map();
    const find = key => {
      if (!nodes.has(key)) nodes.set(key, element());
      return nodes.get(key);
    };
    return {
      querySelector:find, getElementById:find, querySelectorAll:() => [],
      classList:{add(){}, toggle(){}, contains:() => false}, dataset:{}, style:{setProperty(){}},
      firstChild:{}, firstElementChild:{}, previousElementSibling:{}, children:[{}, {}, {}, {}],
      append(...nodes){ this.children.push(...nodes); }, prepend(){}, before(){}, remove(){}, replaceChildren(){}, setAttribute(){},
      showModal() { this.open = true; }, close() { this.open = false; },
    };
  }
  for (const [key,value] of Object.entries({document:{createElement:element}, Option:class {}})) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  const project = song(count);
  const buffer = {sampleRate:100, length:100, numberOfChannels:1, getChannelData:() => new Float32Array(100)};
  const buffers = new Map(project.tracks.map(track => [track.id,buffer]));
  const root = element();
  const game = createSong(root,project,buffers,{},{
    action:(...args) => game.action(...args), rearm:(...args) => midi.rearm(...args), show(){},
  });
  t.after(game.save);
  const midi = new LaunchControl({
    ...game.midi,
    action:(kind,i,field,value) => game.action(kind,i,field,value,true),
    status:({pickup}) => game.midi.pickup(pickup),
  }, {navigator:null,fetch:null});
  const send = (cc,...values) => values.forEach(value => midi.feed([0xbf,cc,value]));
  return {game,root,send,press:cc => send(cc,127,0)};
}

test('a stopped song clears the channel meters in the final paint', t => {
  const {game,root} = rehearsal(t);
  const meter = root.getElementById('bank').children.at(-1).querySelector('.meter i');
  const mixer = game.mixer;
  mixer.session = {offset:0,when:0};
  mixer.peak = () => mixer.session ? 1 : 0;
  game.paint();
  assert.equal(meter.style.transform,'scaleY(1)');
  mixer.session = null;
  game.paint();
  assert.equal(meter.style.transform,'scaleY(0)');
});

test('switching pages and Focus re-arms pickup before writing to another channel', t => {
  const {game,send,press} = rehearsal(t);
  const {tracks,groups} = game.mixer.set;
  const ninth = tracks[8], tenth = tracks[9];
  send(5,102,64);
  assert.equal(tracks[0].params.level, 50);
  press(107); // Next bank
  send(5,65);
  assert.equal(ninth.params.level, 80);
  send(5,110);
  assert.equal(ninth.params.level, 87);
  assert.equal(tracks[0].params.level, 50);
  press(102); // Track 10
  press(65); // Focus
  send(36,0,127); // Last encoder, even though only two faders are in use
  assert.equal(tenth.params.resonator, 100);
  send(5,110,60);
  assert.equal(ninth.params.level, 47);
  assert.equal(tenth.params.level, 80);
  press(103);
  send(36,110);
  assert.equal(ninth.params.resonator, 0);
  send(36,0,40);
  assert.equal(ninth.params.resonator, 31);
  assert.equal(tenth.params.resonator, 100);
  ninth.group = 0;
  press(47); // Groups
  press(37);
  assert.equal(groups[0].mute, true);
  assert.equal(ninth.mute, false);
  press(47);
  assert.equal(game.midi.read(0,'level'), 47);
});

test('changing a knob assignment or editing by mouse requires fresh pickup', t => {
  const {game,send} = rehearsal(t);
  const track = game.mixer.set.tracks[0];
  send(13,127,64);
  assert.equal(track.params.filter, 50);
  game.action('bind',0,'filter','pan');
  assert.equal(game.midi.describe(0,0).name, 'Track 1 · Pan');
  send(13,110);
  assert.equal(track.params.pan, 50);
  send(13,64,127);
  assert.equal(track.params.pan, 100);
  assert.equal(track.params.filter, 50);
  game.action('input',0,'filter',20);
  send(13,115);
  assert.equal(track.params.pan, 20);
  send(13,0);
  assert.equal(track.params.pan, 0);
  game.action('restore',track);
  assert.equal(game.midi.read(0,'filter'), 50);
  assert.equal(track.params.filter, 100);
});

test('loop pad, length selector and seek use one grid and release on outside seek', t => {
  const {game,root,press} = rehearsal(t);
  game.action('seek', 20);
  press(49);
  assert.deepEqual(game.mixer.loop, {start:16,end:32});
  const grid = root.getElementById('grid');
  grid.value = '2';
  grid.onchange();
  assert.deepEqual(game.mixer.loop, {start:20,end:24});
  game.action('seek', 21);
  assert.deepEqual(game.mixer.loop, {start:20,end:24});
  game.action('seek', 24);
  assert.equal(game.mixer.loop, null);
  press(49);
  assert.deepEqual(game.mixer.loop, {start:24,end:28});
  press(49);
  assert.equal(game.mixer.loop, null);
});

test('Focus preserves captured faders, bank pads stop at the edge and hidden solos can be cleared', t => {
  const {game,send,press} = rehearsal(t);
  const {tracks} = game.mixer.set;
  game.action('solo',0);
  assert.equal(tracks[0].solo,true);
  press(46);
  press(46);
  send(5,102,64);
  assert.equal(tracks[8].params.level,50);
  press(65);
  send(5,80);
  assert.equal(tracks[8].params.level,63);
  game.action('clearSolo');
  assert.equal(tracks[0].solo,false);
  assert.equal(tracks[8].params.level,63);
});

test('Cloud shows the real channel on sparse banks and refreshes solo and mute warnings', t => {
  const {game,root,press,send} = rehearsal(t);
  const target = root.getElementById('target');
  const note = root.getElementById('macro-note');
  press(107);
  game.action('select',1);
  assert.equal(target.textContent,'Focus 10 · Track 10');
  assert.equal(root.getElementById('parameter').textContent,'Cloud');
  game.action('select',4); // This bank has no fifth channel.
  assert.equal(game.midi.focused(),true);
  send(33,110);
  assert.match(target.textContent,/Lower ↓.*Focus 10/);
  send(33,0,64);
  assert.equal(game.mixer.set.tracks[9].params.cloud,50);
  assert.equal(root.getElementById('value').textContent,'50%');
  game.action('mute',1);
  assert.equal(note.textContent,'Muted');
  game.action('mute',1);
  assert.equal(note.hidden,true);
  game.action('solo',0);
  assert.equal(note.textContent,'Muted by solo');
  game.action('clearSolo');
  assert.equal(note.hidden,true);
  game.mixer.set.tracks[9].group = 0;
  press(47);
  assert.equal(target.textContent,'Focus G1 · Group 1');
  send(33,0,127);
  assert.equal(game.mixer.set.groups[0].params.cloud,100);
  assert.equal(game.mixer.set.tracks[9].params.cloud,50);
});

test('Song keeps Cloud trims assignable outside Focus and routes Spectre and Warp to groups', t => {
  const {game,root,press,send} = rehearsal(t);
  const {tracks,groups} = game.mixer.set;
  game.action('bind',0,'filter','cloudSize');
  game.action('bind',0,'space','cloudDensity');
  send(13,33,127);
  send(21,50,0);
  assert.equal(tracks[0].params.cloudSize,100);
  assert.equal(tracks[0].params.cloudDensity,0);
  tracks[0].group = 0;
  press(47);
  game.action('select',0);
  send(34,0,127);
  assert.equal(root.getElementById('target').textContent,'Focus G1 · Group 1');
  assert.equal(root.getElementById('parameter').textContent,'Spectre');
  assert.equal(groups[0].params.spectre,100);
  send(35,0,64);
  assert.equal(root.getElementById('parameter').textContent,'Warp');
  assert.equal(groups[0].params.warp,50);
  game.action('mute',0);
  assert.equal(root.getElementById('macro-note').textContent,'Muted');
  assert.equal(tracks[0].params.spectre,0);
  assert.equal(tracks[0].params.warp,0);
});

test('Morph always points to absolute track 8 or group 8, including on a sparse bank', t => {
  const {game,root,press,send} = rehearsal(t);
  const {tracks,groups} = game.mixer.set;
  const hint = root.getElementById('macro-note');
  game.action('select',7);
  send(30,0,64);
  assert.equal(hint.textContent,'Bypass · Source 08');
  assert.equal(root.getElementById('bank').children.at(-1).querySelector('.morph-mark').hidden,true);
  press(46);
  send(30,0,64);
  assert.equal(hint.textContent,'From 08 · Track 8');
  assert.equal(tracks[8].params.morph,50);
  tracks[0].group = 0;
  press(47);
  send(30,0,127);
  assert.equal(hint.textContent,'Bypass · G8 empty');
  assert.equal(groups[0].params.morph,100);
  press(47);
  tracks[9].group = 7;
  press(47);
  send(30,127,64);
  assert.equal(hint.textContent,'From G8 · Group 8');
  assert.equal(groups[0].params.morph,50);
});

test('Morph on short songs stays bypassed and gives a reason', t => {
  const {game,root,send} = rehearsal(t,3);
  game.action('select',1);
  send(30,0,64);
  assert.equal(root.getElementById('macro-note').textContent,'Bypass · 08 empty');
  assert.equal(root.getElementById('bank').children.slice(-8)[1].querySelector('.morph-mark').hidden,true);
});

test('the Cloud caption edits the focused track on a sparse bank and closes on selection', t => {
  const {game,root,press,send} = rehearsal(t);
  const {tracks} = game.mixer.set;
  press(46);
  game.action('select',1);
  const column = root.getElementById('bank').children.slice(-8)[4];
  const caption = column.querySelector('.dials').children.at(-1).children.at(-1);
  caption.onclick();
  const panel = root.getElementById('effect-trims');
  assert.equal(panel.open,true);
  assert.equal(root.getElementById('trim-title').textContent,'Cloud 10');
  send(35,0,127);
  const density = root.getElementById('cloudDensity');
  density.valueAsNumber = 100;
  density.oninput();
  assert.equal(root.getElementById('cloudDensity-value').textContent,'48 grains/s');
  assert.equal(tracks[9].params.cloudDensity,100);
  assert.equal(tracks[9].params.warp,100);
  density.ondblclick();
  assert.equal(tracks[9].params.cloudDensity,39);
  const spread = root.getElementById('cloudSpray');
  spread.valueAsNumber = 80;
  spread.oninput();
  assert.equal(tracks[9].params.cloudSpray,80);
  assert.equal(root.getElementById('cloudSpray-value').textContent,'80%');
  game.action('select',0);
  assert.equal(panel.open,false);
  density.valueAsNumber = 0;
  density.oninput();
  assert.equal(tracks[8].params.cloudDensity,39);
  assert.equal(tracks[9].params.cloudDensity,39);
});

test('Resonator keeps its independent Root and Chord controls on the focused track', t => {
  const {game,root,send} = rehearsal(t);
  const {tracks} = game.mixer.set;
  game.action('select',3);
  const caption = root.getElementById('bank').children.at(-1).querySelector('.dials').children.at(-1).children.at(-1);
  caption.onclick();
  assert.equal(root.getElementById('trim-title').textContent,'Resonator 04');
  for (const [key,label] of [['resonatorRoot','B'], ['resonatorChord','Diminished']]) {
    const slider = root.getElementById(key);
    slider.valueAsNumber = 100;
    slider.oninput();
    assert.equal(tracks[3].params[key],100);
    assert.equal(root.getElementById(key+'-value').textContent,label);
  }
  send(36,0,64);
  assert.equal(tracks[3].params.resonator,50);
  assert.equal(tracks[7].params.resonator,0);
  for (const [i,key,value] of [[3,'resonatorRoot',101],[3,'morph',12],[2,'cloudSize',18]]) {
    const before = tracks[i].params[key];
    game.action('trim',i,key,value);
    assert.equal(tracks[i].params[key],before);
  }
});
