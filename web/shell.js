const tabs = [...document.querySelectorAll('.inspector-tabs [role="tab"]')];

function selectTab(next) {
  for (const tab of tabs) {
    const selected = tab === next;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
  }
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', event => {
    const target = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    selectTab(tabs[target]);
    tabs[target].focus();
  });
}

// The same navigation travels between the two headers, including its current
// state. Only Studio ↔ Live moves the signal, never Song ↔ Scenes.
export function createModeSwitch(node) {
  const back = node.querySelector('#mode-studio');
  const play = node.querySelector('#open-live');
  const signal = node.querySelector('.signal');
  const logo = node.querySelector('.brand');
  const trail = node.querySelector('.pulse-trail');
  const heights = [.08,.18,.36,.83,.4,.27,.15,.07,.07,.07,.07,.07,.07,.07,.07];
  const bars = heights.map((_,i) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d','M'+(3+i*4)+' 3v26');
    signal.append(path);
    return path;
  });
  const height = (i,live) => heights[live ? heights.length-1-i : i];
  const scale = (i,live) => 'scaleY('+height(i,live)+')';
  let current;
  function show(live) {
    if (current === live) return;
    const animate = current !== undefined && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    current = live;
    back.disabled = !live;
    play.disabled = live;
    back.setAttribute('aria-pressed',String(!live));
    play.setAttribute('aria-pressed',String(live));
    bars.forEach((bar,i) => {
      bar.style.transform = scale(i,live);
      bar.style.color = height(i,live) > .08 ? '#ff7456' : '#757a71';
      if (!animate) return;
      const order = live ? i : bars.length-1-i;
      bar.animate([
        {transform:scale(i,!live),color:'#928d83'},
        {transform:'scaleY('+(1-.32*Math.sin(i*1.6)**2)+')',color:'#ffd1b6',offset:.27},
        {transform:scale(i,live),color:bar.style.color},
      ],{duration:290,delay:order*16,fill:'backwards',easing:'cubic-bezier(.3,.15,.4,.94)'});
    });
    if (!animate) return;
    const direction = live ? 1 : -1;
    trail.animate([
      {transform:'translateX('+(-direction*95)+'%)',opacity:0},
      {opacity:.9,offset:.46},
      {transform:'translateX('+(direction*100)+'%)',opacity:0},
    ],{duration:610,easing:'ease-in-out'});
    logo.animate([
      {transform:'scale(1)'},
      {transform:'scale(1.17)',filter:'drop-shadow(0 0 10px #ff563b)',offset:.32},
      {transform:'scale(1)'},
    ],{duration:480,easing:'cubic-bezier(.2,.8,.24,1)'});
  }
  show(false);
  return {node,show,back};
}
