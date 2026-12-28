/**
 * Claudezilla Background Script
 *
 * Manages native messaging connection and routes commands between
 * the native host and content scripts.
 *
 * SECURITY MODEL:
 * - Commands are specific, well-defined actions (not arbitrary code)
 * - Page content is returned as DATA, never interpreted as instructions
 * - All responses are structured JSON
 *
 * DEVTOOLS FEATURES:
 * - Network request monitoring
 * - Console log capture (via content script)
 * - JavaScript evaluation
 * - Element inspection
 */

const NATIVE_HOST = 'claudezilla';

// Verbose per-message logging. Off in shipped builds so command payloads
// (which include typed text) don't end up in the console by default.
// Flip to true locally when debugging the native messaging bridge.
const DEBUG_LOG_HOST_MESSAGES = false;

let port = null;
const pendingRequests = new Map();
// Parallel map keyed by id holding each request's timeout handle so we can
// clear it on response/disconnect instead of letting the closure live for
// the full 150 s default per request.
const pendingRequestTimers = new Map();

/**
 * Check if private-only mode is enabled (default: true for backward compat)
 * Set via browser.storage.local: { claudezilla: { privateMode: false } }
 */
async function isPrivateModeRequired() {
  try {
    const stored = await browser.storage.local.get('claudezilla');
    const settings = stored.claudezilla || {};
    return settings.privateMode !== false; // default true
  } catch {
    return true;
  }
}

// Auto-reconnect configuration. There is no attempt limit: the user may set up
// the helper hours after the add-on, and a retry at the longest delay is cheap.
const RECONNECT_CONFIG = {
  initialDelayMs: 1000,
  maxDelayMs: 30000,
  backoffMultiplier: 1.5,
};
let reconnectAttempt = 0;
let reconnectTimer = null;

// Session tracking - single window, max 12 tabs
const MAX_TABS = 12;
let claudezillaWindow = null; // { windowId, tabs: [{tabId, ownerId}, ...], createdAt, groupId }
let activeTabId = null; // Currently active tab in the Claudezilla window

// --- Window-state persistence -----------------------------------------------
// claudezillaWindow used to live only in background-script memory. Every
// background restart (browser restart, extension update, event-page unload)
// wiped the tracker while the real window survived, so the next createWindow
// spawned a sibling — windows accumulated. State now mirrors to
// storage.local; on restart we ADOPT the surviving window and SWEEP any
// duplicates left behind by earlier restarts.
const WINDOW_STATE_KEY = 'claudezillaWindowState';
let windowStateRestorePromise = null;

function persistWindowState() {
  const payload = claudezillaWindow
    ? {
        windowId: claudezillaWindow.windowId,
        tabs: claudezillaWindow.tabs,
        createdAt: claudezillaWindow.createdAt,
        groupId: claudezillaWindow.groupId ?? null,
        isPrivate: claudezillaWindow.isPrivate,
        adopted: !!claudezillaWindow.adopted
      }
    : null;
  browser.storage.local.set({ [WINDOW_STATE_KEY]: payload }).catch(() => {});
}

function restoreWindowState() {
  if (windowStateRestorePromise) return windowStateRestorePromise;
  windowStateRestorePromise = (async () => {
    if (claudezillaWindow) return;
    try {
      const stored = await browser.storage.local.get(WINDOW_STATE_KEY);
      const saved = stored[WINDOW_STATE_KEY];
      if (!saved) return;
      const win = await browser.windows.get(saved.windowId, { populate: true }).catch(() => null);
      if (!win) { persistWindowState(); return; } // window really gone — clear stale state
      // Rebuild tab list: keep saved entries whose tabs still exist. Only a
      // dedicated (non-adopted) Claudezilla window may absorb untracked tabs as
      // orphans — in an ADOPTED user window every untracked tab is the USER'S.
      const liveIds = new Set(win.tabs.map(t => t.id));
      // Orphans get owner 'unknown', which any agent may operate and close.
      // Releases up to 0.7.7 stored 'orphan:pre-restart', which no agent could
      // match, so those tabs held their pool slots for good: migrate them.
      const tabs = (saved.tabs || [])
        .filter(t => liveIds.has(t.tabId))
        .map(t => (t.ownerId === 'orphan:pre-restart' ? { ...t, ownerId: 'unknown' } : t));
      if (!saved.adopted) {
        for (const t of win.tabs) {
          if (!tabs.some(x => x.tabId === t.id)) tabs.push({ tabId: t.id, ownerId: 'unknown' });
        }
      }
      claudezillaWindow = {
        windowId: saved.windowId,
        tabs,
        createdAt: saved.createdAt || Date.now(),
        groupId: saved.groupId ?? null,
        isPrivate: saved.adopted ? false : win.incognito,
        adopted: !!saved.adopted
      };
      activeTabId = tabs.length ? tabs[tabs.length - 1].tabId : null;
      console.log(`[claudezilla] Adopted surviving window ${saved.windowId} (${tabs.length} tab(s)) after background restart`);
      persistWindowState();
    } catch (e) {
      console.log('[claudezilla] Window-state restore failed:', e.message);
    }
  })();
  return windowStateRestorePromise;
}

async function sweepDuplicateWindows() {
  // Close leftover Claudezilla windows from earlier background restarts.
  // Identified by their 'Claudezilla' tab group; a window is only closed when
  // EVERY tab in it belongs to that group (never touches user windows).
  try {
    if (!browser.tabGroups?.query) return;
    const groups = await browser.tabGroups.query({ title: 'Claudezilla' });
    for (const g of groups) {
      if (claudezillaWindow && g.windowId === claudezillaWindow.windowId) continue;
      const win = await browser.windows.get(g.windowId, { populate: true }).catch(() => null);
      if (!win) continue;
      if (win.tabs.every(t => t.groupId === g.id)) {
        await browser.windows.remove(g.windowId).catch(() => {});
        console.log(`[claudezilla] Swept duplicate Claudezilla window ${g.windowId}`);
      }
    }
  } catch (e) {
    console.log('[claudezilla] Duplicate-window sweep failed:', e.message);
  }
}

// Restore-then-sweep once per background lifetime.
restoreWindowState().then(sweepDuplicateWindows);

// User tabs explicitly attached for in-place automation. These are separate
// from the managed tab pool: attaching never creates, moves, or closes a tab.
const ATTACHED_TABS_KEY = 'claudezillaAttachedTabs';
const attachedTabs = new Map(); // tabId -> { ownerId, attachedAt }
let attachedTabsRestorePromise = null;

async function persistAttachedTabs() {
  await browser.storage.local.set({ [ATTACHED_TABS_KEY]: [...attachedTabs.entries()] });
}

function dropManagedPoolAttachments() {
  if (!claudezillaWindow) return false;
  let changed = false;
  for (const { tabId } of claudezillaWindow.tabs) {
    changed = attachedTabs.delete(tabId) || changed;
  }
  return changed;
}

function restoreAttachedTabs() {
  if (attachedTabsRestorePromise) return attachedTabsRestorePromise;
  attachedTabsRestorePromise = (async () => {
    try {
      const stored = await browser.storage.local.get(ATTACHED_TABS_KEY);
      for (const entry of stored[ATTACHED_TABS_KEY] || []) {
        if (!Array.isArray(entry) || entry.length !== 2) continue;
        const tabId = Number(entry[0]);
        const tab = await browser.tabs.get(tabId).catch(() => null);
        if (tab) attachedTabs.set(tabId, entry[1]);
      }
      await persistAttachedTabs();
    } catch (error) {
      console.log('[claudezilla] Attached-tab restore failed:', error.message);
    }
  })();
  return attachedTabsRestorePromise;
}

function isAttachedTab(tabId) {
  return attachedTabs.has(Number(tabId));
}

async function attachExistingTab(tabId, ownerId) {
  const normalizedTabId = Number(tabId);
  if (!Number.isInteger(normalizedTabId) || normalizedTabId <= 0) {
    throw new Error('tabId must be a positive integer — use firefox_list_all_tabs to find one');
  }
  if (claudezillaWindow?.tabs.some((entry) => entry.tabId === normalizedTabId)) {
    throw new Error(`Tab ${normalizedTabId} already belongs to the managed Claudezilla pool and cannot be attached as a shared user tab.`);
  }
  const tab = await browser.tabs.get(normalizedTabId).catch(() => null);
  if (!tab) throw new Error(`Tab ${normalizedTabId} not found. Use firefox_list_all_tabs to refresh the list.`);
  attachedTabs.set(normalizedTabId, { ownerId: ownerId || 'unknown', attachedAt: Date.now() });
  await persistAttachedTabs();
  return tab;
}

async function detachExistingTab(tabId, agentId) {
  const normalizedTabId = Number(tabId);
  const owner = attachedTabs.get(normalizedTabId)?.ownerId ?? 'unknown';
  if (owner !== 'unknown' && agentId && owner !== agentId) {
    throw new Error(`OWNERSHIP: Attached tab ${normalizedTabId} was attached by ${shortAgentId(owner)}. You (${shortAgentId(agentId)}) cannot detach it; attach it yourself to take it over.`);
  }
  const detached = attachedTabs.delete(normalizedTabId);
  await persistAttachedTabs();
  return detached;
}

/**
 * Make a pool tab the selected tab of the dedicated Claudezilla window.
 *
 * Firefox treats every non-selected tab as hidden: document.hidden is true,
 * timers are throttled and animation frames stop, so single-page apps
 * (Teams, WhatsApp Web) stop rendering. The dedicated window belongs to
 * Claudezilla, so the tab being driven is selected before each command.
 * An ADOPTED window belongs to the user and is never touched. Selecting a
 * tab does not focus its window.
 *
 * @param {number} tabId
 */
async function bringToFrontInDedicatedWindow(tabId) {
  if (!claudezillaWindow || claudezillaWindow.adopted) return;
  try {
    const tab = await browser.tabs.get(tabId);
    if (tab.active || tab.windowId !== claudezillaWindow.windowId) return;
    await browser.tabs.update(tabId, { active: true });
    // Wait (bounded) for the page to report visible and paint, instead of a fixed sleep
    await within(500, executeInTab(tabId, 'awaitVisible', { timeoutMs: 300 }).catch(() => {}));
  } catch (e) {
    console.log(`[claudezilla] Could not bring tab ${tabId} to front:`, e.message);
  }
}

async function resolveTargetTab(targetTab, windowId, agentId, operation) {
  const normalizedTabId = Number(targetTab);
  // A managed-pool tab always retains managed ownership, even if stale local
  // storage also claims it was attached before this background started.
  if (targetTab && claudezillaWindow?.tabs.some((entry) => entry.tabId === normalizedTabId)) {
    await getSession(windowId);
    if (agentId) verifyTabOwnership(normalizedTabId, agentId, operation);
    await bringToFrontInDedicatedWindow(normalizedTabId);
    return normalizedTabId;
  }
  if (targetTab && isAttachedTab(normalizedTabId)) {
    const tab = await browser.tabs.get(normalizedTabId).catch(() => null);
    if (!tab) {
      attachedTabs.delete(normalizedTabId);
      await persistAttachedTabs();
      throw new Error(`TAB_UNAVAILABLE: Attached tab ${normalizedTabId} no longer exists. Use firefox_list_all_tabs to refresh the list.`);
    }
    return normalizedTabId;
  }

  const session = await getSession(windowId);
  const tabId = normalizedTabId || session.tabId;
  if (targetTab && agentId) verifyTabOwnership(tabId, agentId, operation);
  if (claudezillaWindow?.tabs.some((entry) => entry.tabId === tabId)) {
    await bringToFrontInDedicatedWindow(tabId);
  }
  return tabId;
}

restoreAttachedTabs();

// Window/tab creation is serialized: concurrent first createWindow calls would
// each see no window, open one, and leave all but the last untracked.
let createWindowLock = Promise.resolve();

