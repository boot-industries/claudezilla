import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// The focus glow must surround its target by the same distance on every side,
// wherever the page puts the glow's containing block, and follow the target
// while it is shown. It must not show through a fixed or sticky layer.

const read = (name) => readFileSync(new URL(`../extension/${name}`, import.meta.url), 'utf8');

const rectOf = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

function createHarness({ hostOrigin = [0, 0], scrollWidth = 1000, rootZoom = 1, hitTest = () => null } = {}) {
  const frames = [];
  let now = 0;
  const created = [];
  const topLayer = [];
  const createElement = () => {
    const element = {
      style: { setProperty(name, value) { this[name] = value; } },
      classList: { add() {}, remove() {} },
      appendChild() {},
      attachShadow: () => ({ appendChild() {} }),
      setAttribute() {},
      removeAttribute(name) { if (name === 'popover') topLayer.length = 0; },
      showPopover() { topLayer.push(this); },
      getBoundingClientRect: () => rectOf(...hostOrigin, 0, 0),
    };
    created.push(element);
    return element;
  };
  const window = {
    scrollX: 0,
    scrollY: 0,
    innerWidth: 1000,
    innerHeight: 800,
    getComputedStyle: (element) => new Proxy({}, { get: (_, name) => (name === 'position' ? element.position ?? 'static' : '0px') }),
  };
  const context = vm.createContext({
    window,
    document: {
      createElement,
      elementFromPoint: hitTest,
      documentElement: { appendChild() {}, scrollWidth, scrollHeight: 2000, currentCSSZoom: rootZoom },
    },
    browser: { runtime: { onMessage: { addListener() {} } } },
    console,
    performance: { now: () => now },
    requestAnimationFrame: (callback) => frames.push(callback),
    cancelAnimationFrame() {},
    setTimeout: () => 0,
    clearTimeout() {},
  });
  vm.runInContext(read('pointer-click.js'), context);
  vm.runInContext(read('content.js'), context);
  context.initFocusglow();
  const frame = created.find((element) => element.className === 'frame');
  return {
    // Scale the page applies to the pixel values the glow sets
    drawScale: () => rootZoom * Number(created[0].style.zoom),
    show: (rect) => context.moveFocusTo({ getBoundingClientRect: () => rect() }),
    showOn: (element) => context.moveFocusTo(element),
    visible: () => frame.style.visibility === 'visible',
    inTopLayer: () => topLayer.length === 1,
    nextFrame: (elapsed = 0) => {
      now += elapsed;
      frames.pop()();
    },
    // Drawn box in viewport coordinates
    box: () => {
      const [left, top, width, height] = ['left', 'top', 'width', 'height'].map((key) => parseFloat(frame.style[key]));
      return rectOf(left + hostOrigin[0], top + hostOrigin[1], width, height);
    },
  };
}

describe('focus glow and the top layer', () => {
  it('joins a modal dialog that holds the target, and leaves it for the next target', () => {
    const rect = () => rectOf(100, 100, 80, 30);
    const dialog = { matches: (selector) => selector.includes(':modal') };
    const inDialog = { getBoundingClientRect: rect, matches: () => false, parentNode: dialog };
    const onPage = { getBoundingClientRect: rect, matches: () => false, parentNode: null };
    const glow = createHarness();
    glow.showOn(onPage);
    assert.equal(glow.inTopLayer(), false);
    glow.showOn(inDialog);
    assert.equal(glow.inTopLayer(), true);
    glow.showOn(onPage);
    assert.equal(glow.inTopLayer(), false);
  });
});

