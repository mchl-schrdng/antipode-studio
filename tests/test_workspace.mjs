import assert from 'node:assert/strict';
import test from 'node:test';

async function workspace(t, reduced = false) {
  function element() {
    const attrs = new Map();
    return {
      style:{}, animate:t.mock.fn(),
      setAttribute:(key,value) => attrs.set(key,String(value)),
      getAttribute:key => attrs.get(key),
    };
  }
  const paths = [];
  const studio = element(), live = element(), logo = element(), trail = element();
  const parts = {
    '#mode-studio':studio, '#open-live':live, '.brand':logo, '.pulse-trail':trail,
    '.signal':{append:path => paths.push(path)},
  };
  const node = {querySelector:selector => parts[selector]};
  globalThis.document = {
    querySelectorAll:() => [], // No inspector tabs in this fixture.
    createElementNS(namespace, tag) {
      assert.equal(namespace, 'http://www.w3.org/2000/svg');
      assert.equal(tag, 'path');
      return element();
    },
  };
  globalThis.matchMedia = query => {
    assert.equal(query, '(prefers-reduced-motion: reduce)');
    return {matches:reduced};
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.matchMedia;
  });
  const {createModeSwitch} = await import('../web/shell.js');
  const navigation = createModeSwitch(node);
  assert.equal(navigation.node, node);
  assert.equal(navigation.back, studio);
  assert.equal(paths.length, 15);
  const heights = () => paths.map(path => path.style.transform);
  function check(inLive, transitions) {
    assert.equal(studio.disabled, !inLive);
    assert.equal(studio.getAttribute('aria-pressed'), String(!inLive));
    assert.equal(live.disabled, inLive);
    assert.equal(live.getAttribute('aria-pressed'), String(inLive));
    for (const part of [logo,trail,...paths]) assert.equal(part.animate.mock.callCount(), transitions);
  }
  return {show:navigation.show, heights, check};
}

test('Impulse mirrors its signal exactly once per Studio/Live change', async t => {
  const {show,heights,check} = await workspace(t);
  const studio = heights();
  check(false,0);
  show(true);
  check(true,1);
  assert.notDeepEqual(heights(), studio);
  assert.deepEqual(heights(), studio.toReversed());
  show(true); // Switching between the two Live views keeps the same header.
  check(true,1);
  show(false);
  check(false,2);
  assert.deepEqual(heights(), studio);
});

test('reduced motion updates the signal and both buttons without animation', async t => {
  const {show,heights,check} = await workspace(t,true);
  const studio = heights();
  show(true);
  check(true,0);
  assert.deepEqual(heights(), studio.toReversed());
  show(false);
  check(false,0);
  assert.deepEqual(heights(), studio);
});