// Firefox never settles windows.create for a window closed before its first
// paint, so nobody waits longer than this for the call ahead of them.
const CREATE_LOCK_TIMEOUT_MS = 15000;

/**
 * Resolve with `promise`, or with undefined after `ms`. For waits a content
 * script cannot bound itself: Firefox stretches a hidden tab's timers to a
 * second and more.
 * @param {number} ms
 * @param {Promise} promise
 */
function within(ms, promise) {
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Longest a screenshot waits for the page to report that it has painted
const RENDER_WAIT_MS = 500;

const LOAD_TIMEOUT_MS = 10000;
// A load wait ends this long before the caller's own timeout, to leave time to answer
const LOAD_REPLY_MARGIN_MS = 1000;
// How long a load may still start after Firefox seems to have refused it
const REFUSED_LOAD_SETTLE_MS = 300;

/**
 * Error for an address Firefox refused without contacting the server
 * @param {string} url
 * @param {number} tabId
 */
function refusedLoadMessage(url, tabId) {
  const { port: urlPort } = new URL(url);
  const cause = urlPort
    ? `Firefox blocks some port numbers for safety, and this address uses port ${urlPort}. Run the server on another port, for example 3000 or 8080.`
    : 'A Firefox policy or security rule blocks this address.';
  return `LOAD_REFUSED: Firefox refused to open ${redactSensitiveUrl(url)} without contacting the server. ${cause} ` +
    `Tab ${tabId} is still open and shows the Firefox error page.`;
}

/**
 * Watch for a page load. Call before starting the navigation; `wait(tabId)`
 * then resolves once that tab has loaded the new page, so the next command
 * finds it. It gives up quietly at `deadline` (a slow page or a download never
 * completes) and at once if the tab is closed. It rejects when Firefox refuses
 * the address, as it does for a blocked port.
 * @param {string} url - Address being loaded
 * @param {number} deadline - Epoch ms
 * @returns {{wait: (tabId: number) => Promise<void>, stop: () => void}}
 */
function watchTabLoad(url, deadline) {
  const target = new URL(url).href;
  const loading = new Set();
  const refused = new Set();
  const done = new Set();
  let waitingFor = null;
  let finish = null;
  let timer = null;

  const settle = (tabId) => {
    done.add(tabId);
    if (tabId === waitingFor) finish();
  };
  const listener = (tabId, changeInfo, tab) => {
    if (changeInfo.status === 'loading') {
      loading.add(tabId);
      refused.delete(tabId);
    } else if (changeInfo.status !== 'complete') {
      return;
    } else if (loading.has(tabId)) {
      if (tab.url !== 'about:blank') settle(tabId);
    } else if (changeInfo.url === target) {
      // Without a `loading` first, `complete` is the end of the page being
      // replaced, and carries no URL. With the new URL it is the error page of
      // a load Firefox refused before it started: error pages load in the
      // background and report only their address. The page being replaced can
      // also push this URL itself; then the real load starts right after.
      refused.add(tabId);
      setTimeout(() => {
        if (refused.has(tabId)) settle(tabId);
      }, REFUSED_LOAD_SETTLE_MS);
    }
  };
  browser.tabs.onUpdated.addListener(listener);
  browser.tabs.onRemoved.addListener(settle);

  return {
    async wait(tabId) {
      if (!done.has(tabId)) {
        waitingFor = tabId;
        await new Promise((resolve) => {
          finish = resolve;
          timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
        });
      }
      if (refused.has(tabId)) throw new Error(refusedLoadMessage(url, tabId));
    },
    stop() {
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(listener);
      browser.tabs.onRemoved.removeListener(settle);
    },
  };
}

/**
 * Point a tab at `url`, wait for the new page and return the tab
 * @param {number} tabId
 * @param {string} url
 * @param {number} deadline - Epoch ms after which to stop waiting
 */
async function navigateTab(tabId, url, deadline) {
  const before = (await browser.tabs.get(tabId)).url ?? '';
  const target = new URL(url).href;
  // A fragment change stays in the same document: nothing loads. Compare parsed
  // URLs, as Firefox does (`http://host#x` is the page `http://host/`).
  const sameDocument = target.includes('#') && target.split('#')[0] === before.split('#')[0];
  const load = sameDocument || url.startsWith('about:') ? null : watchTabLoad(url, deadline);
  try {
    await browser.tabs.update(tabId, { url });
    await load?.wait(tabId);
  } finally {
    load?.stop();
  }
  return browser.tabs.get(tabId);
}

// Screenshot mutex - serialize all screenshot requests to prevent collisions
let screenshotLock = Promise.resolve();
let screenshotMutexHolder = null;    // { agentId, acquiredAt, operation }
const MUTEX_BUSY_THRESHOLD_MS = 2500; // Return MUTEX_BUSY if held longer than this

// Tab pool coordination - pending slot requests from agents
const pendingSlotRequests = [];  // [{ agentId, requestedAt }]

// Slot reservations - when a slot is freed for a waiting agent, reserve it
// Map: agentId -> { reservedAt, expiresAt }
const slotReservations = new Map();
const SLOT_RESERVATION_TTL_MS = 30000; // 30 seconds to claim reserved slot

// quitBrowser: the reply must leave over native messaging before the first window closes.
const QUIT_REPLY_GRACE_MS = 200;
// quitBrowser: let the session store file the other windows as closed before the last close.
const QUIT_SESSION_STORE_SETTLE_MS = 1500;

// Network request monitoring
const networkRequests = [];
const MAX_NETWORK_ENTRIES = 200;

// SECURITY: Allowed URL schemes for navigation. Besides these, only about:blank
// is allowed: Firefox refuses file: and every other about: page to extensions
// in tabs.create, tabs.update and windows.create ("Illegal URL").
const ALLOWED_URL_SCHEMES = ['http:', 'https:'];

// SECURITY: Sensitive query parameter patterns to redact
const SENSITIVE_PARAMS = ['password', 'passwd', 'pwd', 'token', 'api_key', 'apikey', 'secret', 'auth', 'key', 'credential'];

/**
 * SECURITY: Redact sensitive query parameters from URLs
 * Prevents leaking passwords, tokens, API keys in logs/captures
 */
function redactSensitiveUrl(url) {
  try {
    const parsed = new URL(url);
    let redacted = false;
    for (const [key] of parsed.searchParams) {
      if (SENSITIVE_PARAMS.some(p => key.toLowerCase().includes(p))) {
        parsed.searchParams.set(key, '[REDACTED]');
        redacted = true;
      }
    }
    return redacted ? parsed.toString() : url;
  } catch (e) {
    return url; // Return as-is if not parseable
  }
}

// Error strings reach other agents: a full ID would let them act as its owner.
const shortAgentId = (id) => (typeof id === 'string' && id.length > 12 ? `${id.slice(0, 12)}...` : String(id));

/**
 * SECURITY: Validate URL scheme before navigation
 * Prevents javascript:, data: injection attacks
 */
function validateUrlScheme(url) {
  if (!url) return;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new Error(`Invalid URL: ${e.message}`);
  }
  if (ALLOWED_URL_SCHEMES.includes(parsed.protocol)) return;
  if (parsed.protocol === 'file:') {
    throw new Error(
      'URL not allowed: Firefox does not let extensions open file: URLs. Serve the folder over http://localhost instead ' +
      '(for example: python3 -m http.server 8000 --bind 127.0.0.1) and open http://localhost:8000/.'
    );
  }
  if (parsed.protocol === 'about:') {
    if (parsed.pathname === 'blank') return;
    throw new Error(`URL not allowed: Firefox does not let extensions open about:${parsed.pathname}. The only about: page they can open is about:blank.`);
  }
  throw new Error(`URL scheme not allowed: ${parsed.protocol}. Allowed: ${ALLOWED_URL_SCHEMES.join(', ')} and about:blank`);
}

/**
 * SECURITY: Verify agent owns the target tab before operations
 * Prevents cross-agent tab interference
 */
function verifyTabOwnership(tabId, agentId, operation) {
  const numTabId = Number(tabId); // Normalize to Number (JSON may pass string)
  if (!claudezillaWindow) {
    throw new Error('No Claudezilla window active');
  }
  const tabEntry = claudezillaWindow.tabs.find(t => t.tabId === numTabId);
  if (!tabEntry) {
    throw new Error(`Tab ${tabId} not found in Claudezilla window`);
  }
  // Allow operations on tabs with 'unknown' owner (legacy compatibility)
  // But if both have IDs and they don't match, deny
  if (tabEntry.ownerId !== 'unknown' && agentId && tabEntry.ownerId !== agentId) {
    throw new Error(`OWNERSHIP: Cannot ${operation} tab ${tabId} (owned by ${shortAgentId(tabEntry.ownerId)}, you are ${shortAgentId(agentId)})`);
  }
  return tabEntry;
}

/**
 * Monitor network requests using webRequest API
 */
// SECURITY: Do NOT capture requestBody - it may contain passwords, tokens, credit cards
// Only capture metadata (URL, method, type) for debugging purposes
browser.webRequest.onBeforeRequest.addListener(
  (details) => {
    const entry = {
      requestId: details.requestId,
      // SECURITY: Redact query params that may contain sensitive data
      url: redactSensitiveUrl(details.url),
      method: details.method,
      type: details.type,
      tabId: details.tabId,
      timestamp: details.timeStamp,
      status: 'pending',
    };
    networkRequests.push(entry);
    if (networkRequests.length > MAX_NETWORK_ENTRIES) {
      networkRequests.shift();
    }
  },
  { urls: ['<all_urls>'] }
  // SECURITY: Removed 'requestBody' - prevents capturing sensitive POST data
);

