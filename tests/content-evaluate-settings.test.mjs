import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const contentSource = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');
// pointer-click.js is loaded before content.js in the manifest
// (extension/manifest.json content_scripts), so it must be loaded first here
// too: content.js calls nextFrame() and dispatchPointerClick() from it.
const pointerClickSource = readFileSync(new URL('../extension/pointer-click.js', import.meta.url), 'utf8');

function createContentScriptHarness({ storageDelayMs = 20, initialAllowEvaluate = true } = {}) {
  let runtimeListener = null;

  const storageListeners = [];
  const storageArea = {
    async get(key) {
      if (storageDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, storageDelayMs));
      }
      if (key === 'claudezilla') {
        return {
          claudezilla: {
            allowEvaluate: initialAllowEvaluate,
            showWatermark: false,
            showFocusglow: false,
          },
        };
      }
      return {};
    },
  };

  const browser = {
    runtime: {
      onMessage: {
        addListener(listener) {
          runtimeListener = listener;
        },
      },
    },
    storage: {
      local: storageArea,
      onChanged: {
        addListener(cb) {
          storageListeners.push(cb);
        },
      },
    },
  };

  const mockDocument = {
    title: 'Test Page',
    readyState: 'complete',
    head: { appendChild() {}, querySelector() { return null; } },
    body: { appendChild() {}, removeChild() {} },
    documentElement: { appendChild() {} },
    importNode(node) {
      return node;
    },
    createElement() {
      const elem = {
        style: { setProperty() {} },
        dataset: {},
        setAttribute() {},
        getAttribute() { return null; },
        appendChild() {},
        removeChild() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect() { return { width: 0, height: 0, top: 0, left: 0 }; },
        attachShadow() {
          return {
            appendChild() {},
            querySelector() { return null; },
            querySelectorAll() { return []; },
          };
        },
      };
      return elem;
    },
  };
  const windowListeners = new Map();
  const contentConsole = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
  const windowObj = {
    location: { href: 'https://example.com' },
    innerWidth: 1024,
    innerHeight: 768,
    scrollX: 0,
    scrollY: 0,
    addEventListener(type, listener) {
      windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]);
    },
    removeEventListener() {},
  };
  windowObj.window = windowObj;
  windowObj.top = windowObj;

  const context = vm.createContext({
    browser,
    window: windowObj,
    document: mockDocument,
    console: contentConsole,
    setInterval,
    clearInterval,
    DOMParser: class {
      parseFromString() {
        return {
          documentElement: {
            querySelector() { return null; },
            querySelectorAll() { return []; },
          },
        };
      }
    },
  });

  vm.runInContext(pointerClickSource, context);
  vm.runInContext(contentSource, context);

  return {
    console: contentConsole,
    emitWindowEvent(type, event) {
      for (const listener of windowListeners.get(type) ?? []) listener(event);
    },
    sendMessage(message) {
      assert.ok(runtimeListener, 'Runtime message listener was not registered');
      return new Promise((resolve) => {
        const sendResponse = (val) => {
          resolve(val);
        };
        runtimeListener(message, {}, sendResponse);
      });
    },
  };
}

describe('content.js page error capture', () => {
  it('captures uncaught errors and rejections without wrapping console', async () => {
    const harness = createContentScriptHarness({ storageDelayMs: 0 });
    const consoleBefore = { ...harness.console };

    const first = await harness.sendMessage({ action: 'getConsoleLogs', params: {} });
    assert.equal(first.success, true, first.error);
    for (const [name, method] of Object.entries(consoleBefore)) {
      assert.equal(harness.console[name], method, `console.${name} was replaced`);
    }

    harness.emitWindowEvent('error', {
      message: 'boom', filename: 'https://example.com/app.js', lineno: 3, colno: 9,
    });
    harness.emitWindowEvent('unhandledrejection', { reason: 'nope' });

    const second = await harness.sendMessage({ action: 'getConsoleLogs', params: {} });
    assert.deepEqual(Array.from(second.result.logs, (entry) => entry.message), [
      'Uncaught Error: boom at https://example.com/app.js:3:9',
      'Unhandled Promise Rejection: nope',
    ]);
  });
});

describe('content.js evaluate settings race', () => {
  it('awaits storage settings before checking evaluate gate on first command', async () => {
    // With 30ms artificial storage read delay, sending evaluate immediately should still succeed
    const harness = createContentScriptHarness({ storageDelayMs: 30, initialAllowEvaluate: true });

    // Enable Claudezilla visuals first (which triggers initVisuals / ensureSettingsLoaded)
    await harness.sendMessage({ action: 'enableClaudezillaVisuals' });

    // Immediately dispatch evaluate command without waiting for storage to resolve
    const res = await harness.sendMessage({
      action: 'evaluate',
      params: { expression: '2 + 3' },
    });

    assert.ok(res, 'Should receive a response from evaluate');
    assert.equal(res.success, true, `Expected success but got error: ${res.error}`);
    assert.equal(res.result.result, 5);
  });

  it('rejects evaluate if allowEvaluate is disabled in storage', async () => {
    const harness = createContentScriptHarness({ storageDelayMs: 10, initialAllowEvaluate: false });
    await harness.sendMessage({ action: 'enableClaudezillaVisuals' });

    const res = await harness.sendMessage({
      action: 'evaluate',
      params: { expression: '2 + 3' },
    });
    assert.equal(res.success, false);
    assert.match(res.error, /firefox_evaluate is disabled/);
  });
});