describe('focus glow geometry', () => {
  it('leaves the same gap on every side, wherever its containing block is', () => {
    for (const hostOrigin of [[0, 0], [40, -25]]) {
      const h = createHarness({ hostOrigin });
      h.show(() => rectOf(100, 50, 160, 40));
      assert.deepEqual(h.box(), rectOf(96, 46, 168, 48));
    }
  });

  it('follows a target that moves while the glow is shown', () => {
    const h = createHarness();
    let top = 50;
    h.show(() => rectOf(100, top, 160, 40));
    top = 290;
    h.nextFrame();
    assert.deepEqual(h.box(), rectOf(96, 286, 168, 48));
  });

  it('draws in viewport pixels on a page with CSS zoom on <html>', () => {
    const h = createHarness({ rootZoom: 1.5 });
    h.show(() => rectOf(100, 50, 160, 40));
    assert.equal(h.drawScale(), 1);
    assert.deepEqual(h.box(), rectOf(96, 46, 168, 48));
  });

  it('stays inside the page around a full-width target', () => {
    const h = createHarness({ scrollWidth: 1000 });
    h.show(() => rectOf(0, 50, 1000, 40));
    assert.deepEqual(h.box(), rectOf(0, 46, 1000, 48));
  });
});

describe('focus glow under fixed and sticky layers', () => {
  const node = (parentNode, position) => ({
    nodeType: 1,
    parentNode,
    position,
    getBoundingClientRect: () => rectOf(100, 50, 160, 40),
  });
  const shadowOf = (host, hitTest) => {
    const root = { nodeType: 11, host, elementFromPoint: hitTest };
    host.openOrClosedShadowRoot = root;
    return root;
  };
  // Whether the glow shows on `target` when `hit` is the topmost element there
  const showsOn = (target, hit) => {
    const h = createHarness({ hitTest: () => hit });
    h.showOn(target);
    h.nextFrame();
    return h.visible();
  };
  const body = node(null);

  it('hides under a sticky header or a modal, also when a child of the layer is on top', () => {
    const target = node(node(body));
    assert.equal(showsOn(target, node(body, 'sticky')), false);
    assert.equal(showsOn(target, node(node(node(body, 'fixed')))), false);
  });

  it('stays on a target that is itself on top, or whose child is', () => {
    const target = node(body);
    assert.equal(showsOn(target, target), true);
    assert.equal(showsOn(target, node(target)), true);
    assert.equal(showsOn(target, node(target, 'sticky')), true);
  });

  it('stays on a target inside a modal or a sticky header', () => {
    for (const position of ['fixed', 'sticky']) {
      const layer = node(body, position);
      const target = node(node(layer));
      assert.equal(showsOn(target, target), true);
      assert.equal(showsOn(target, node(layer)), true);
    }
  });

  it('hides under the sticky header of the modal that contains the target', () => {
    const modal = node(body, 'fixed');
    assert.equal(showsOn(node(modal), node(modal, 'sticky')), false);
  });

  it('stays on an input covered by its own label', () => {
    const field = node(body);
    assert.equal(showsOn(node(field), node(field, 'absolute')), true);
  });

  it('looks inside shadow roots', () => {
    const host = node(body);
    let inner;
    const root = shadowOf(host, () => inner);
    const target = node(root);
    inner = target;
    assert.equal(showsOn(target, host), true);
    inner = node(root, 'sticky');
    assert.equal(showsOn(target, host), false);
  });

  it('treats slotted content as part of the layer that draws it', () => {
    const host = node(body);
    const header = node(shadowOf(host, () => null), 'sticky');
    const slotted = Object.assign(node(host), { assignedSlot: node(header) });
    assert.equal(showsOn(node(body), slotted), false);
  });

  it('follows a layer that appears and goes away', () => {
    const target = node(body);
    let hit = target;
    const h = createHarness({ hitTest: () => hit });
    h.showOn(target);
    assert.equal(h.visible(), true);
    hit = node(body, 'fixed');
    h.nextFrame(100);
    assert.equal(h.visible(), false);
    hit = target;
    h.nextFrame(100);
    assert.equal(h.visible(), true);
  });

  it('does not hit test on every frame', () => {
    const target = node(body);
    let hitTests = 0;
    const h = createHarness({ hitTest: () => { hitTests += 1; return target; } });
    h.showOn(target);
    for (let i = 0; i < 60; i++) h.nextFrame(16);
    assert.ok(hitTests <= 20, `${hitTests} hit tests in 60 frames`);
  });
});
