import {effects, knobRows, morphSourceIndex, trimsByEffect} from './session.mjs';

// The same physical control in both modes, even on a partially filled bank.
const slot = effects.findIndex(effect => effect.key === 'cloud');
export const cloudDial = [slot % 8, knobRows[Math.floor(slot / 8)]];

const macros = {
  morph: {
    hint:'Borrow the texture of channel 08 before its fader.',
    glyph:'<circle cx="5" cy="7" r="4"/><circle cx="9" cy="7" r="4"/>',
    colour:'#66de98',
  },
  rift: {
    hint:'Drive the harmonics into distortion.',
    glyph:'<path d="M1 8h2l2-6 2 10 2-8 2 4h2" stroke-linejoin="round"/>',
    colour:'#ff6868',
  },
  gong: {
    hint:'Send each attack through a ringing metal plate.',
    glyph:'<circle cx="7" cy="7" r="5.5"/><circle cx="7" cy="7" r="2"/>',
    colour:'#f9d74e',
  },
  cloud: {
    hint:'Chop, stretch, reverse and hold recent sound.',
    glyph:'<path d="M2 7h.1M6.5 4.5h.1M6.5 9.5h.1M11 2.5h.1M11 7h.1M11 11.5h.1" stroke-width="2.6"/>',
    colour:'#be9afb',
  },
  spectre: {
    hint:'Turn resonances into a metallic texture.',
    glyph:'<path d="M1 6v2M4 3v8M7 1v12M10 5v4M13 4v6"/>',
    colour:'#ff9d55',
  },
  warp: {
    hint:'Bend time and reverse fragments in tempo.',
    glyph:'<path d="M1 8Q3 -3 7 7T13 6M1 11Q4 5 7 9T13 9"/>',
    colour:'#75bbff',
  },
};
const keys = Object.keys(macros);
export const isMacro = key => Object.hasOwn(macros,key);
const macroEffects = effects.filter(({key}) => isMacro(key));

export function morphReference(index, name, peaks, groups = false) {
  const source = groups ? 'G8' : '08';
  if (index === morphSourceIndex) return {bypass:true, hint:'Bypass · Source ' + source};
  if (!name) return {bypass:true, hint:'Bypass · ' + source + ' empty'};
  return {bypass:false, hint:'From ' + source + ' · ' + name, peaks};
}

// Both the MIDI map and readout can change destinations without being rebuilt.
export function colourMacro(node, key) {
  for (const name of keys) node.classList.toggle(name,name === key);
}

export const macroMarks = '<span class="macro-marks">' + keys.map(key =>
  '<i class="' + key + ' ' + key + '-mark" hidden></i>').join('') + '</span>';

export function markMacros(strip, params) {
  strip.marks ??= macroEffects.map(({key,label}) => ({key,label,node:strip.node.querySelector('.' + key + '-mark')}));
  for (const {key,label,node} of strip.marks) {
    const hidden = !params[key] || (key === 'morph' && !!strip.morph?.bypass);
    if (node.hidden !== hidden) node.hidden = hidden;
    if (!hidden) node.title = label + ' · ' + params[key] + '%';
  }
  strip.node.style.setProperty('--cloud-amount',params.cloud + '%');
}

export function labelMacro(knob, {key,label}) {
  if (!isMacro(key)) return;
  knob.classList.toggle('macro-knob',true);
  knob.classList.toggle(key,true);
  knob.setAttribute('aria-description',macros[key].hint + ' Double-click to bypass ' + label + '.');
}

export function focusCaption({key,label}, number, openTrims) {
  const fields = trimsByEffect[key];
  const caption = document.createElement(fields ? 'button' : 'span');
  if (isMacro(key)) {
    caption.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">'
      + macros[key].glyph + '</svg>';
    caption.append(label + ' ' + number);
  } else caption.textContent = label;
  if (fields) {
    const names = new Intl.ListFormat('en').format(fields.map(field => field.label));
    caption.title = label + ' ' + number + ' · Adjust ' + names;
    caption.setAttribute('aria-label',caption.title);
    caption.setAttribute('aria-haspopup','dialog');
    caption.onclick = openTrims;
  }
  return caption;
}

// Illustrate each gesture on the channel overview without tapping the audio graph.
const particles = Array.from({length:960},(_,i) => {
  const ratio = k => ((i+1)*k)%1;
  return [ratio(.6180339),ratio(.46557123)*2-1,ratio(.1377599),ratio(.7866743)*2*Math.PI];
});

export function macroDisplay(root) {
  const canvas = root.getElementById('macro-wave');
  const motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const camera = root.getElementById('viewfinder');
  let ink, peaks, reference, amount, key, last = -Infinity;

  function draw(time) {
    if (!ink || !peaks?.length) return;
    const {width:w, height:h} = canvas;
    ink.clearRect(0,0,w,h);
    ink.fillStyle = macros[key].colour;
    ink.globalAlpha = key === 'cloud' ? .78 - .6*amount : .8;
    for (let n=0; n<peaks.length; n++) {
      const u = (n+.5)/peaks.length;
      const bend = key === 'warp' ? amount*Math.sin(10*u-time*2)*u*(1-u)*.7 : 0;
      let level = peaks[n], split = 0;
      if (key === 'morph' && reference?.length) {
        const other = reference[Math.floor(u*reference.length)];
        level += (other - level)*amount*(.75 + .25*Math.sin(12*u+time*2));
      }
      if (key === 'rift') level = Math.min(1,level*(1+5*amount));
      if (key === 'gong') split = amount*Math.sin(32*Math.abs(u-.5)-time*4);
      if (key === 'spectre') split = amount*Math.sin(29*u+time*2)*Math.cos(104*u);
      const height = Math.max(2,level*h*.7);
      const gap = Math.abs(split)*h*.14;
      const x = (u+bend)*w, width = w/peaks.length*.62;
      ink.fillRect(x,(h-height)/2-gap,width,height/2);
      ink.fillRect(x,h/2+gap,width,height/2);
    }
    if (key !== 'cloud') return;
    const count = amount ? Math.round(120 + (particles.length-120)*amount) : 0;
    const space = .23 + .77*amount;
    for (let j=0; j<count; j++) {
      const [u,v,z,phase] = particles[j];
      const amp = peaks[Math.floor(u*peaks.length)];
      const pulse = .5+.5*Math.sin(phase+time*1.5);
      const x = w*(u+Math.sin(phase+time*.8)*.065*amount);
      const y = h*(.5+v*(.34*amp+space*.22*z)+.085*amount*Math.sin(phase+u*5+time*1.5));
      ink.fillStyle = z>.65 ? '#ecdfff' : '#b989ff';
      ink.globalAlpha = (.4+.55*pulse)*Math.min(1,amount*5)*Math.min(1,amp*2.7+.12);
      ink.fillRect(x,y,1.6+z*1.8,1.6+z*1.8);
    }
  }

  return {
    show(source, value, effect, sidechain) {
      if (effect === key && source === peaks && amount === value / 100 && reference === sidechain) return;
      key = effect;
      peaks = source;
      reference = sidechain;
      amount = value / 100;
      if (!source) return;
      ink ??= canvas.getContext?.('2d');
      if (!peaks.length) ink?.clearRect(0,0,canvas.width,canvas.height);
      else draw(motion?.matches ? 0 : performance.now()/1000);
    },
    paint() {
      if (!amount || !camera.hidden || motion?.matches) return;
      const now = performance.now();
      if (now-last < 33) return;
      last = now;
      draw(now/1000);
    },
  };
}