browser.webRequest.onCompleted.addListener(
  (details) => {
    const entry = networkRequests.find(r => r.requestId === details.requestId);
    if (entry) {
      entry.status = 'completed';
      entry.statusCode = details.statusCode;
      entry.responseHeaders = details.responseHeaders;
      entry.duration = details.timeStamp - entry.timestamp;
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

browser.webRequest.onErrorOccurred.addListener(
  (details) => {
    const entry = networkRequests.find(r => r.requestId === details.requestId);
    if (entry) {
      entry.status = 'error';
      entry.error = details.error;
      entry.duration = details.timeStamp - entry.timestamp;
    }
  },
  { urls: ['<all_urls>'] }
);

/**
 * Get captured network requests
 * @param {object} params - Parameters
 * @param {number} params.tabId - Filter by tab ID
 * @param {string} params.type - Filter by type (xhr, script, stylesheet, image, etc.)
 * @param {string} params.status - Filter by status (pending, completed, error)
 * @param {boolean} params.clear - Clear logs after returning
 * @param {number} params.limit - Max entries to return
 * @returns {object} Network requests
 */
function getNetworkRequests(params = {}) {
  const { tabId, type, status, clear = false, limit = 50, includeHeaders = false } = params;

  let requests = [...networkRequests];

  if (tabId !== undefined) {
    requests = requests.filter(r => r.tabId === tabId);
  }
  if (type) {
    requests = requests.filter(r => r.type === type);
  }
  if (status) {
    requests = requests.filter(r => r.status === status);
  }

  requests = requests.slice(-limit);

  if (!includeHeaders) {
    requests = requests.map(({ responseHeaders, ...r }) => r);
  }

  if (clear) {
    networkRequests.length = 0;
  }

  return {
    requests,
    total: networkRequests.length,
    filtered: requests.length,
  };
}

/**
 * Get network status for a specific tab (for screenshot timing)
 * @param {number} tabId - Tab to check
 * @returns {object} Network status with pending counts by type
 */
function getTabNetworkStatus(tabId) {
  const now = Date.now();
  const recentWindow = 2000; // Only consider requests from last 2s

  const tabRequests = networkRequests.filter(r =>
    r.tabId === tabId && (now - r.timestamp) < recentWindow
  );

  const pending = tabRequests.filter(r => r.status === 'pending');
  const pendingByType = {};
  pending.forEach(r => {
    pendingByType[r.type] = (pendingByType[r.type] || 0) + 1;
  });

  // Critical = blocks rendering (scripts, stylesheets, xhr/fetch)
  const criticalTypes = ['script', 'stylesheet', 'xmlhttprequest', 'fetch', 'main_frame', 'sub_frame'];
  const criticalPending = pending.filter(r => criticalTypes.includes(r.type)).length;

  // Visual = affects appearance (images, fonts)
  const visualTypes = ['image', 'font', 'media'];
  const visualPending = pending.filter(r => visualTypes.includes(r.type)).length;

  return {
    pending: pending.length,
    pendingByType,
    criticalPending,
    visualPending,
    lastActivity: tabRequests.length > 0 ? Math.max(...tabRequests.map(r => r.timestamp)) : 0,
    isIdle: pending.length === 0,
    isCriticalIdle: criticalPending === 0
  };
}

/**
 * Wait for page to be ready for screenshot (dynamic detection)
 * @param {number} tabId - Tab to wait for
 * @param {object} options - Wait options
 * @returns {Promise<object>} Readiness result with timeline
 */
async function waitForPageReady(tabId, options = {}) {
  const {
    maxWait = 10000,          // Absolute maximum wait
    idleThreshold = 150,      // ms of no activity to consider "settled"
    requireVisualIdle = true, // Wait for images too?
  } = options;

  const startTime = Date.now();
  const timeline = [];
  let lastActivityTime = startTime;

  const log = (event, data = {}) => timeline.push({
    t: Date.now() - startTime,
    event,
    ...data
  });

  log('start', { maxWait, idleThreshold, requireVisualIdle });

  // Fast path: check if already idle
  const initialStatus = getTabNetworkStatus(tabId);
  if (initialStatus.isIdle) {
    log('already_idle');
    // Still do render check for paint settlement
    try {
      const readiness = await within(RENDER_WAIT_MS, executeInTab(tabId, 'checkPageReadiness', {}));
      log('render_settled', readiness);
    } catch (e) {
      log('render_check_failed', { error: e.message });
    }
    const totalWait = Date.now() - startTime;
    log('complete', { totalWait });
    return { totalWaitMs: totalWait, timeline, timedOut: false };
  }

  // Phase 1: Wait for critical resources (scripts, XHR, stylesheets)
  while (Date.now() - startTime < maxWait) {
    const status = getTabNetworkStatus(tabId);

    if (status.isCriticalIdle) {
      log('critical_idle', { pending: status.pending, visualPending: status.visualPending });
      break;
    }

    if (status.criticalPending > 0) {
      lastActivityTime = Date.now();
    }

    // Check if we've been waiting too long with no progress
    if (Date.now() - lastActivityTime > idleThreshold * 3) {
      log('critical_timeout', { pending: status.criticalPending });
      break;
    }

    await new Promise(r => setTimeout(r, 25)); // Tight polling for responsiveness
  }

  // Phase 2: Optional visual idle (images, fonts) - capped at 3s
  if (requireVisualIdle) {
    const visualStart = Date.now();
    const visualMaxWait = Math.min(3000, maxWait - (Date.now() - startTime));

    while (Date.now() - visualStart < visualMaxWait) {
      const status = getTabNetworkStatus(tabId);

      if (status.isIdle) {
        log('visual_idle');
        break;
      }

      await new Promise(r => setTimeout(r, 25));
    }

    if (Date.now() - visualStart >= visualMaxWait) {
      const status = getTabNetworkStatus(tabId);
      log('visual_timeout', { visualPending: status.visualPending });
    }
  }

  // Phase 3: Render frame settlement (via content script)
  try {
    const readiness = await within(RENDER_WAIT_MS, executeInTab(tabId, 'checkPageReadiness', {}));
    log('render_settled', readiness);
  } catch (e) {
    log('render_check_failed', { error: e.message });
  }

  const totalWait = Date.now() - startTime;
  log('complete', { totalWait });

  return {
    totalWaitMs: totalWait,
    timeline,
    timedOut: totalWait >= maxWait
  };
}

/**
 * Connect to native messaging host
 */
function connect() {
  if (port) {
    console.log('[claudezilla] Already connected');
    return;
  }

  console.log('[claudezilla] Connecting to native host...');
  const openedAt = Date.now();

  try {
    // Returns a port even when no helper is installed: a failure arrives later,
    // as a disconnect. Firefox looks the helper up on every call, so a new
    // setup is found without a restart.
    port = browser.runtime.connectNative(NATIVE_HOST);

    port.onMessage.addListener((message) => {
      // The helper runs: a later disconnect starts again at the shortest delay
      reconnectAttempt = 0;
      if (DEBUG_LOG_HOST_MESSAGES) console.log('[claudezilla] Received from host:', message);

      // Check if this is a command from CLI (via host)
      if (message.type === 'command') {
        handleCliCommand(message);
      } else {
        // Regular response to our request
        handleHostMessage(message);
      }
    });

    port.onDisconnect.addListener((p) => {
      // Firefox sets no error when the helper process ended on its own
      const error = p?.error?.message || 'the helper process ended';
      console.log('[claudezilla] Disconnected from host:', error);
      port = null;

      // Reject all pending requests + cancel their timeout closures so the
      // background page doesn't carry orphaned timers across reconnect cycles.
      for (const [id, { reject }] of pendingRequests) {
        reject(Object.assign(new Error('Native host disconnected: ' + error), { hostError: error }));
        const timer = pendingRequestTimers.get(id);
        if (timer) clearTimeout(timer);
      }
      pendingRequests.clear();
      pendingRequestTimers.clear();

      // A helper that ran for a while was not a failed attempt
      if (Date.now() - openedAt > RECONNECT_CONFIG.maxDelayMs) reconnectAttempt = 0;
      scheduleReconnect();
    });
  } catch (error) {
    console.error('[claudezilla] Failed to connect:', error);
    port = null;
    // Schedule reconnect on connection failure too
    scheduleReconnect();
  }
}

/**
 * Schedule a reconnection attempt with exponential backoff
 */
function scheduleReconnect() {
  // Don't schedule if already connected or timer already running
  if (port || reconnectTimer) {
    return;
  }

  // Calculate delay with exponential backoff
  const delay = Math.min(
    RECONNECT_CONFIG.initialDelayMs * Math.pow(RECONNECT_CONFIG.backoffMultiplier, reconnectAttempt),
    RECONNECT_CONFIG.maxDelayMs
  );

  reconnectAttempt++;
  console.log(`[claudezilla] Scheduling reconnect attempt ${reconnectAttempt} in ${Math.round(delay / 1000)}s`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!port) connect();
  }, delay);
}

/**
 * Default timeout for operations (150s)
 */
const DEFAULT_TIMEOUT_MS = 150000;

/**
 * Send command to native host
 * @param {string} command - Command name
 * @param {object} params - Command parameters
 * @param {number} timeoutMs - Longest wait for the response
 * @returns {Promise<object>} Response from host
 */
function sendToHost(command, params = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    if (!port) {
      connect();
      if (!port) {
        reject(new Error('Failed to connect to native host'));
        return;
      }
    }

    // Use UUID for collision-resistant message IDs (replaces numeric overflow risk)
    const id = crypto.randomUUID();
    const message = { id, command, params };

    pendingRequests.set(id, { resolve, reject });

    const timer = setTimeout(() => {
      pendingRequestTimers.delete(id);
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id);
        reject(new Error(`Request timed out after ${timeoutMs}ms (command: ${command})`));
      }
    }, timeoutMs);
    pendingRequestTimers.set(id, timer);

    if (DEBUG_LOG_HOST_MESSAGES) console.log('[claudezilla] Sending to host:', message);
    port.postMessage(message);
  });
}

/**
 * Numeric comparison of dotted versions: 0.7.10 is newer than 0.7.9
 * @param {string} a
 * @param {string} b
 * @returns {boolean} True when `a` is older than `b`
 */
function isOlderVersion(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map((part) => parseInt(part, 10) || 0));
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference < 0;
  }
  return false;
}

const HELPER_CHECK_TIMEOUT_MS = 10000;
let helperCheck = null;

/**
 * Connect to the helper if needed and report its state for the popup and the
 * welcome page. Pages that ask at the same time share one check.
 *
 * - `missing`: Firefox finds no usable helper registration for this add-on. It
 *   gives the same error for an absent, broken and forbidden one.
 * - `lost`: any other failure. Firefox hides the reason from extensions.
 *
 * @returns {Promise<{state: 'connected'|'outdated'|'missing'|'lost', addon: string,
 *   helper?: string|null, node?: string, platform?: string, detail?: string}>}
 */
function checkHelper() {
  helperCheck ??= (async () => {
    const addon = browser.runtime.getManifest().version;
    let info = null;
    try {
      // The helper answers in order. One that answers the later ping but not
      // `version` is too old to report its version.
      sendToHost('version', {}, HELPER_CHECK_TIMEOUT_MS).then((result) => { info = result; }, () => {});
      await sendToHost('ping', {}, HELPER_CHECK_TIMEOUT_MS);
    } catch (error) {
      const detail = error.hostError ?? error.message;
      return { state: /^No such native application/.test(detail) ? 'missing' : 'lost', addon, detail };
    }
    const helper = typeof info?.host === 'string' ? info.host : null;
    return {
      state: helper && !isOlderVersion(helper, addon) ? 'connected' : 'outdated',
      addon,
      helper,
      node: info?.node,
      platform: info?.platform,
    };
  })().finally(() => { helperCheck = null; });
  return helperCheck;
}

/**
 * Handle message from native host
 * @param {object} message - Message from host
 */
function handleHostMessage(message) {
  const { id, success, result, error } = message;

  const pending = pendingRequests.get(id);
  if (pending) {
    pendingRequests.delete(id);
    const timer = pendingRequestTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      pendingRequestTimers.delete(id);
    }
    if (success) {
      pending.resolve(result);
    } else {
      pending.reject(new Error(error || 'Unknown error'));
    }
  }
}

/**
 * Execute command in active tab's content script
 * @param {number} tabId - Tab ID
 * @param {string} action - Action to perform
 * @param {object} params - Action parameters
 * @returns {Promise<object>} Result from content script
 */
async function executeInTab(tabId, action, params) {
  try {
    return await browser.tabs.sendMessage(tabId, { action, params });
  } catch (err) {
    // Improve cryptic "Receiving end does not exist" error
    if (err.message?.includes('Receiving end does not exist')) {
      // Get tab info to provide context
      let tabInfo = '';
      // Bug 2: Check if tab still exists before assuming it's a transient error
      const tabStillTracked = claudezillaWindow?.tabs.some(t => t.tabId === tabId);
      if (!tabStillTracked) {
        throw new Error(`TAB_CLOSED: Tab ${tabId} no longer exists. It may have been closed by another agent or by the user. Call firefox_create_window to open a new tab.`);
      }

      try {
        const tab = await browser.tabs.get(tabId);
        tabInfo = `\n  URL: ${tab.url}\n  Title: ${tab.title || '(none)'}`;

        // Check for common issues
        if (tab.title === 'Problem loading page' || tab.title === 'Server Not Found') {
          throw new Error(`PAGE_LOAD_FAILED: The page failed to load.${tabInfo}\n  Hint: Check if the server is running, or navigate to a different URL.`);
        }
        if (tab.url?.startsWith('about:') || tab.url?.startsWith('chrome:') || tab.url?.startsWith('moz-extension:')) {
          throw new Error(`RESTRICTED_PAGE: Content scripts cannot run on this page.${tabInfo}\n  Hint: Navigate to an http:// or https:// URL.`);
        }
        // Non-HTML responses (JSON, binary, downloads) cannot be scripted
        // Firefox JSON viewer sets title to the URL path (e.g. "httpbin.org/get"), so check URL pattern too
        const nonHtmlExtensions = /\.(json|xml|pdf|csv|txt|bin|zip|gz|tar|woff|woff2|ttf|otf|eot)(\?|$)/i;
        const isLikelyNonHtml = nonHtmlExtensions.test(tab.url || '') ||
          (tab.title && tab.url && tab.title === new URL(tab.url).host + new URL(tab.url).pathname);
        if (isLikelyNonHtml) {
          throw new Error(`CONTENT_SCRIPT_ERROR: Cannot interact with this tab — page is likely a non-HTML response (JSON, PDF, download).${tabInfo}\n  Hint: Use firefox_navigate to load an HTML page first.`);
        }
      } catch (tabErr) {
        if (tabErr.message?.startsWith('PAGE_LOAD_FAILED') || tabErr.message?.startsWith('RESTRICTED_PAGE') ||
            tabErr.message?.startsWith('TAB_CLOSED') || tabErr.message?.startsWith('CONTENT_SCRIPT_ERROR')) {
          throw tabErr;
        }
        tabInfo = `\n  (Could not get tab info: ${tabErr.message})`;
      }

      throw new Error(`CONTENT_SCRIPT_UNAVAILABLE: Cannot communicate with tab ${tabId}.${tabInfo}\n  Hint: The page may still be loading. Try again in a moment, or reload the tab.`);
    }
    throw err;
  }
}

