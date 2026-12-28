import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// The way from the native port to what the user reads: background.js turns
// port events into a state, the popup and the welcome page turn it into text.

const read = (name) => readFileSync(new URL(`../extension/${name}`, import.meta.url), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

function event() {
  const listeners = [];
  return {
    addListener: (listener) => listeners.push(listener),
    removeListener() {},
    emit: (...args) => listeners.map((listener) => listener(...args)),
  };
}

const POPUP = {};
const NOT_FOUND = { message: 'No such native application claudezilla' };

/**
 * @param {object} options
 * @param {(port: object, message: object) => void} options.helper - Stand-in for
 *   the native side: called for each message the add-on sends
 */
function createBackground({ addonVersion = '0.7.9', helper = () => {}, storage = {}, tabsCreateError = null } = {}) {
  const opened = [];
  const timers = [];
  const world = { helper, connects: 0 };
  const browser = {
    storage: {
      local: {
        get: async (key) => (key in storage ? { [key]: storage[key] } : {}),
        set: async (values) => { Object.assign(storage, values); },
      },
    },
    runtime: {
      connectNative() {
        world.connects += 1;
        const port = {
          onMessage: event(),
          onDisconnect: event(),
          postMessage: (message) => setImmediate(() => world.helper(port, message)),
        };
        world.port = port;
        return port;
      },
      getManifest: () => ({ version: addonVersion }),
      getURL: (path) => `moz-extension://claudezilla/${path}`,
      onMessage: event(),
      onInstalled: event(),
    },
    webRequest: { onBeforeRequest: event(), onCompleted: event(), onErrorOccurred: event() },
    windows: {
      onRemoved: event(),
      create: async ({ url }) => { opened.push(['window', url]); },
    },
    tabs: {
      onRemoved: event(),
      onUpdated: event(),
      onActivated: event(),
      get: async () => { throw new Error('no tab'); },
      create: async ({ url }) => {
        if (tabsCreateError) throw tabsCreateError;
        opened.push(['tab', url]);
      },
    },
    extension: { isAllowedIncognitoAccess: async () => false },
  };
  const context = vm.createContext({
    browser,
    console: { log() {}, error() {} },
    crypto: { randomUUID },
    navigator: { userAgent: 'test' },
    URL,
    setTimeout: (callback, delay) => timers.push({ callback, delay }),
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
  });
  vm.runInContext(read('background.js'), context);
  return {
    context,
    opened,
    storage,
    timers,
    world,
    send: async (message, sender = POPUP) => structuredClone(await browser.runtime.onMessage.emit(message, sender)[0]),
    status: async function status(sender) {
      return (await this.send({ action: 'checkHelper' }, sender)).result;
    },
    install: async (details) => {
      await Promise.all(browser.runtime.onInstalled.emit(details));
    },
  };
}

const reply = (port, { id }, result) => port.onMessage.emit({ id, success: true, result });

/** A helper that reports `host` as its version */
const helperVersion = (host) => (port, message) => {
  if (message.command === 'ping') reply(port, message, { pong: true });
  if (message.command === 'version') reply(port, message, { host, node: 'v22.0.0', platform: 'linux', features: [] });
};
const disconnects = (error) => (port) => port.onDisconnect.emit({ error });

describe('welcome page on install', () => {
  it('opens on a fresh install, and not again when a temporary add-on is reloaded', async () => {
    const first = createBackground();
    await first.install({ reason: 'install', temporary: true });
    assert.deepEqual(first.opened, [['tab', 'moz-extension://claudezilla/welcome.html']]);

    const second = createBackground({ storage: first.storage });
    await second.install({ reason: 'install', temporary: true });
    assert.deepEqual(second.opened, []);
  });

  it('never opens on an update of the add-on or of Firefox', async () => {
    const background = createBackground();
    await background.install({ reason: 'update', previousVersion: '0.7.8' });
    await background.install({ reason: 'browser_update' });
    assert.deepEqual(background.opened, []);
  });

  it('opens in a new window when only a private window is open and the add-on may not use it', async () => {
    const background = createBackground({ tabsCreateError: new Error('Not allowed to create tabs on the target window') });
    await background.install({ reason: 'install' });
    assert.deepEqual(background.opened, [['window', 'moz-extension://claudezilla/welcome.html']]);
  });
});

describe('helper state', () => {
  for (const [helper, addonVersion, state] of [
    ['0.7.9', '0.7.9', 'connected'],
    ['0.7.10', '0.7.9', 'connected'],
    ['1.0.0', '0.9.9', 'connected'],
    ['0.7.8', '0.7.9', 'outdated'],
    ['0.7.9', '0.7.10', 'outdated'],
    ['0.7', '0.7.1', 'outdated'],
  ]) {
    it(`helper ${helper} with add-on ${addonVersion} is ${state}`, async () => {
      const status = await createBackground({ addonVersion, helper: helperVersion(helper) }).status();
      assert.deepEqual([status.state, status.helper, status.addon], [state, helper, addonVersion]);
    });
  }

  it('a helper that answers but gives no version is out of date', async () => {
    const onlyPing = (port, message) => { if (message.command === 'ping') reply(port, message, { pong: true }); };
    const status = await createBackground({ helper: onlyPing }).status();
    assert.equal(status.state, 'outdated');
    assert.equal(status.helper, null);
  });

  it('is missing only when Firefox knows no such application', async () => {
    assert.equal((await createBackground({ helper: disconnects(NOT_FOUND) }).status()).state, 'missing');

    const unexpected = await createBackground({ helper: disconnects({ message: 'An unexpected error occurred' }) }).status();
    assert.deepEqual([unexpected.state, unexpected.detail], ['lost', 'An unexpected error occurred']);

    const ended = await createBackground({ helper: disconnects(null) }).status();
    assert.equal(ended.state, 'lost');
    assert.ok(ended.detail);
  });

  it('is lost when the helper never answers', async () => {
    const background = createBackground();
    const pending = background.status();
    await settle();
    for (const { callback, cleared } of background.timers) if (!cleared) callback();
    const status = await pending;
    assert.equal(status.state, 'lost');
    assert.match(status.detail, /timed out/);
  });

  it('connects at once when asked after setup ran', async () => {
    const background = createBackground({ helper: disconnects(NOT_FOUND) });
    assert.equal((await background.status()).state, 'missing');
    background.world.helper = helperVersion('0.7.9');
    assert.equal((await background.status()).state, 'connected');
  });

  it('keeps retrying without a helper, ever more slowly, and starts over once one has answered', async () => {
    const background = createBackground({ helper: helperVersion('0.7.9') });
    const nextDelay = () => {
      background.world.port.onDisconnect.emit({ error: NOT_FOUND });
      const timer = background.timers.at(-1);
      timer.callback();
      return timer.delay;
    };
    const delays = Array.from({ length: 15 }, nextDelay);
    assert.equal(delays[0], 1000);
    assert.ok(delays[1] > delays[0]);
    assert.equal(delays.at(-1), 30000);

    await background.status();
    assert.equal(nextDelay(), 1000);
  });

  it('is available to the welcome page, which runs in a tab, but not to a web page', async () => {
    const background = createBackground({ helper: helperVersion('0.7.9') });
    const welcome = { tab: { id: 1 }, url: 'moz-extension://claudezilla/welcome.html' };
    assert.equal((await background.status(welcome)).state, 'connected');

    const refused = await background.send({ action: 'checkHelper' }, { tab: { id: 2 }, url: 'https://example.test/' });
    assert.match(refused.error, /not allowed/);
  });
});

/** Run a page's scripts on stub elements, with `statuses` as the answers of the background script */
function createPage(scripts, statuses) {
  const elements = new Map();
  const createElement = () => {
    const listeners = {};
    const classes = new Set();
    return {
      style: {},
      textContent: '',
      children: [],
      classList: {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      },
      appendChild(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      addEventListener: (type, listener) => { listeners[type] = listener; },
      click: () => listeners.click({ preventDefault() {} }),
    };
  };
  const byId = (id) => {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  };
  const timers = [];
  const asked = [];
  const copied = [];
  const opened = [];
  const context = vm.createContext({
    browser: {
      runtime: {
        getManifest: () => ({ version: '0.7.9' }),
        getURL: (path) => `moz-extension://claudezilla/${path}`,
        sendMessage: async ({ action }) => {
          asked.push(action);
          if (action !== 'checkHelper') return { success: true, result: { active: false } };
          return { success: true, result: statuses.length > 1 ? statuses.shift() : statuses[0] };
        },
      },
      storage: { local: { get: async () => ({}), set: async () => {} } },
      extension: { isAllowedIncognitoAccess: async () => false },
      tabs: { create: async ({ url }) => { opened.push(url); } },
    },
    document: {
      documentElement: createElement(),
      body: createElement(),
      getElementById: byId,
      querySelector: byId,
      createElement,
      createTextNode: (text) => ({ textContent: text }),
    },
    window: { location: { search: '' }, addEventListener() {}, close() {} },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    console,
    URLSearchParams,
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (callback) => timers.push(callback),
  });
  for (const script of scripts) vm.runInContext(read(script), context);
  return { byId, timers, asked, copied, opened };
}

const connected = { state: 'connected', addon: '0.7.9', helper: '0.7.9', node: 'v22.0.0', platform: 'linux' };
const outdated = { ...connected, state: 'outdated', helper: '0.7.7' };
const missing = { state: 'missing', addon: '0.7.9', detail: NOT_FOUND.message };
const lost = { state: 'lost', addon: '0.7.9', detail: 'An unexpected error occurred' };

describe('popup helper notice', () => {
  const open = async (...statuses) => {
    const page = createPage(['helper-status.js', 'popup/popup.js'], statuses);
    await settle();
    return page;
  };
  const shown = ({ byId }) => ({
    title: byId('statusText').textContent,
    panel: !byId('helperPanel').hidden,
    command: !byId('commandRow').hidden,
    retry: !byId('retryBtn').hidden,
  });

  it('connected: no notice', async () => {
    const page = await open(connected);
    assert.deepEqual(shown(page), { title: 'Connected', panel: false, command: false, retry: false });
  });

  it('missing: offers the command and the setup page, not the raw error', async () => {
    const page = await open(missing);
    assert.deepEqual(shown(page), { title: 'Helper not set up', panel: true, command: true, retry: false });
    assert.equal(page.byId('helperDetail').textContent, '');
    assert.ok(!page.asked.includes('getLoopState'), 'loop polling must not reconnect in a loop');
    await page.byId('setupPageLink').click();
    assert.deepEqual(page.opened, ['moz-extension://claudezilla/welcome.html']);
  });

  it('outdated: works, and names both versions', async () => {
    const page = await open(outdated);
    assert.deepEqual(shown(page), { title: 'Connected, helper out of date', panel: true, command: true, retry: false });
    assert.match(page.byId('helperMessage').textContent, /0\.7\.7.*0\.7\.9/);
    assert.match((await open({ ...outdated, helper: null })).byId('helperMessage').textContent, /version unknown/);
  });

  it('lost: gives the raw detail and a retry that recovers', async () => {
    const page = await open(lost, connected);
    assert.deepEqual(shown(page), { title: 'No connection to the helper', panel: true, command: false, retry: true });
    assert.equal(page.byId('helperDetail').textContent, lost.detail);
    await page.byId('retryBtn').click();
    assert.deepEqual(shown(page), { title: 'Connected', panel: false, command: false, retry: false });
  });

  it('copies the command', async () => {
    const page = await open(missing);
    page.byId('setupCommand').textContent = /id="setupCommand">([^<]*)</.exec(read('popup/popup.html'))[1];
    await page.byId('copyCommandBtn').click();
    assert.deepEqual(page.copied, ['npx -y claudezilla@latest setup']);
  });
});

describe('welcome page helper step', () => {
  it('waits while the helper is absent and stops asking once it answers', async () => {
    const page = createPage(['helper-status.js', 'welcome.js'], [missing, lost, connected]);
    const title = () => page.byId('helperStatusText').textContent;
    await settle();
    assert.equal(title(), 'Waiting for the helper');
    page.timers.shift()();
    await settle();
    assert.equal(title(), 'Waiting for the helper');
    assert.equal(page.byId('helperDetail').textContent, lost.detail);
    page.timers.shift()();
    await settle();
    assert.equal(title(), 'Connected');
    assert.equal(page.byId('helperDetail').textContent, '');
    assert.equal(page.timers.length, 0);
  });

  it('names both versions of an outdated helper', async () => {
    const page = createPage(['helper-status.js', 'welcome.js'], [outdated]);
    await settle();
    assert.match(page.byId('helperHint').textContent, /0\.7\.7.*0\.7\.9/);
    assert.equal(page.timers.length, 0);
  });
});
