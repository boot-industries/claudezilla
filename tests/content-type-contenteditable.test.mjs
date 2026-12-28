import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// firefox_type on a contenteditable (rich-text editors such as ProseMirror/Tiptap):
// the text must reach the editor through insertHTML at the selection, so line
// breaks become paragraphs and html keeps its formatting, instead of a
// textContent write that the editor flattens or reverts.

const contentSource = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');
const pointerClickSource = readFileSync(new URL('../extension/pointer-click.js', import.meta.url), 'utf8');

// Hand-built parse trees: node has no HTML parser, so each test states the tree
// its html parses to.
const text = (nodeValue) => ({ nodeType: 3, nodeName: '#text', nodeValue, childNodes: [] });
const el = (nodeName, attributes, ...childNodes) => ({
  nodeType: 1,
  nodeName,
  nodeValue: null,
  childNodes,
  getAttribute: (name) => attributes[name] ?? null,
});

function createHarness({ execCommandResult = true, contentEditable = true, htmlTrees = {} } = {}) {
  let runtimeListener = null;
  const calls = { execCommand: [], selection: [] };

  const editor = {
    tagName: 'DIV',
    isContentEditable: contentEditable,
    textContent: 'old text',
    dispatched: [],
    focus() {},
    getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0 }; },
    dispatchEvent(event) { editor.dispatched.push(event.type); return true; },
  };

  const selection = {
    selectAllChildren(el) { calls.selection.push(['selectAll', el === editor]); },
    removeAllRanges() { calls.selection.push(['removeAll']); },
    addRange(range) { calls.selection.push(['addRange', range.collapsedToEnd, range.node === editor]); },
  };

  const browser = {
    runtime: { onMessage: { addListener(listener) { runtimeListener = listener; } } },
    storage: {
      local: { async get() { return { claudezilla: { showWatermark: false, showFocusglow: false } }; } },
      onChanged: { addListener() {} },
    },
  };

  const stubElement = () => ({
    style: { setProperty() {} }, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; },
    appendChild() {}, removeChild() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, removeAttribute() {},
    getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
    attachShadow() { return { appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; } }; },
  });

  const document = {
    baseURI: 'https://example.com/',
    title: 'Test Page',
    readyState: 'complete',
    head: { appendChild() {}, querySelector() { return null; } },
    body: { appendChild() {}, removeChild() {} },
    documentElement: { appendChild() {} },
    importNode(node) { return node; },
    createElement: stubElement,
    querySelector(selector) { return selector === '.ProseMirror' ? editor : null; },
    createRange() {
      return {
        node: null,
        collapsedToEnd: false,
        selectNodeContents(node) { this.node = node; },
        collapse(toStart) { this.collapsedToEnd = toStart === false; },
      };
    },
    execCommand(command, showUi, value) {
      calls.execCommand.push({ command, value });
      return execCommandResult;
    },
  };

  const windowObj = {
    location: { href: 'https://example.com' },
    innerWidth: 1024, innerHeight: 768, scrollX: 0, scrollY: 0,
    addEventListener() {}, removeEventListener() {},
    getSelection() { return selection; },
    getComputedStyle() { return new Proxy({}, { get: () => '0px' }); },
  };
  windowObj.window = windowObj;
  windowObj.top = windowObj;

  const context = vm.createContext({
    browser,
    window: windowObj,
    document,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setInterval, clearInterval, setTimeout, clearTimeout,
    URL,
    performance,
    requestAnimationFrame() { return 0; },
    cancelAnimationFrame() {},
    Event: class { constructor(type) { this.type = type; } },
    InputEvent: class { constructor(type) { this.type = type; } },
    DOMParser: class {
      parseFromString(source, mimeType) {
        if (mimeType === 'text/html') return { body: { childNodes: htmlTrees[source] } };
        return { documentElement: { querySelector() { return null; }, querySelectorAll() { return []; } } };
      }
    },
  });

  vm.runInContext(pointerClickSource, context);
  vm.runInContext(contentSource, context);

  return {
    editor,
    calls,
    type(params) {
      return new Promise((resolve) => {
        runtimeListener({ action: 'type', params: { selector: '.ProseMirror', ...params } }, {}, resolve);
      });
    },
  };
}

