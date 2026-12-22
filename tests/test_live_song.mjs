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
  assert.equal(focus[2].controls[7].name, 'Track 10 · Spread');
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
function rehearsal(t) {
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
    };
  }
  for (const [key,value] of Object.entries({document:{createElement:element}, Option:class {}})) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  const project = song();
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
  send(36,44,127); // Last encoder, even though only two faders are in use
  assert.equal(tenth.params.cloudSpray, 100);
  send(5,110,60);
  assert.equal(ninth.params.level, 47);
  assert.equal(tenth.params.level, 80);
  press(103);
  send(36,110);
  assert.equal(ninth.params.cloudSpray, 35);
  send(36,40);
  assert.equal(ninth.params.cloudSpray, 31);
  assert.equal(tenth.params.cloudSpray, 100);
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