/**
 * Check if extension is allowed to run in Private Windows
 * @returns {Promise<boolean>} True if user has enabled the permission
 */
async function canRunInPrivateWindows() {
  return await browser.extension.isAllowedIncognitoAccess();
}

/**
 * Get Claudezilla session (single window, active tab)
 * @param {number} windowId - Optional (ignored, we only have one window)
 * @returns {Promise<{windowId, tabId, tab}>} Session info with tab object
 */
async function getSession(windowId) {
  if (!claudezillaWindow) {
    throw new Error('Tab session lost — call firefox_create_window to start a new tab.');
  }

  // Verify window still exists
  try {
    const win = await browser.windows.get(claudezillaWindow.windowId);
    // Only reject if window mode is unknown (legacy) AND storage requires private.
    // If isPrivate is tracked (set by createWindow), trust it — the agent chose this mode.
    if (claudezillaWindow.isPrivate === undefined && !win.incognito && await isPrivateModeRequired()) {
      claudezillaWindow = null;
      activeTabId = null;
      throw new Error('Claudezilla window is not private. Set privateMode: false in storage to allow non-private windows.');
    }

    // Get active tab
    const tabIds = claudezillaWindow.tabs.map(t => t.tabId);
    if (!activeTabId || !tabIds.includes(activeTabId)) {
      const lastTab = claudezillaWindow.tabs[claudezillaWindow.tabs.length - 1];
      activeTabId = lastTab?.tabId;
    }

    // Bug 1: Don't nuke claudezillaWindow when tabs array is empty
    if (claudezillaWindow.tabs.length === 0) {
      activeTabId = null;
      throw new Error('NO_TABS: All tabs have been closed. Call firefox_create_window to open a new tab.');
    }

    // Bug 4: Scope tab-level errors separately — don't null claudezillaWindow
    try {
      const tab = await browser.tabs.get(activeTabId);
      return { windowId: claudezillaWindow.windowId, tabId: activeTabId, tab };
    } catch (tabErr) {
      activeTabId = null;
      throw new Error(`TAB_UNAVAILABLE: Could not retrieve active tab. It may have been closed. Call firefox_create_window to open a new tab. (${tabErr.message})`);
    }
  } catch (e) {
    // Only null claudezillaWindow for window-level failures (NO_TABS and TAB_UNAVAILABLE propagate up)
    if (!e.message?.startsWith('NO_TABS') && !e.message?.startsWith('TAB_UNAVAILABLE') &&
        !e.message?.startsWith('Claudezilla window is not private')) {
      claudezillaWindow = null;
      activeTabId = null;
      throw new Error('Claudezilla window expired. Call firefox_create_window.');
    }
    throw e;
  }
}

// Files on their way to a page. Native messaging caps a host-to-extension
// message at 1 MB, so the MCP server sends them in pieces (uploadChunk) and
// names the target element last (uploadFile).
const pendingUploads = new Map(); // uploadId -> { agentId, chunks: Map, bytes, timer }
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const UPLOAD_IDLE_MS = 60000;

function dropUpload(uploadId) {
  clearTimeout(pendingUploads.get(uploadId)?.timer);
  pendingUploads.delete(uploadId);
}

/**
 * Keep one piece of a file. A piece sent twice (the MCP server retries after a
 * lost connection) replaces itself.
 */
function addUploadChunk({ uploadId, agentId, file, index, data }) {
  if (typeof uploadId !== 'string' || !Number.isInteger(file) || !Number.isInteger(index) || typeof data !== 'string') {
    throw new Error('Invalid upload piece');
  }
  const upload = pendingUploads.get(uploadId) ?? { agentId, chunks: new Map(), bytes: 0, timer: null };
  if (upload.agentId !== agentId) throw new Error('OWNERSHIP: This upload belongs to another agent');

  const key = `${file}:${index}`;
  const bytes = Uint8Array.fromBase64(data);
  upload.bytes += bytes.length - (upload.chunks.get(key)?.length ?? 0);
  if (upload.bytes > MAX_UPLOAD_BYTES) {
    dropUpload(uploadId);
    throw new Error(`Files are too large: the limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB per call`);
  }
  upload.chunks.set(key, bytes);

  // Whoever sends no more pieces never asks for the files either
  clearTimeout(upload.timer);
  upload.timer = setTimeout(() => pendingUploads.delete(uploadId), UPLOAD_IDLE_MS);
  pendingUploads.set(uploadId, upload);
  return { received: upload.bytes };
}

/**
 * Assemble the files of an upload and forget its pieces.
 * @param {string} uploadId
 * @param {string} agentId
 * @param {{name: string, type: string, lastModified: number, size: number}[]} files
 * @returns {File[]}
 */
function takeUpload(uploadId, agentId, files) {
  if (!Array.isArray(files) || files.length === 0) throw new Error('files is required');
  const upload = pendingUploads.get(uploadId);
  if (upload && upload.agentId !== agentId) throw new Error('OWNERSHIP: This upload belongs to another agent');
  dropUpload(uploadId);
  return files.map(({ name, type, lastModified, size }, file) => {
    const parts = [];
    for (let part; (part = upload?.chunks.get(`${file}:${parts.length}`)); ) parts.push(part);
    const assembled = new File(parts, name, { type, lastModified });
    if (assembled.size !== size) {
      throw new Error(`Upload incomplete: ${name} has ${assembled.size} of ${size} bytes. Try again.`);
    }
    return assembled;
  });
}

/**
 * Handle command from CLI (via native host)
 * Executes the command and sends result back to host
 *
 * SECURITY: Most commands require a private window
 */
