import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// The focus glow must surround its target by the same distance on every side,
// wherever the page puts the glow's containing block, and follow the target
// while it is shown.

const read = (name) => readFileSync(new URL(`../extension/${name}`, import.meta.url), 'utf8');

const rectOf = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

function createHarness({ hostOrigin = [0, 0], scrollWidth = 1000, rootZoom = 1 } = {}) {
  const frames = [];
  const created = [];
  const createElement = () => {
    const element = {
      style: { setProperty(name, value) { this[name] = value; } },
      classList: { add() {}, remove() {} },
      appendChild() {},
      attachShadow: () => ({ appendChild() {} }),
      getBoundingClientRect: () => rectOf(...hostOrigin, 0, 0),
    };
    created.push(element);
    return element;
  };
  const window = { scrollX: 0, scrollY: 0, getComputedStyle: () => new Proxy({}, { get: () => '0px' }) };
  const context = vm.createContext({
    window,
    document: { createElement, documentElement: { appendChild() {}, scrollWidth, scrollHeight: 2000, currentCSSZoom: rootZoom } },
    browser: { runtime: { onMessage: { addListener() {} } } },
    console,
    performance: { now: () => 0 },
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
    nextFrame: () => frames.pop()(),
    // Drawn box in viewport coordinates
    box: () => {
      const [left, top, width, height] = ['left', 'top', 'width', 'height'].map((key) => parseFloat(frame.style[key]));
      return rectOf(left + hostOrigin[0], top + hostOrigin[1], width, height);
    },
  };
}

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
