import {curveHeight, formatCurveValue, laneValueAt} from './timeline-curves.js';

function svgNode(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

const height = (lane, value) => 27 - 22 * curveHeight(lane, value);

export function curveGraph({lane, project, tip, seek}) {
  const beats = project.bars * 4;
  const graph = document.createElement('div');
  graph.className = 'lane-graph';
  const svg = svgNode('svg', {viewBox: '0 0 1000 32', preserveAspectRatio: 'none', 'aria-hidden': 'true'});
  const paths = [], dots = [];
  for (const segment of lane.segments) {
    const coordinates = segment.map(p => (p.beat * 1000 / beats).toFixed(3) + ',' + height(lane, p.value).toFixed(3));
    paths.push('M' + coordinates.join('L'));
    if (!lane.smooth) dots.push(...coordinates.map(xy => 'M' + xy + 'h0'));
  }
  svg.append(svgNode('path', {class: 'curve-line', d: paths.join('')}));
  if (dots.length) svg.append(svgNode('path', {class: 'curve-points', d: dots.join('')}));
  const marker = document.createElement('i');
  graph.append(svg, marker);

  function position(event) {
    const rect = graph.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    let beat = x / rect.width * beats;
    if (!lane.smooth) {
      let best = 7;
      for (const segment of lane.segments) {
        for (const point of segment) {
          const distance = Math.abs(x - point.beat / beats * rect.width);
          if (distance < best) { best = distance; beat = point.beat; }
        }
      }
    }
    return beat;
  }

  graph.onclick = event => seek(position(event) * 60 / project.bpm);
  graph.onpointerleave = () => { tip.hidden = true; };
  graph.onpointermove = event => {
    const beat = position(event);
    const value = laneValueAt(lane, beat);
    tip.hidden = value == null;
    if (tip.hidden) return;
    tip.textContent = lane.label + ' · Bar ' + (1 + Math.floor(beat / 4)) + ' · ' + formatCurveValue(lane, value);
    tip.style.left = Math.max(4, Math.min(innerWidth - tip.offsetWidth - 8, event.clientX + 10)) + 'px';
    tip.style.top = Math.max(4, event.clientY - 34) + 'px';
  };

  function paint(beat, value) {
    marker.hidden = value == null;
    if (marker.hidden) return;
    marker.style.left = beat / beats * 100 + '%';
    marker.style.top = height(lane, value) / 32 * 100 + '%';
  }
  return {graph, paint};
}