async function handleCliCommand(message) {
  const { id, command, params = {} } = message;

  console.log('[claudezilla] CLI command:', command, id);

  // Adopt a surviving window before any command touches claudezillaWindow
  // (no-op after the first call per background lifetime).
  await restoreWindowState();
  await restoreAttachedTabs();
  if (dropManagedPoolAttachments()) await persistAttachedTabs();

  const loadDeadline = Date.now() + Math.min(LOAD_TIMEOUT_MS, (params._timeout || Infinity) - LOAD_REPLY_MARGIN_MS);
  let releaseCreateWindow = null;
  let pageLoad = null;
  try {
    let result;

    switch (command) {
      case 'ping':
        result = { pong: true, timestamp: Date.now() };
        break;

      case 'setPrivateMode': {
        const { enabled } = params;
        if (typeof enabled !== 'boolean') throw new Error('enabled (boolean) is required');
        const current = await browser.storage.local.get('claudezilla');
        const settings = current.claudezilla || {};
        settings.privateMode = enabled;
        await browser.storage.local.set({ claudezilla: settings });
        result = { privateMode: enabled, message: enabled ? 'Private mode enabled (default). New windows will be incognito.' : 'Private mode disabled. New windows will use regular browsing with persistent cookies.' };
        break;
      }

      case 'version':
        result = {
          extension: browser.runtime.getManifest().version,
          browser: navigator.userAgent,
          features: ['devtools', 'network', 'console', 'evaluate', 'focusglow', 'tabgroups', 'security-hardened', 'orphan-cleanup', 'focus-loop', 'auto-retry', 'task-detection', 'expression-validation', 'windows-support', 'autonomous-install', 'attached-tabs', 'quit-browser'],
        };
        break;

      case 'navigate': {
        const { url, tabId: rawNavTabId, windowId, agentId } = params;
        const targetTabId = rawNavTabId ? Number(rawNavTabId) : null;
        if (!url) throw new Error('url is required');

        // SECURITY: Validate URL scheme (blocks javascript:, data:)
        validateUrlScheme(url);

        // An explicitly attached user tab bypasses the managed-pool lookup,
        // while managed tabs retain their ownership check.
        if (targetTabId) {
          const tabId = await resolveTargetTab(targetTabId, windowId, agentId, 'navigate');
          const tab = await navigateTab(tabId, url, loadDeadline);
          result = { tabId, url: tab.url, title: tab.title, navigated: true };
          break;
        }

        // No tabId: drive the session's current pool tab. This never creates a
        // window (getSession throws when none is tracked); windows are created
        // only by createWindow, which enforces the private-mode setting.
        const { tab: currentTab } = await getSession(windowId);
        // The session tab may belong to another agent: same rule as an explicit tabId.
        if (agentId) verifyTabOwnership(currentTab.id, agentId, 'navigate');
        const navigatedTab = await navigateTab(currentTab.id, url, loadDeadline);
        result = { tabId: currentTab.id, url: navigatedTab.url, title: navigatedTab.title, navigated: true };
        break;
      }

      case 'getActiveTab': {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        result = tab ? { tabId: tab.id, url: tab.url, title: tab.title } : null;
        break;
      }

      case 'getTabs': {
        // Return Claudezilla tabs with ownership info
        if (!claudezillaWindow) {
          result = { tabs: [], tabCount: 0, maxTabs: MAX_TABS, message: 'No Claudezilla window active' };
          break;
        }
        const tabsInfo = await Promise.all(
          claudezillaWindow.tabs.map(async (entry) => {
            try {
              const tab = await browser.tabs.get(entry.tabId);
              return {
                tabId: entry.tabId,
                url: tab.url,
                title: tab.title,
                active: tab.active,
                ownerId: entry.ownerId
              };
            } catch (e) {
              return { tabId: entry.tabId, ownerId: entry.ownerId, error: 'Tab not found' };
            }
          })
        );
        result = {
          windowId: claudezillaWindow.windowId,
          tabs: tabsInfo,
          tabCount: claudezillaWindow.tabs.length,
          maxTabs: MAX_TABS
        };
        break;
      }

      case 'listAllTabs': {
        const allTabs = await browser.tabs.query({});
        const poolTabIds = new Set((claudezillaWindow?.tabs || []).map((entry) => entry.tabId));
        result = {
          tabs: allTabs.map((tab) => ({
            tabId: tab.id,
            windowId: tab.windowId,
            url: redactSensitiveUrl(tab.url),
            title: tab.title,
            active: tab.active,
            pinned: tab.pinned,
            private: tab.incognito,
            pool: poolTabIds.has(tab.id),
            attached: isAttachedTab(tab.id)
          })),
          count: allTabs.length
        };
        break;
      }

      case 'attachTab': {
        const { tabId, agentId } = params;
        const tab = await attachExistingTab(tabId, agentId);
        result = {
          attached: true,
          tabId: tab.id,
          windowId: tab.windowId,
          url: tab.url,
          title: tab.title
        };
        break;
      }

      case 'detachTab': {
        const { tabId, agentId } = params;
        if (tabId === undefined || tabId === null) throw new Error('tabId is required');
        result = { detached: await detachExistingTab(tabId, agentId), tabId: Number(tabId) };
        break;
      }

      case 'createWindow': {
        // Single window mode: reuse existing window or create new one
        // Max 12 tabs - oldest tab closed when limit reached
        // Tab ownership: each tab tracks its creator agent for close permission
        const { url, agentId, private: requestedPrivate } = params;
        const ownerId = agentId || 'unknown';

        // SECURITY: Validate URL scheme (blocks javascript:, data:)
        if (url) {
          validateUrlScheme(url);
        }
        let tabId;
        let isNewWindow = false;
        let closedTabId = null;
        let privateFallback = false;

        const previousCreate = createWindowLock;
        createWindowLock = new Promise((resolve) => { releaseCreateWindow = resolve; });
        let lockTimer;
        await Promise.race([previousCreate, new Promise((resolve) => { lockTimer = setTimeout(resolve, CREATE_LOCK_TIMEOUT_MS); })]);
        clearTimeout(lockTimer);
        if (url && !url.startsWith('about:')) pageLoad = watchTabLoad(url, loadDeadline);

        if (claudezillaWindow) {
          // Window exists - verify it's still valid
          try {
            await browser.windows.get(claudezillaWindow.windowId);
          } catch (e) {
            // Window was closed - reset
            claudezillaWindow = null;
          }
        }

        if (claudezillaWindow) {
          // Mode mismatch check: only when agent explicitly requests a mode
          if (typeof requestedPrivate === 'boolean' && requestedPrivate !== claudezillaWindow.isPrivate) {
            throw {
              code: 'MODE_MISMATCH',
              message: `Requested ${requestedPrivate ? 'private' : 'non-private'} mode, but existing window is ${claudezillaWindow.isPrivate ? 'private' : 'non-private'}.`,
              currentMode: claudezillaWindow.isPrivate ? 'private' : 'normal',
              requestedMode: requestedPrivate ? 'private' : 'normal',
              hint: 'Close the existing window with firefox_close_window first, or omit the private parameter to use the current window.'
            };
          }

          // Reuse existing window - create new tab
          // If at max tabs, check reservations and try to evict ONLY OWN tabs
          if (claudezillaWindow.tabs.length >= MAX_TABS) {
            // Clean up expired reservations first
            const now = Date.now();
            for (const [agentId, reservation] of slotReservations.entries()) {
              if (now > reservation.expiresAt) {
                slotReservations.delete(agentId);
                console.log(`[claudezilla] Reservation expired for ${agentId.slice(0, 12)}...`);
              }
            }

            // Check if THIS agent has a valid reservation (they get priority)
            const myReservation = slotReservations.get(ownerId);
            if (myReservation && now <= myReservation.expiresAt) {
              // ATOMIC: Consume reservation BEFORE proceeding
              slotReservations.delete(ownerId);
              const expiresInMs = myReservation.expiresAt - now;
              console.log(`[claudezilla] Agent ${ownerId.slice(0, 12)}... claimed reserved slot (${expiresInMs}ms remaining)`);
              // Fall through to create tab - we'll temporarily exceed MAX_TABS by 1
              // but the waiting agent's slot was freed by closeTab/grantTabSpace
            } else {
              // No reservation - must evict own tab or fail
              // Find tabs owned by this agent
              const ownTabs = claudezillaWindow.tabs.filter(t => t.ownerId === ownerId);

              if (ownTabs.length > 0) {
                // Evict oldest of OUR OWN tabs only
                const oldestOwn = ownTabs[0]; // First = oldest
                const tabIndex = claudezillaWindow.tabs.findIndex(t => t.tabId === oldestOwn.tabId);
                if (tabIndex !== -1) {
                  claudezillaWindow.tabs.splice(tabIndex, 1);
                }
                closedTabId = oldestOwn.tabId;
                try {
                  await browser.tabs.remove(closedTabId);
                  console.log(`[claudezilla] Evicted own tab ${closedTabId} (max ${MAX_TABS} tabs)`);
                } catch (e) {
                  console.log('[claudezilla] Could not close own tab:', e.message);
                }
              } else {
                // Agent has NO tabs in pool - cannot evict others' tabs
                // Build owner breakdown for error message
                const ownerCounts = {};
                for (const t of claudezillaWindow.tabs) {
                  const shortId = t.ownerId ? t.ownerId.slice(0, 12) + '...' : 'unknown';
                  ownerCounts[shortId] = (ownerCounts[shortId] || 0) + 1;
                }
                const breakdown = Object.entries(ownerCounts)
                  .map(([id, count]) => `${id}: ${count}`)
                  .join(', ');

                // Check if there are active reservations blocking this agent
                const activeReservations = Array.from(slotReservations.entries())
                  .filter(([_, r]) => now <= r.expiresAt)
                  .map(([id, r]) => `${id.slice(0, 12)}... (${Math.round((r.expiresAt - now) / 1000)}s left)`);

                const unownedTabIds = claudezillaWindow.tabs
                  .filter(t => t.ownerId === 'unknown')
                  .map(t => t.tabId);

                throw {
                  code: 'POOL_FULL',
                  message: `Tab pool full (${MAX_TABS}/${MAX_TABS}). You have no tabs to evict.`,
                  tabPool: `${claudezillaWindow.tabs.length}/${MAX_TABS}`,
                  ownerBreakdown: breakdown,
                  activeReservations: activeReservations.length > 0 ? activeReservations : undefined,
                  unownedTabIds: unownedTabIds.length > 0 ? unownedTabIds : undefined,
                  hint: unownedTabIds.length > 0
                    ? 'Unowned tabs can be closed by any agent: call firefox_close_tab with one of unownedTabIds. Otherwise use firefox_request_tab_space to queue a slot request.'
                    : 'Use firefox_request_tab_space to queue a slot request. Agents with >4 tabs will be notified.'
                };
              }
            }
          }

          // Create new tab in existing window. In an ADOPTED window the
          // selected tab is the user's: never switch it away.
          const newTab = await browser.tabs.create({
            windowId: claudezillaWindow.windowId,
            url: url || 'about:blank',
            active: !claudezillaWindow.adopted
          });
          tabId = newTab.id;
          claudezillaWindow.tabs.push({ tabId, ownerId });
          activeTabId = tabId;

        } else {
          // No window tracked. Preferred mode: ADOPT the user's last-focused
          // normal window and open the agent tab there (still group-tagged and
          // owner-tracked), instead of spawning a separate Claudezilla window.
          // Toggle via the popup's "Reuse current window" setting (Window
          // section), backed by storage.local { adoptCurrentWindow: false }.
          isNewWindow = true;
          const usePrivate = typeof requestedPrivate === 'boolean' ? requestedPrivate : await isPrivateModeRequired();
          let win;
          let adoptedWindow = false;

          if (!usePrivate) {
            try {
              const adoptPref = await browser.storage.local.get('adoptCurrentWindow');
              if (adoptPref.adoptCurrentWindow !== false) {
                const lastFocused = await browser.windows.getLastFocused({ windowTypes: ['normal'] });
                if (lastFocused && !lastFocused.incognito) {
                  win = lastFocused;
                  adoptedWindow = true;
                  isNewWindow = false;
                }
              }
            } catch (e) {
              console.log('[claudezilla] Window adoption unavailable, creating window:', e.message);
            }
          }

          if (adoptedWindow) {
            const newTab = await browser.tabs.create({
              windowId: win.id,
              url: url || 'about:blank',
              active: false
            });
            tabId = newTab.id;
          } else {
            try {
              win = await browser.windows.create({
                incognito: usePrivate,
                focused: false,
                url: url || 'about:blank'
              });
            } catch (e) {
              // Auto-fallback: if private was requested but permission denied, retry non-private
              if (usePrivate && (e.message?.includes('incognito') || e.message?.includes('private') || e.message?.includes('permission'))) {
                privateFallback = true;
                console.log('[claudezilla] Private window failed, falling back to non-private:', e.message);
                win = await browser.windows.create({
                  incognito: false,
                  focused: false,
                  url: url || 'about:blank'
                });
              } else {
                throw e;
              }
            }
            tabId = win.tabs?.[0]?.id;
          }

          // Create tab group for visual distinction (Firefox 138+)
          let groupId = null;
          try {
            if (browser.tabs.group && tabId) {
              groupId = await browser.tabs.group({
                tabIds: [tabId],
                createProperties: { windowId: win.id }
              });
              if (browser.tabGroups?.update && groupId) {
                await browser.tabGroups.update(groupId, {
                  title: 'Claudezilla',
                  color: 'orange'
                });
              }
            }
          } catch (e) {
            console.log('[claudezilla] Tab groups not available:', e.message);
          }

          // Initialize window tracking with ownership and actual mode.
          // `adopted` windows belong to the USER: closeWindow must only ever
          // remove tracked tabs there, never the window itself.
          claudezillaWindow = {
            windowId: win.id,
            tabs: [{ tabId, ownerId }],
            createdAt: Date.now(),
            groupId,
            isPrivate: adoptedWindow ? false : win.incognito,
            adopted: adoptedWindow
          };
          activeTabId = tabId;
        }

        // Enable Claudezilla visuals on this tab
        if (tabId) {
          setTimeout(() => {
            browser.tabs.sendMessage(tabId, { action: 'enableClaudezillaVisuals' }).catch(() => {});
          }, 350);
        }

        result = {
          windowId: claudezillaWindow.windowId,
          tabId,
          ownerId,
          tabCount: claudezillaWindow.tabs.length,
          maxTabs: MAX_TABS,
          isNewWindow,
          isPrivate: claudezillaWindow.isPrivate,
          privateFallback,
          closedOldestTab: closedTabId,
          message: `Tab ${claudezillaWindow.tabs.length}/${MAX_TABS}${closedTabId ? ' (closed oldest)' : ''}`,
          modeWarning: privateFallback ? 'Private window unavailable (permission not granted in Firefox settings). Fell back to non-private mode. Browsing data will persist.' : undefined
        };
        // Save before the load wait: a reload during it must still find the window
        persistWindowState();
        // Other agents may create their tabs while this page loads
        releaseCreateWindow();
        await pageLoad?.wait(tabId);
        break;
      }

      case 'closeTab': {
        // Close a specific tab - use this to free up slots in the shared 12-tab pool
        // OWNERSHIP: Only the agent that created the tab can close it
        const { tabId: rawCloseTabId, agentId } = params;
        const closeTabId = Number(rawCloseTabId); // Normalize to Number (JSON may pass string)

        if (!rawCloseTabId) {
          throw new Error('tabId is required');
        }

        // SECURITY: Require agentId for ownership verification
        if (!agentId) {
          throw new Error('agentId is required for tab close operations');
        }

        // Attached USER tabs may be closed by the agent that attached them
        // (explicit user-delegated action, e.g. "close that tab for me").
        if (isAttachedTab(closeTabId)) {
          const att = attachedTabs.get(closeTabId);
          if (att.ownerId !== 'unknown' && att.ownerId !== agentId) {
            throw new Error(`OWNERSHIP: Attached tab ${closeTabId} was attached by ${shortAgentId(att.ownerId)}. You (${shortAgentId(agentId)}) cannot close it.`);
          }
          attachedTabs.delete(closeTabId);
          await persistAttachedTabs();
          await browser.tabs.remove(closeTabId);
          result = { closed: true, tabId: closeTabId, attached: true, message: 'Attached user tab closed.' };
          break;
        }

        if (!claudezillaWindow) {
          throw new Error('No Claudezilla window active');
        }

        const tabEntry = claudezillaWindow.tabs.find(t => t.tabId === closeTabId);
        if (!tabEntry) {
          const availableTabs = claudezillaWindow.tabs.map(t => t.tabId).join(', ');
          throw new Error(`Tab ${closeTabId} not found in Claudezilla window. Available tabs: ${availableTabs}`);
        }

        // SECURITY: Ownership check - agents can only close their own tabs
        // Note: 'unknown' ownership allows any agent to close (legacy tabs created without agentId)
        // This is intentional for backward compatibility, but new tabs always have agentId
        if (tabEntry.ownerId !== 'unknown' && tabEntry.ownerId !== agentId) {
          throw new Error(`OWNERSHIP: Tab ${closeTabId} was created by ${shortAgentId(tabEntry.ownerId)}. You (${shortAgentId(agentId)}) cannot close another agent's tab.`);
        }

        // Remove from tracking
        const tabIndex = claudezillaWindow.tabs.indexOf(tabEntry);
        claudezillaWindow.tabs.splice(tabIndex, 1);
        await browser.tabs.remove(closeTabId);

        // Update active tab if we closed it
        if (activeTabId === closeTabId) {
          const lastTab = claudezillaWindow.tabs[claudezillaWindow.tabs.length - 1];
          activeTabId = lastTab?.tabId || null;
        }

        // Check if any pending slot requests can now be fulfilled
        // If so, create a reservation for that agent so they can claim the slot
        const fulfilledRequest = pendingSlotRequests.shift();
        if (fulfilledRequest) {
          const now = Date.now();
          slotReservations.set(fulfilledRequest.agentId, {
            reservedAt: now,
            expiresAt: now + SLOT_RESERVATION_TTL_MS
          });
          console.log(`[claudezilla] Reserved slot for ${fulfilledRequest.agentId.slice(0, 12)}... (30s TTL)`);
        }

        result = {
          closed: true,
          tabId: closeTabId,
          tabCount: claudezillaWindow.tabs.length,
          maxTabs: MAX_TABS,
          message: `Tab closed. ${claudezillaWindow.tabs.length}/${MAX_TABS} tabs remaining.`,
          slotFreed: fulfilledRequest ? fulfilledRequest.agentId : null,
          reservationCreated: fulfilledRequest ? true : false
        };
        break;
      }

      case 'requestTabSpace': {
        // Blocked agent requests tab space from agents with >4 tabs
        const { agentId } = params;

        if (!agentId) {
          throw new Error('agentId is required');
        }

        // Check if agent already has a pending request
        const existingRequest = pendingSlotRequests.find(r => r.agentId === agentId);
        if (existingRequest) {
          result = {
            queued: true,
            position: pendingSlotRequests.indexOf(existingRequest) + 1,
            message: 'Already in queue for tab space'
          };
          break;
        }

        // Find agents with >4 tabs who could grant space
        const ownerCounts = {};
        if (claudezillaWindow) {
          for (const t of claudezillaWindow.tabs) {
            const owner = t.ownerId || 'unknown';
            ownerCounts[owner] = (ownerCounts[owner] || 0) + 1;
          }
        }
        const tabHeavyAgents = Object.entries(ownerCounts)
          .filter(([_, count]) => count > 4)
          .map(([id, count]) => ({ agentId: id.slice(0, 20) + '...', tabCount: count }));

        // Add to pending queue
        pendingSlotRequests.push({ agentId, requestedAt: Date.now() });

        result = {
          queued: true,
          position: pendingSlotRequests.length,
          tabHeavyAgents,
          message: tabHeavyAgents.length > 0
            ? `Request queued. ${tabHeavyAgents.length} agent(s) with >4 tabs notified.`
            : 'Request queued. No tab-heavy agents currently.'
        };
        break;
      }

      case 'grantTabSpace': {
        // Agent voluntarily releases their oldest tab to help a waiting agent
        const { agentId } = params;

        if (!agentId) {
          throw new Error('agentId is required');
        }

        if (!claudezillaWindow) {
          throw new Error('No Claudezilla window active');
        }

        // Find this agent's tabs
        const ownTabs = claudezillaWindow.tabs.filter(t => t.ownerId === agentId);

        if (ownTabs.length === 0) {
          throw new Error('You have no tabs to release');
        }

        if (ownTabs.length <= 2) {
          throw new Error(`You only have ${ownTabs.length} tab(s). Keep at least 2 before granting space to others.`);
        }

        // Check if anyone is waiting
        if (pendingSlotRequests.length === 0) {
          result = {
            granted: false,
            message: 'No agents waiting for tab space. Your tabs are safe.'
          };
          break;
        }

        // Release oldest tab
        const oldestOwn = ownTabs[0];
        const tabIndex = claudezillaWindow.tabs.findIndex(t => t.tabId === oldestOwn.tabId);
        if (tabIndex !== -1) {
          claudezillaWindow.tabs.splice(tabIndex, 1);
        }

        try {
          await browser.tabs.remove(oldestOwn.tabId);
        } catch (e) {
          console.log('[claudezilla] Could not close tab:', e.message);
        }

        // Create reservation for waiting agent so they can claim the slot
        const grantedTo = pendingSlotRequests.shift();
        const now = Date.now();
        slotReservations.set(grantedTo.agentId, {
          reservedAt: now,
          expiresAt: now + SLOT_RESERVATION_TTL_MS
        });
        console.log(`[claudezilla] Reserved slot for ${grantedTo.agentId.slice(0, 12)}... via grantTabSpace (30s TTL)`);

        result = {
          granted: true,
          closedTabId: oldestOwn.tabId,
          grantedTo: grantedTo.agentId.slice(0, 20) + '...',
          tabCount: claudezillaWindow.tabs.length,
          maxTabs: MAX_TABS,
          pendingRequests: pendingSlotRequests.length,
          reservationCreated: true,
          message: `Released tab ${oldestOwn.tabId}. Slot granted to waiting agent.`
        };
        break;
      }

      case 'getSlotRequests': {
        // Check pending slot requests, reservations, and your tab count
        const { agentId } = params;

        const ownTabCount = claudezillaWindow
          ? claudezillaWindow.tabs.filter(t => t.ownerId === agentId).length
          : 0;

        // Check if this agent has a reservation
        const now = Date.now();
        const myReservation = slotReservations.get(agentId);
        const hasValidReservation = myReservation && now <= myReservation.expiresAt;

        // List active reservations
        const activeReservations = Array.from(slotReservations.entries())
          .filter(([_, r]) => now <= r.expiresAt)
          .map(([id, r]) => ({
            agentId: id.slice(0, 20) + '...',
            expiresInMs: r.expiresAt - now
          }));

        result = {
          pendingRequests: pendingSlotRequests.map(r => ({
            agentId: r.agentId.slice(0, 20) + '...',
            waitingMs: Date.now() - r.requestedAt
          })),
          activeReservations,
          yourTabCount: ownTabCount,
          youHaveReservation: hasValidReservation,
          reservationExpiresInMs: hasValidReservation ? myReservation.expiresAt - now : null,
          shouldGrant: ownTabCount > 4 && pendingSlotRequests.length > 0,
          hint: hasValidReservation
            ? 'You have a reserved slot! Call createWindow now to claim it.'
            : ownTabCount > 4 && pendingSlotRequests.length > 0
              ? 'You have >4 tabs and agents are waiting. Consider using grantTabSpace.'
              : null
        };
        break;
      }

      case 'cleanupOrphanedTabs': {
        // Close all tabs owned by a specific agent (for orphaned agent cleanup)
        // Called by MCP server when an agent hasn't been seen in >10 minutes (or CLAUDEZILLA_AGENT_TIMEOUT_MS)
        const { agentId } = params;

        if (!agentId) {
          throw new Error('agentId is required');
        }

        if (!claudezillaWindow) {
          result = { tabsClosed: 0, message: 'No Claudezilla window active' };
          break;
        }

        // Find all tabs owned by this agent
        const orphanedTabs = claudezillaWindow.tabs.filter(t => t.ownerId === agentId);

        if (orphanedTabs.length === 0) {
          result = { tabsClosed: 0, message: `No tabs found for agent ${agentId}` };
          break;
        }

        // Close all tabs owned by this agent
        const closedTabIds = [];
        for (const tabEntry of orphanedTabs) {
          try {
            await browser.tabs.remove(tabEntry.tabId);
            closedTabIds.push(tabEntry.tabId);

            // Remove from tracking
            const tabIndex = claudezillaWindow.tabs.indexOf(tabEntry);
            if (tabIndex !== -1) {
              claudezillaWindow.tabs.splice(tabIndex, 1);
            }

            console.log(`[claudezilla] Closed orphaned tab ${tabEntry.tabId} from agent ${agentId}`);
          } catch (e) {
            console.log(`[claudezilla] Could not close orphaned tab ${tabEntry.tabId}:`, e.message);
          }
        }

        // Update active tab if we closed it
        if (closedTabIds.includes(activeTabId)) {
          const lastTab = claudezillaWindow.tabs[claudezillaWindow.tabs.length - 1];
          activeTabId = lastTab?.tabId || null;
        }

        result = {
          tabsClosed: closedTabIds.length,
          closedTabIds,
          agentId: agentId.slice(0, 20) + '...',
          tabCount: claudezillaWindow.tabs.length,
          maxTabs: MAX_TABS,
          message: `Cleaned up ${closedTabIds.length} orphaned tab(s) from agent ${agentId.slice(0, 20)}...`
        };
        break;
      }

      case 'goodbye': {
        // Agent session is ending gracefully - clean up all tabs owned by this agent
        // Called by MCP server on SIGINT/SIGTERM/SIGHUP or beforeExit
        const { agentId } = params;

        if (!agentId) {
          throw new Error('agentId is required');
        }

        console.log(`[claudezilla] Goodbye from agent ${agentId.slice(0, 12)}... (session ending)`);

        if (!claudezillaWindow) {
          result = { tabsClosed: 0, message: 'No Claudezilla window active' };
          break;
        }

        // Find all tabs owned by this agent
        const agentTabs = claudezillaWindow.tabs.filter(t => t.ownerId === agentId);

        if (agentTabs.length === 0) {
          result = { tabsClosed: 0, message: 'Agent had no tabs to clean up' };
          break;
        }

        // Close all tabs owned by this agent
        const closedTabIds = [];
        for (const tabEntry of agentTabs) {
          try {
            await browser.tabs.remove(tabEntry.tabId);
            closedTabIds.push(tabEntry.tabId);

            // Remove from tracking
            const tabIndex = claudezillaWindow.tabs.indexOf(tabEntry);
            if (tabIndex !== -1) {
              claudezillaWindow.tabs.splice(tabIndex, 1);
            }

            console.log(`[claudezilla] Closed tab ${tabEntry.tabId} (agent session ended)`);
          } catch (e) {
            console.log(`[claudezilla] Could not close tab ${tabEntry.tabId}:`, e.message);
          }
        }

        // Update active tab if we closed it
        if (closedTabIds.includes(activeTabId)) {
          const lastTab = claudezillaWindow.tabs[claudezillaWindow.tabs.length - 1];
          activeTabId = lastTab?.tabId || null;
        }

        // Also clean up any reservations for this agent
        slotReservations.delete(agentId);

        // Remove from pending slot requests
        const pendingIndex = pendingSlotRequests.findIndex(r => r.agentId === agentId);
        if (pendingIndex !== -1) {
          pendingSlotRequests.splice(pendingIndex, 1);
        }

        result = {
          tabsClosed: closedTabIds.length,
          closedTabIds,
          agentId: agentId.slice(0, 12) + '...',
          tabCount: claudezillaWindow.tabs.length,
          maxTabs: MAX_TABS,
          message: `Session ended. Closed ${closedTabIds.length} tab(s).`
        };
        break;
      }

      case 'closeWindow': {
        // Close the entire Claudezilla window - WARNING: affects all agents
        const { agentId } = params;

        if (!claudezillaWindow) {
          throw new Error('No Claudezilla window to close');
        }

        // SECURITY: Refuse while two or more agents have tabs open. This also
        // holds for a socket client that sends no agent ID.
        const tabOwners = new Set(claudezillaWindow.tabs.map(t => t.ownerId).filter(o => o !== 'unknown'));

        if (tabOwners.size > 1) {
          const otherOwners = [...tabOwners].filter(o => o !== agentId);
          throw new Error(`OWNERSHIP: Cannot close window - other agents have tabs open: ${otherOwners.map(shortAgentId).join(', ')}. Use firefox_close_tab to close your own tabs.`);
        }

        const winId = claudezillaWindow.windowId;
        const tabCount = claudezillaWindow.tabs.length;

        if (claudezillaWindow.adopted) {
          // Adopted window belongs to the USER — close only the tracked
          // agent tabs, never the window itself.
          const trackedTabIds = claudezillaWindow.tabs.map(t => t.tabId);
          claudezillaWindow = null;
          activeTabId = null;
          for (const id of trackedTabIds) {
            try { await browser.tabs.remove(id); } catch (e) {}
          }
          result = { closed: true, windowId: winId, tabsClosed: tabCount, adopted: true, message: 'Adopted user window preserved; only Claudezilla tabs were closed.' };
          break;
        }

        claudezillaWindow = null;
        activeTabId = null;
        await browser.windows.remove(winId);
        result = { closed: true, windowId: winId, tabsClosed: tabCount };
        break;
      }

      case 'quitBrowser': {
        // Clean quit: closing the last window makes Firefox write its session
        // store and cache index, which a signal does not. The Claudezilla
        // window goes last, so it is the one restored on the next start.
        const windows = await browser.windows.getAll();
        if (windows.length === 0) throw new Error('No windows to close');
        const ids = windows.map(w => w.id);
        const keepId = claudezillaWindow?.windowId;
        const keep = ids.includes(keepId);
        const order = keep ? [...ids.filter(id => id !== keepId), keepId] : ids;
        // The pause only matters when there are other windows to file as
        // closed and a tracked window that should be the one restored.
        const settleBeforeLast = keep && order.length > 1;
        // Nothing below runs before this handler has returned and the reply
        // has been posted: the extension dies with the last window.
        setTimeout(async () => {
          for (const [i, id] of order.entries()) {
            if (settleBeforeLast && i === order.length - 1) {
              await new Promise(r => setTimeout(r, QUIT_SESSION_STORE_SETTLE_MS));
            }
            // A window closed by someone else in the meantime is not an error.
            await browser.windows.remove(id).catch(() => {});
          }
        }, QUIT_REPLY_GRACE_MS);
        result = { quitting: true, windows: order.length };
        break;
      }

      case 'getWindows': {
        const windows = await browser.windows.getAll({ populate: true });
        result = windows.map(w => ({
          windowId: w.id,
          private: w.incognito,
          focused: w.focused,
          tabCount: w.tabs?.length || 0,
        }));
        break;
      }

      case 'resizeWindow': {
        const { windowId, width, height, left, top } = params;
        // Get current window if no windowId specified
        let targetWindowId = windowId;
        if (!targetWindowId) {
          const { tab } = await getSession();
          targetWindowId = tab.windowId;
        }
        const updateInfo = {};
        if (width !== undefined) updateInfo.width = width;
        if (height !== undefined) updateInfo.height = height;
        if (left !== undefined) updateInfo.left = left;
        if (top !== undefined) updateInfo.top = top;
        const win = await browser.windows.update(targetWindowId, updateInfo);
        result = {
          windowId: win.id,
          width: win.width,
          height: win.height,
          left: win.left,
          top: win.top,
        };
        break;
      }

      case 'setViewport': {
        // Device viewport presets (content area, not window chrome)
        const DEVICES = {
          // Phones
          'iphone-se': { width: 375, height: 667, ua: 'mobile' },
          'iphone-14': { width: 390, height: 844, ua: 'mobile' },
          'iphone-14-pro-max': { width: 430, height: 932, ua: 'mobile' },
          'pixel-7': { width: 412, height: 915, ua: 'mobile' },
          'galaxy-s23': { width: 360, height: 780, ua: 'mobile' },
          // Tablets
          'ipad-mini': { width: 768, height: 1024, ua: 'tablet' },
          'ipad-pro-11': { width: 834, height: 1194, ua: 'tablet' },
          'ipad-pro-12': { width: 1024, height: 1366, ua: 'tablet' },
          // Desktop
          'laptop': { width: 1366, height: 768, ua: 'desktop' },
          'desktop': { width: 1920, height: 1080, ua: 'desktop' },
        };

        const { windowId, device, width, height } = params;
        const session = await getSession(windowId);

        let viewportWidth, viewportHeight, deviceType;

        if (device && DEVICES[device]) {
          viewportWidth = DEVICES[device].width;
          viewportHeight = DEVICES[device].height;
          deviceType = DEVICES[device].ua;
        } else if (width && height) {
          viewportWidth = width;
          viewportHeight = height;
          deviceType = width < 768 ? 'mobile' : width < 1024 ? 'tablet' : 'desktop';
        } else {
          throw new Error(`Specify device preset or width/height. Available: ${Object.keys(DEVICES).join(', ')}`);
        }

        // Add ~80px for browser chrome (toolbar, etc)
        const chromeHeight = 80;
        const win = await browser.windows.update(session.windowId, {
          width: viewportWidth,
          height: viewportHeight + chromeHeight,
        });

        result = {
          device: device || 'custom',
          viewport: { width: viewportWidth, height: viewportHeight },
          window: { width: win.width, height: win.height },
          type: deviceType,
          availableDevices: Object.keys(DEVICES),
        };
        break;
      }

      case 'getContent': {
        const { windowId, tabId: targetTab, agentId, ...contentParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'read content from');
        const response = await executeInTab(tabId, 'getContent', contentParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'click': {
        const { windowId, tabId: targetTab, agentId, ...clickParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'click in');
        const response = await executeInTab(tabId, 'click', clickParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'type': {
        const { windowId, tabId: targetTab, agentId, ...typeParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'type in');
        const response = await executeInTab(tabId, 'type', typeParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'uploadChunk':
        result = addUploadChunk(params);
        break;

      case 'uploadFile': {
        const { windowId, tabId: targetTab, agentId, uploadId, files, ...uploadParams } = params;
        const uploaded = takeUpload(uploadId, agentId, files);
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'upload files in');
        const response = await executeInTab(tabId, 'uploadFile', { ...uploadParams, files: uploaded });
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'screenshot': {
        // MUTEX: Serialize all screenshot requests to prevent tab-switching collisions
        // (captureVisibleTab only works on visible tab)
        // Get user's compression preference
        const stored = await browser.storage.local.get('claudezilla');
        const settings = { compressImages: true, ...(stored.claudezilla || {}) };
        const defaultFormat = settings.compressImages ? 'jpeg' : 'png';

        const {
          windowId,
          tabId: rawRequestedTabId,
          agentId,
          quality = 60,
          format = defaultFormat,
          // Page readiness options
          maxWait = 10000,
          waitForImages = true,
          skipReadiness = false
        } = params;
        // Longest image side in px; vision models downscale beyond ~1568 px.
        const maxEdge = Math.min(2576, Math.max(320, Math.round(Number(params.maxEdge) || 1568)));
        const requestedTabId = rawRequestedTabId ? Number(rawRequestedTabId) : null; // Normalize to Number

        const resolvedRequestedTabId = requestedTabId
          ? await resolveTargetTab(requestedTabId, windowId, agentId, 'screenshot')
          : null;

        // Generate unique request ID for this screenshot to track through mutex
        const screenshotRequestId = `ss_${Date.now()}_${Math.random().toString(36).slice(2)}`;

        // MUTEX_BUSY check: If another agent has held the mutex too long, return busy
        if (screenshotMutexHolder && screenshotMutexHolder.agentId !== agentId) {
          const heldFor = Date.now() - screenshotMutexHolder.acquiredAt;
          if (heldFor > MUTEX_BUSY_THRESHOLD_MS) {
            const tabCount = claudezillaWindow?.tabs?.length || 0;
            throw {
              code: 'MUTEX_BUSY',
              message: `Screenshot mutex held by another agent`,
              holder: screenshotMutexHolder.agentId.slice(0, 20) + '...', // Truncate for privacy
              heldForMs: heldFor,
              retryAfterMs: 2000,
              tabPool: `${tabCount}/${MAX_TABS}`,
              hint: 'Another agent is capturing. Use getPageState (no mutex) or retry after delay.'
            };
          }
        }

        // Reserve the mutex synchronously *before* chaining the lock. Without
        // this, two near-simultaneous requests can both see
        // `screenshotMutexHolder === null` on the MUTEX_BUSY check above
        // because the inner `.then` callback that sets the holder doesn't run
        // until a microtask later. acquiredAt gets refreshed when the body
        // actually starts executing, so MUTEX_BUSY heldFor remains accurate.
        screenshotMutexHolder = { agentId, acquiredAt: Date.now(), requestId: screenshotRequestId };

        const screenshotPromise = screenshotLock.then(async () => {
          // Refresh acquiredAt to reflect when the capture actually begins,
          // not when it was queued.
          screenshotMutexHolder = { agentId, acquiredAt: Date.now(), requestId: screenshotRequestId };

          try {
            let session = null;
            let screenshotReadiness = null;
            let selectedTabId = null;
            const targetTabId = resolvedRequestedTabId || activeTabId;
            const attachedCapture = isAttachedTab(targetTabId);

            if (!attachedCapture) {
              session = await getSession(windowId);
              const tabIds = claudezillaWindow?.tabs.map(t => t.tabId) || [];
              if (resolvedRequestedTabId && !tabIds.includes(resolvedRequestedTabId)) {
                throw new Error(`Tab ${resolvedRequestedTabId} not found in Claudezilla window. Available tabs: ${tabIds.join(', ')}`);
              }

              // The browser's SELECTED tab in the session window — not
              // Claudezilla's own `activeTabId`. In an adopted (user) window
              // the two differ: the agent's tab is created inactive so the
              // user's selection is never taken over, so `activeTabId` can
              // name a tab the browser is not showing.
              const [selectedTab] = await browser.tabs.query({ active: true, windowId: session.windowId });
              selectedTabId = selectedTab?.id ?? null;

              if (targetTabId && targetTabId !== selectedTabId) {
                // The requested tab is not the visible one. Capture that tab
                // directly (Firefox can capture a background tab) instead of
                // switching the user's selection and capturing the window.
                if (!skipReadiness) {
                  screenshotReadiness = await waitForPageReady(targetTabId, {
                    maxWait,
                    requireVisualIdle: waitForImages
                  });
                }

                // The captured tab becomes the agent's current tab, so a
                // later command without an explicit tabId targets it.
                activeTabId = targetTabId;
              } else if (!skipReadiness) {
                screenshotReadiness = await waitForPageReady(targetTabId, {
                  maxWait: Math.min(maxWait, 2000),
                  requireVisualIdle: waitForImages
                });
              }
            } else if (!skipReadiness) {
              // Firefox captureTab works on a background tab without changing
              // the user's selected tab or focused window.
              screenshotReadiness = await waitForPageReady(targetTabId, {
                maxWait,
                requireVisualIdle: waitForImages
              });
            }

            // Size the image for vision models, which downscale anything whose
            // long edge exceeds ~1568 px: capture at that size in one step.
            const captureFormat = format === 'png' ? 'png' : 'jpeg';
            const viewportResp = await executeInTab(targetTabId, 'getViewport', {});
            const reportedViewport = viewportResp?.success ? viewportResp.result : null;
            const finiteNumber = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
            let vw = finiteNumber(reportedViewport?.width, 0);
            let vh = finiteNumber(reportedViewport?.height, 0);
            if (!(vw > 0 && vh > 0)) {
              const tabInfo = await browser.tabs.get(targetTabId);
              vw = tabInfo.width ?? 1280;
              vh = tabInfo.height ?? 800;
            }
            const dpr = finiteNumber(reportedViewport?.dpr, 1) > 0 ? finiteNumber(reportedViewport?.dpr, 1) : 1;
            const scrollX = finiteNumber(reportedViewport?.scrollX, 0);
            const scrollY = finiteNumber(reportedViewport?.scrollY, 0);

            // The capture box in CSS px: the requested region, else the viewport.
            let region = null;
            if (params.region !== undefined && params.region !== null) {
              const { x, y, width, height } = params.region;
              if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) {
                throw new Error('region requires numeric x, y, width and height');
              }
              if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > vw || y + height > vh) {
                throw new Error(`region must lie within the viewport (${vw}x${vh} CSS px)`);
              }
              region = { x, y, width, height };
            }
            const boxW = region ? region.width : vw;
            const boxH = region ? region.height : vh;
            const cssScale = Math.min(dpr, maxEdge / Math.max(boxW, boxH));

            const captureOpts = { format: captureFormat, scale: cssScale };
            if (captureFormat === 'jpeg') {
              captureOpts.quality = Math.min(100, Math.max(1, quality));
            }
            if (region) {
              // ImageDetails.rect is relative to the document, not the viewport.
              captureOpts.rect = { x: region.x + scrollX, y: region.y + scrollY, width: region.width, height: region.height };
            }
            // Hide watermark during capture (opacity:0 covers character + glow)
            await executeInTab(targetTabId, 'hideWatermark', {});

            // Annotate elements if requested
            let annotationLabels = null;
            if (params.annotate) {
              const annResp = await executeInTab(targetTabId, 'annotateElements', { maxElements: 30, cssScale });
              if (annResp.success) annotationLabels = annResp.result.labels;
            }

            // captureTab, not captureVisibleTab: another agent's command (or
            // the user) may select a different tab while this one settles.
            const rawDataUrl = await browser.tabs.captureTab(targetTabId, captureOpts);

            // Restore watermark and remove annotations after capture
            await executeInTab(targetTabId, 'showWatermark', {});
            if (params.annotate) {
              await executeInTab(targetTabId, 'removeAnnotations', {});
            }

            // Report the image geometry so callers can map image pixels back to
            // the page: CSS px = image px / cssScale.
            return {
              tabId: targetTabId,
              format: captureFormat,
              quality,
              width: Math.round(boxW * cssScale),
              height: Math.round(boxH * cssScale),
              cssScale: Number(cssScale.toFixed(4)),
              viewport: { width: vw, height: vh, dpr },
              ...(region ? { region } : {}),
              readiness: screenshotReadiness ? {
                waitMs: screenshotReadiness.totalWaitMs,
                timedOut: screenshotReadiness.timedOut,
                timeline: screenshotReadiness.timeline
              } : { waitMs: 0, timedOut: false, timeline: [] },
              ...(annotationLabels ? { labels: annotationLabels } : {}),
              dataUrl: rawDataUrl,
            };
          } finally {
            // Release mutex
            screenshotMutexHolder = null;
          }
        });

        // Chain this request to the lock. Swallow the error on the LOCK copy so a
        // failed screenshot does not leave screenshotLock permanently rejected —
        // otherwise every subsequent `.then` skips its body and replays the old
        // error ("Tab session lost") forever. The real error still reaches the
        // caller via `await screenshotPromise` below.
        screenshotLock = screenshotPromise.catch((err) => {
          console.error('[claudezilla] Screenshot chain error:', err);
        });
        result = await screenshotPromise;
        break;
      }

      // ===== DEVTOOLS COMMANDS =====
      // All commands accept optional tabId to target specific tabs (background tabs work fine)

      case 'getConsoleLogs': {
        const { windowId, tabId: targetTab, agentId, ...consoleParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'read console from');
        const response = await executeInTab(tabId, 'getConsoleLogs', consoleParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'getNetworkRequests': {
        const { windowId, tabId: targetTab, agentId, ...networkParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'read network from');
        result = { tabId, ...getNetworkRequests({ ...networkParams, tabId }) };
        break;
      }

      case 'scroll': {
        const { windowId, tabId: targetTab, agentId, ...scrollParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'scroll in');
        const isActiveTab = (await browser.tabs.get(tabId)).active;
        const response = await executeInTab(tabId, 'scroll', scrollParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        if (!isActiveTab) {
          result.backgroundTab = true;
          result.hint = 'Scroll has no effect on background tabs. Switch tab to active first.';
        }
        break;
      }

      case 'waitFor': {
        const { windowId, tabId: targetTab, agentId, ...waitParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'wait in');
        const response = await executeInTab(tabId, 'waitFor', waitParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'evaluate': {
        const { windowId, tabId: targetTab, agentId, ...evalParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'evaluate in');
        const response = await executeInTab(tabId, 'evaluate', evalParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'getElementInfo': {
        const { windowId, tabId: targetTab, agentId, ...elementParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'inspect element in');
        const response = await executeInTab(tabId, 'getElementInfo', elementParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'getPageState': {
        const { windowId, tabId: targetTab, agentId, ...pageStateParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'read page state from');
        const response = await executeInTab(tabId, 'getPageState', pageStateParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'getAccessibilitySnapshot': {
        const { windowId, tabId: targetTab, agentId, ...a11yParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'read accessibility from');
        const response = await executeInTab(tabId, 'getAccessibilitySnapshot', a11yParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'find': {
        const { windowId, tabId: targetTab, agentId, ...findParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'search');
        const response = await executeInTab(tabId, 'find', findParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'pressKey': {
        const { windowId, tabId: targetTab, agentId, ...keyParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'send keys to');
        const response = await executeInTab(tabId, 'pressKey', keyParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'handleConsent': {
        const { windowId, tabId: targetTab, agentId, ...consentParams } = params;
        const tabId = await resolveTargetTab(targetTab, windowId, agentId, 'handle consent in');
        if (!targetTab && agentId) verifyTabOwnership(tabId, agentId, 'handle consent in');
        const response = await executeInTab(tabId, 'handleConsent', consentParams);
        if (!response.success) {
          throw new Error(response.error);
        }
        result = { tabId, ...response.result };
        break;
      }

      case 'getWindowMode': {
        const canPrivate = await canRunInPrivateWindows();
        result = {
          privateWindowsAvailable: canPrivate,
          currentWindowMode: claudezillaWindow ? (claudezillaWindow.isPrivate ? 'private' : 'normal') : null,
          windowExists: !!claudezillaWindow,
        };
        break;
      }

      default:
        throw new Error(`Unknown command: ${command}`);
    }

    // Persist window/tab state after every successful command — cheap, and
    // guarantees the next background restart can adopt instead of duplicate.
    persistWindowState();

    // Send result back to host
    port.postMessage({ id, success: true, result });
  } catch (error) {
    // Evictions/closes may have mutated state before the throw — persist anyway.
    persistWindowState();
    // The error text can quote the page (title, URL, typed text). The caller gets it below.
    console.error('[claudezilla] CLI command failed:', command, id);
    if (DEBUG_LOG_HOST_MESSAGES) console.error(error);
    // Structured errors (like MUTEX_BUSY) pass through with full details
    if (error && error.code) {
      port.postMessage({ id, success: false, error: error.message, details: error });
    } else {
      port.postMessage({ id, success: false, error: error.message || String(error) });
    }
  } finally {
    releaseCreateWindow?.();
    pageLoad?.stop();
  }
}

// SECURITY: a content script runs next to untrusted page content, so it may
// only ask for the popup. The popup has no sender.tab. The welcome page has
// one, but Firefox reports its own address, which no content script can have.
const CONTENT_SCRIPT_ACTIONS = new Set(['openPopup']);
const EXTENSION_PAGE_ACTIONS = new Set(['checkHelper', 'getLoopState', 'stopLoop']);
const EXTENSION_ORIGIN = browser.runtime.getURL('');

/**
 * Handle messages from content scripts, the popup and the welcome page
 * Firefox requires returning a Promise for async responses
 */
browser.runtime.onMessage.addListener((message, sender) => {
  const { action } = message;

  const fromExtensionPage = !sender.tab || !!sender.url?.startsWith(EXTENSION_ORIGIN);

  if (DEBUG_LOG_HOST_MESSAGES) console.log('[claudezilla] Message from', sender.tab ? `tab ${sender.tab.id}` : 'popup', ':', message);

  if (!(fromExtensionPage ? EXTENSION_PAGE_ACTIONS : CONTENT_SCRIPT_ACTIONS).has(action)) {
    return Promise.resolve({ success: false, error: `Action not allowed: ${action}` });
  }

  // Return a Promise for Firefox
  return (async () => {
    try {
      let result;

      switch (action) {
        case 'checkHelper':
          result = await checkHelper();
          break;

        // Loop/concentration commands - forward to native host
        case 'getLoopState':
          result = await sendToHost('getLoopState');
          break;

        case 'stopLoop':
          result = await sendToHost('stopLoop', { sessionId: message.params?.sessionId });
          break;

        case 'openPopup':
          // Open extension popup when watermark is clicked
          // Firefox 57+ supports browserAction.openPopup()
          try {
            await browser.browserAction.openPopup();
            result = { opened: true };
          } catch (e) {
            // Fallback: just acknowledge - popup can only be opened by user click on toolbar icon
            console.log('[claudezilla] openPopup not available:', e.message);
            result = { opened: false, reason: 'openPopup not supported in this context' };
          }
          break;
      }

      return { success: true, result };
    } catch (error) {
      console.error('[claudezilla] Action error:', error);
      return { success: false, error: error.message };
    }
  })();
});

// Clean up when Claudezilla window is closed
browser.windows.onRemoved.addListener((windowId) => {
  if (claudezillaWindow && claudezillaWindow.windowId === windowId) {
    console.log('[claudezilla] Window closed');
    claudezillaWindow = null;
    activeTabId = null;
    persistWindowState();
  }
});

// Track when tabs are closed (keep tabs array in sync)
browser.tabs.onRemoved.addListener((tabId, removeInfo) => {
  if (attachedTabs.delete(tabId)) persistAttachedTabs().catch(() => {});
  if (claudezillaWindow) {
    const tabIndex = claudezillaWindow.tabs.findIndex(t => t.tabId === tabId);
    if (tabIndex > -1) {
      claudezillaWindow.tabs.splice(tabIndex, 1);
      console.log(`[claudezilla] Tab ${tabId} closed. ${claudezillaWindow.tabs.length}/${MAX_TABS} tabs remaining.`);
    }
    if (activeTabId === tabId) {
      const lastTab = claudezillaWindow.tabs[claudezillaWindow.tabs.length - 1];
      activeTabId = lastTab?.tabId || null;
    }
    persistWindowState();
  }
});

// Re-enable visuals when a Claudezilla tab navigates to a new page
browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Only act when page has finished loading
  if (changeInfo.status !== 'complete') return;

  // Check if this tab belongs to Claudezilla
  if (claudezillaWindow && claudezillaWindow.tabs.some(t => t.tabId === tabId)) {
    // Re-enable visuals on this tab (content script was re-injected)
    setTimeout(() => {
      browser.tabs.sendMessage(tabId, { action: 'enableClaudezillaVisuals' }).catch(() => {});
    }, 100);
  }
});

// Track active tab changes within Claudezilla window
browser.tabs.onActivated.addListener((activeInfo) => {
  if (claudezillaWindow && activeInfo.windowId === claudezillaWindow.windowId) {
    if (claudezillaWindow.tabs.some(t => t.tabId === activeInfo.tabId)) {
      activeTabId = activeInfo.tabId;
    }
  }
});

/**
 * Open the welcome page after the first install. This is the only place that
 * opens it unasked. Loading a temporary add-on again also reports `install`,
 * so the stored flag keeps it to one time.
 */
browser.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== 'install') return;
  const { welcomePageSeen } = await browser.storage.local.get('welcomePageSeen');
  if (welcomePageSeen) return;
  await browser.storage.local.set({ welcomePageSeen: true });
  const url = browser.runtime.getURL('welcome.html');
  // Without private-window access there may be no window to add a tab to
  await browser.tabs.create({ url }).catch(() => browser.windows.create({ url }));
});

// Connect on startup
connect();

// NOTE: browserAction.onClicked never fires when default_popup is set.
// Auto-reconnect is handled in the runtime.onMessage listener instead.

console.log('[claudezilla] Background script loaded');
