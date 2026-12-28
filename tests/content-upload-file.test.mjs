import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// firefox_upload_file in the page. Firefox hides objects of the content
// script's own global from the page: the page may read a File only after
// cloneInto, and sees dropped files only in a DataTransfer of its own.

const contentSource = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');

function createHarness({ acceptsDrop = true, pageInputs = [] } = {}) {
  let runtimeListener;
  const dataTransfer = (realm) => class {
    constructor() { this.realm = realm; this.files = []; this.items = { add: (f) => this.files.push(f) }; }
  };
  class DragEvent {
    constructor(type, init) { Object.assign(this, init, { type }); }
  }
  // Enough of an element for the add-on's own watermark and focus glow
  const visual = () => ({
    style: { setProperty() {} }, dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, removeAttribute() {}, appendChild() {}, addEventListener() {},
    querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    attachShadow: visual,
  });
  const windowObj = {
    location: { href: 'https://example.com' },
    addEventListener() {}, removeEventListener() {},
    getComputedStyle: () => new Proxy({}, { get: () => '0px' }),
    wrappedJSObject: { DataTransfer: dataTransfer('page'), DragEvent, Object },
  };
  windowObj.top = windowObj;

  const element = (props) => {
    const el = {
      isConnected: true,
      events: [],
      scrollIntoView() {},
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 50 }),
      dispatchEvent(event) {
        el.events.push(event);
        return !(acceptsDrop && event.type === 'dragover');
      },
      ...props,
    };
    return el;
  };
  const elements = {
    '#single': element({ tagName: 'INPUT', type: 'file', multiple: false, accept: '.pdf' }),
    '#multi': element({ tagName: 'INPUT', type: 'file', multiple: true, accept: '' }),
    '#disabled': element({ tagName: 'INPUT', type: 'file', disabled: true }),
    '#zone': element({ tagName: 'DIV' }),
  };
  elements['#label'] = element({ tagName: 'LABEL', control: elements['#single'] });

  const context = vm.createContext({
    browser: {
      runtime: { onMessage: { addListener(listener) { runtimeListener = listener; } } },
      storage: {
        local: { async get() { return { claudezilla: { showWatermark: false, showFocusglow: false } }; } },
        onChanged: { addListener() {} },
      },
    },
    window: windowObj,
    document: {
      title: 'Test',
      createElement: visual,
      importNode: (node) => node,
      body: visual(),
      head: visual(),
      documentElement: visual(),
      querySelector: (selector) => elements[selector] ?? null,
      querySelectorAll: (selector) => (selector === 'input[type="file"]' ? pageInputs.map((s) => elements[s]) : []),
    },
    console: { log() {}, warn() {}, error() {} },
    cloneInto(value, target) {
      assert.equal(target, windowObj);
      const pageFile = { ...value, realm: 'page' };
      return { ...pageFile, wrappedJSObject: pageFile };
    },
    DataTransfer: dataTransfer('content script'),
    Event: class { constructor(type, init) { Object.assign(this, init, { type }); } },
    DOMParser: class { parseFromString() { return { documentElement: visual() }; } },
    setTimeout, clearTimeout, setInterval, clearInterval, performance,
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
  });
  vm.runInContext(contentSource, context);

  const file = (name) => ({ name, size: 3, type: 'text/plain' });
  return {
    elements,
    upload: (selector, ...names) => new Promise((resolve) => {
      runtimeListener({ action: 'uploadFile', params: { selector, files: names.map(file), waitTimeout: 0 } }, {}, resolve);
    }),
  };
}

const names = (files) => [...files].map((f) => `${f.realm}:${f.name}`);
const types = (el) => el.events.map((e) => e.type);

describe('firefox_upload_file on a file input', () => {
  it('selects files the page can read, then fires input and change', async () => {
    const h = createHarness();
    const { success, result, error } = await h.upload('#multi', 'a.txt', 'b.txt');
    assert.equal(success, true, error);
    assert.deepEqual(names(h.elements['#multi'].files), ['page:a.txt', 'page:b.txt']);
    assert.deepEqual(types(h.elements['#multi']), ['input', 'change']);
    assert.ok(h.elements['#multi'].events.every((e) => e.bubbles));
    assert.equal(result.method, 'input');
    assert.equal(result.note, undefined);
  });

  it('takes a label for its input and reports what the input accepts', async () => {
    const h = createHarness();
    const { result } = await h.upload('#label', 'a.txt');
    assert.deepEqual(names(h.elements['#single'].files), ['page:a.txt']);
    assert.equal(result.accept, '.pdf');
  });

  it('refuses several files for a single input, and a disabled input', async () => {
    const h = createHarness();
    assert.match((await h.upload('#single', 'a.txt', 'b.txt')).error, /takes one file, got 2/);
    assert.match((await h.upload('#disabled', 'a.txt')).error, /disabled/);
    assert.deepEqual(types(h.elements['#single']), []);
  });
});

describe('firefox_upload_file on another element', () => {
  it('drops the files in a DataTransfer of the page', async () => {
    const h = createHarness();
    const { success, result, error } = await h.upload('#zone', 'a.txt');
    assert.equal(success, true, error);
    const { events } = h.elements['#zone'];
    assert.deepEqual(events.map((e) => e.type), ['dragenter', 'dragover', 'drop']);
    assert.equal(events[2].dataTransfer.realm, 'page');
    assert.deepEqual(names(events[2].dataTransfer.files), ['page:a.txt']);
    assert.deepEqual([events[2].clientX, events[2].clientY], [60, 45]);
    assert.equal(result.method, 'drop');
    assert.match(result.note, /check that this one shows the files/);
  });

  it('does not drop where the page does not accept it, and names the file inputs instead', async () => {
    const h = createHarness({ acceptsDrop: false, pageInputs: ['#multi'] });
    const { success, error } = await h.upload('#zone', 'a.txt');
    assert.equal(success, false);
    assert.match(error, /does not accept dropped files\. File inputs on this page: ref_\w{4}_1\./);
    assert.deepEqual(types(h.elements['#zone']), ['dragenter', 'dragover', 'dragleave']);
  });
});