describe('firefox_type on a contenteditable', () => {
  it('turns blank-line-separated text into paragraphs through insertHTML', async () => {
    const h = createHarness();
    const res = await h.type({ text: 'First <b>&\nsame paragraph\n\nSecond' });
    assert.equal(res.success, true, res.error);
    assert.deepEqual(h.calls.execCommand, [{
      command: 'insertHTML',
      value: '<p>First &lt;b&gt;&amp;<br>same paragraph</p><p>Second</p>',
    }]);
    assert.equal(h.editor.textContent, 'old text', 'textContent must not be written');
  });

  it('replaces the whole content by default (clear) and appends at the end with clear: false', async () => {
    const h = createHarness();
    await h.type({ text: 'a' });
    assert.deepEqual(h.calls.selection, [['selectAll', true]]);

    const h2 = createHarness();
    await h2.type({ text: 'a', clear: false });
    assert.deepEqual(h2.calls.selection, [['removeAll'], ['addRange', true, true]]);
  });

  it('keeps the allowed formatting of the html parameter', async () => {
    const html = '<p><strong>bold</strong> and a <a href="https://example.com/">link</a></p><ul><li><p>One</p></li></ul>';
    const h = createHarness({
      htmlTrees: {
        [html]: [
          el('P', {},
            el('STRONG', {}, text('bold')),
            text(' and a '),
            el('A', { href: 'https://example.com/' }, text('link'))),
          el('UL', {}, el('LI', {}, el('P', {}, text('One')))),
        ],
      },
    });
    const res = await h.type({ text: 'bold and a link', html });
    assert.equal(res.success, true, res.error);
    assert.deepEqual(h.calls.execCommand, [{ command: 'insertHTML', value: html }]);
  });

  it('strips everything that could run script from the html parameter', async () => {
    const h = createHarness({
      htmlTrees: {
        hostile: [
          el('P', {},
            text('ok'),
            el('IMG', { src: 'x', onerror: 'alert(1)' }),
            el('A', { href: 'javascript:alert(1)' }, text('l')),
            el('SCRIPT', {}, text('alert(1)')),
            el('SPAN', { onclick: 'alert(1)' }, text('s')),
            el('STRONG', { onclick: 'alert(1)' }, text('b & <c>'))),
        ],
      },
    });
    const res = await h.type({ text: 'x', html: 'hostile' });
    assert.equal(res.success, true, res.error);
    assert.deepEqual(h.calls.execCommand, [{
      command: 'insertHTML',
      value: '<p>ok<a>l</a>s<strong>b &amp; &lt;c&gt;</strong></p>',
    }]);
  });

  it('refuses html with nothing allowed in it before touching the editor', async () => {
    const h = createHarness({ htmlTrees: { hostile: [el('SCRIPT', {}, text('alert(1)'))] } });
    const res = await h.type({ text: 'x', html: 'hostile' });
    assert.equal(res.success, false);
    assert.match(res.error, /no allowed/);
    assert.deepEqual(h.calls, { execCommand: [], selection: [] });
  });

  it('empties the editor with an empty text instead of inserting an empty paragraph', async () => {
    const h = createHarness();
    const res = await h.type({ text: '' });
    assert.equal(res.success, true, res.error);
    assert.deepEqual(h.calls.execCommand, []);
    assert.equal(h.editor.textContent, '');
    assert.deepEqual(h.editor.dispatched, ['input']);
  });

  it('falls back to the former textContent write when insertHTML is refused', async () => {
    const h = createHarness({ execCommandResult: false });
    const res = await h.type({ text: 'plain' });
    assert.equal(res.success, true, res.error);
    assert.equal(h.editor.textContent, 'plain');
    assert.deepEqual(h.editor.dispatched, ['input']);
  });

  it('reports an error rather than dropping formatting when html cannot be inserted', async () => {
    const html = '<p><strong>x</strong></p>';
    const h = createHarness({
      execCommandResult: false,
      htmlTrees: { [html]: [el('P', {}, el('STRONG', {}, text('x')))] },
    });
    const res = await h.type({ text: 'x', html });
    assert.equal(res.success, false);
    assert.match(res.error, /html could not be inserted/);
  });
});
