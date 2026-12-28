/**
 * Claudezilla Popup Script
 * v0.6.1 - Consent automation, lazy tool loading, Linux support
 */

// Elements
const statusIndicator = document.getElementById('statusIndicator');
const statusText = document.getElementById('statusText');
const infoDiv = document.getElementById('info');
const errorDiv = document.getElementById('error');
const showWatermarkCheckbox = document.getElementById('showWatermark');
const showFocusglowCheckbox = document.getElementById('showFocusglow');
const compressImagesCheckbox = document.getElementById('compressImages');
const allowEvaluateCheckbox = document.getElementById('allowEvaluate');
const adoptCurrentWindowCheckbox = document.getElementById('adoptCurrentWindow');

// Helper notice elements
const helperPanel = document.getElementById('helperPanel');
const helperMessage = document.getElementById('helperMessage');
const commandRow = document.getElementById('commandRow');
const retryBtn = document.getElementById('retryBtn');
const helperDetail = document.getElementById('helperDetail');

// Loop elements
const loopSection = document.getElementById('loopSection');
const loopIterationText = document.getElementById('loopIterationText');
const loopPromptPreview = document.getElementById('loopPromptPreview');
const stopLoopBtn = document.getElementById('stopLoopBtn');
let shownLoopSession; // Session of the loop on screen: the one Stop Loop ends

// Auto-loop detection elements (v0.5.0)
const enableAutoDetectCheckbox = document.getElementById('enableAutoDetect');
const enableAutoStartCheckbox = document.getElementById('enableAutoStart');
const defaultMaxIterationsInput = document.getElementById('defaultMaxIterations');

// Default settings
const DEFAULT_SETTINGS = {
  showWatermark: true,
  showFocusglow: true,
  compressImages: true,
  allowEvaluate: false,
};

// Default auto-loop settings (v0.5.0)
const DEFAULT_AUTOLOOP_SETTINGS = {
  autoDetect: true,
  autoStart: false,
  defaultMaxIterations: 15,
};

/**
 * Load settings from storage
 */
async function loadSettings() {
  try {
    const stored = await browser.storage.local.get('claudezilla');
    const settings = { ...DEFAULT_SETTINGS, ...stored.claudezilla };
    showWatermarkCheckbox.checked = settings.showWatermark;
    showFocusglowCheckbox.checked = settings.showFocusglow;
    compressImagesCheckbox.checked = settings.compressImages;
    allowEvaluateCheckbox.checked = settings.allowEvaluate;
  } catch (e) {
    console.log('[claudezilla] Could not load settings:', e.message);
  }
}

/**
 * Save settings to storage
 */
async function saveSettings() {
  try {
    const settings = {
      showWatermark: showWatermarkCheckbox.checked,
      showFocusglow: showFocusglowCheckbox.checked,
      compressImages: compressImagesCheckbox.checked,
      allowEvaluate: allowEvaluateCheckbox.checked,
    };
    // Merge into the stored object: other keys (e.g. privateMode, set via
    // firefox_set_private_mode) are not controlled by the popup.
    const stored = await browser.storage.local.get('claudezilla');
    await browser.storage.local.set({ claudezilla: { ...(stored.claudezilla || {}), ...settings } });
  } catch (e) {
    console.log('[claudezilla] Could not save settings:', e.message);
  }
}

/**
 * Load/save window-adoption preference. Stored as a top-level storage.local
 * key (not nested under `claudezilla`) because background.js reads it directly
 * via browser.storage.local.get('adoptCurrentWindow').
 */
async function loadWindowSettings() {
  try {
    const stored = await browser.storage.local.get('adoptCurrentWindow');
    adoptCurrentWindowCheckbox.checked = stored.adoptCurrentWindow !== false;
  } catch (e) {
    console.log('[claudezilla] Could not load window settings:', e.message);
  }
}

async function saveWindowSettings() {
  try {
    await browser.storage.local.set({ adoptCurrentWindow: adoptCurrentWindowCheckbox.checked });
  } catch (e) {
    console.log('[claudezilla] Could not save window settings:', e.message);
  }
}

/**
 * Load auto-loop detection settings (v0.5.0)
 */
async function loadAutoLoopSettings() {
  try {
    const stored = await browser.storage.local.get('focusLoops');
    const settings = { ...DEFAULT_AUTOLOOP_SETTINGS, ...stored.focusLoops };
    enableAutoDetectCheckbox.checked = settings.autoDetect;
    enableAutoStartCheckbox.checked = settings.autoStart;
    defaultMaxIterationsInput.value = settings.defaultMaxIterations;
  } catch (e) {
    console.log('[claudezilla] Could not load auto-loop settings:', e.message);
  }
}

/**
 * Save auto-loop detection settings (v0.5.0)
 */
async function saveAutoLoopSettings() {
  try {
    const settings = {
      autoDetect: enableAutoDetectCheckbox.checked,
      autoStart: enableAutoStartCheckbox.checked,
      defaultMaxIterations: parseInt(defaultMaxIterationsInput.value, 10) || 15,
    };
    await browser.storage.local.set({ focusLoops: settings });
  } catch (e) {
    console.log('[claudezilla] Could not save auto-loop settings:', e.message);
  }
}

/**
 * What the popup shows for each state checkHelper() in background.js reports.
 * A view with a message shows the notice panel.
 */
const HELPER_VIEWS = {
  connected: {
    title: 'Connected',
    indicator: 'connected',
  },
  outdated: {
    title: 'Connected, helper out of date',
    indicator: 'outdated',
    message: ({ helper, addon }) => `Installed: ${helper ?? 'very old, version unknown'}. Current: ${addon}. ` +
      'Claudezilla keeps working. To update, run this in a terminal. Then restart Firefox and your coding agent.',
    command: true,
  },
  missing: {
    title: 'Helper not set up',
    message: () => 'Claudezilla needs a small helper on this computer. Run this in a terminal (it needs Node.js), then open this popup again.',
    command: true,
  },
  lost: {
    title: 'No connection to the helper',
    message: () => 'Try again. If that does not help, restart Firefox or run the setup command again. It is on the setup page.',
    retry: true,
  },
};

let helperConnected = false;

function showHelperStatus(status) {
  const view = HELPER_VIEWS[status.state];
  helperConnected = Boolean(view.indicator);
  statusIndicator.className = `status-indicator ${view.indicator ?? ''}`;
  statusText.textContent = view.title;

  helperPanel.hidden = !view.message;
  document.documentElement.classList.toggle('has-notice', !helperPanel.hidden);
  helperMessage.textContent = view.message?.(status) ?? '';
  commandRow.hidden = !view.command;
  retryBtn.hidden = !view.retry;
  helperDetail.textContent = view.retry ? status.detail : '';

  if (helperConnected) {
    setInfo({
      'Helper': status.helper ?? 'unknown version',
      'Node.js': status.node ?? 'unknown',
      'Platform': status.platform ?? 'unknown',
    });
  } else {
    infoDiv.style.display = 'none';
  }
}

function setInfo(info) {
  infoDiv.replaceChildren();
  infoDiv.style.display = 'block';
  Object.entries(info).forEach(([key, value]) => {
    const div = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = key + ':';
    div.appendChild(strong);
    div.appendChild(document.createTextNode(' ' + value));
    infoDiv.appendChild(div);
  });
}

function showError(message) {
  errorDiv.textContent = message;
  errorDiv.classList.add('visible');
}

function hideError() {
  errorDiv.classList.remove('visible');
}

async function sendMessage(action, params = {}) {
  try {
    const response = await browser.runtime.sendMessage({ action, params });
    if (!response) {
      throw new Error('No response from background script');
    }
    if (!response.success) {
      throw new Error(response.error || 'Unknown error');
    }
    return response.result;
  } catch (error) {
    throw new Error(error.message || 'Failed to send message');
  }
}

async function testConnection() {
  statusText.textContent = 'Connecting...';
  showHelperStatus(await requestHelperStatus());
}

// Check permission status
async function checkPermissionStatus() {
  const permissionStateEl = document.getElementById('permissionState');
  try {
    const hasPermission = await browser.extension.isAllowedIncognitoAccess();
    if (hasPermission) {
      permissionStateEl.textContent = 'Enabled';
      permissionStateEl.style.color = '#22C55E';
    } else {
      permissionStateEl.textContent = 'Not Enabled';
      permissionStateEl.style.color = '#EF4444';
    }
  } catch (e) {
    permissionStateEl.textContent = 'Unknown';
    permissionStateEl.style.color = '#888';
  }
}

let loopCheckRunning = false;

/**
 * Check and display loop status. Never connects by itself, and waits for the
 * previous answer: polling must not pile up requests on a silent helper.
 */
async function checkLoopStatus() {
  if (!helperConnected || loopCheckRunning) return;
  loopCheckRunning = true;
  try {
    const result = await sendMessage('getLoopState');

    if (result && result.active) {
      loopSection.style.display = 'block';
      shownLoopSession = result.sessionId;

      // Update iteration text
      if (result.maxIterations > 0) {
        loopIterationText.textContent = `Iteration ${result.iteration + 1}/${result.maxIterations}`;
      } else {
        loopIterationText.textContent = `Iteration ${result.iteration + 1} (unlimited)`;
      }

      // Update prompt preview
      const promptPreview = result.prompt.length > 50
        ? result.prompt.slice(0, 50) + '...'
        : result.prompt;
      loopPromptPreview.textContent = promptPreview;
    } else {
      loopSection.style.display = 'none';
    }
  } catch (e) {
    // Loop status check failed - hide section
    loopSection.style.display = 'none';
  } finally {
    loopCheckRunning = false;
  }
}

/**
 * Stop the active loop
 */
async function stopLoop() {
  hideError();
  try {
    stopLoopBtn.disabled = true;
    stopLoopBtn.textContent = 'Stopping...';

    await sendMessage('stopLoop', { sessionId: shownLoopSession });

    loopSection.style.display = 'none';
  } catch (e) {
    showError('Failed to stop loop: ' + e.message);
  } finally {
    stopLoopBtn.disabled = false;
    stopLoopBtn.textContent = 'Stop Loop';
  }
}

// Initialize
async function init() {
  document.querySelector('.version').textContent = 'v' + browser.runtime.getManifest().version;
  // IMPORTANT: Attach support link handler FIRST, before any async operations
  // that might fail and prevent this from running
  const supportLink = document.getElementById('supportLink');
  if (supportLink) {
    supportLink.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        await browser.tabs.create({ url: 'https://claudezilla.com/support' });
      } catch (err) {
        console.error('[claudezilla] Failed to open support page:', err);
        // Fallback: open in current context
        window.open('https://claudezilla.com/support', '_blank');
      }
      window.close();
    });
  }

  enableCopyButton(document.getElementById('copyCommandBtn'), document.getElementById('setupCommand'));
  retryBtn.addEventListener('click', testConnection);
  document.getElementById('setupPageLink').addEventListener('click', async (e) => {
    e.preventDefault();
    await browser.tabs.create({ url: browser.runtime.getURL('welcome.html') });
    window.close();
  });
  stopLoopBtn.addEventListener('click', stopLoop);

  // Connects, or reconnects at once when setup has just run
  testConnection().then(checkLoopStatus);

  // Load settings
  await loadSettings();

  // Load window-adoption setting
  await loadWindowSettings();

  // Load auto-loop settings (v0.5.0)
  await loadAutoLoopSettings();

  // Add setting change listeners
  showWatermarkCheckbox.addEventListener('change', saveSettings);
  showFocusglowCheckbox.addEventListener('change', saveSettings);
  compressImagesCheckbox.addEventListener('change', saveSettings);
  allowEvaluateCheckbox.addEventListener('change', saveSettings);
  adoptCurrentWindowCheckbox.addEventListener('change', saveWindowSettings);

  // Add auto-loop setting change listeners (v0.5.0)
  enableAutoDetectCheckbox.addEventListener('change', saveAutoLoopSettings);
  enableAutoStartCheckbox.addEventListener('change', saveAutoLoopSettings);
  defaultMaxIterationsInput.addEventListener('change', saveAutoLoopSettings);

  // Check permission status
  await checkPermissionStatus();

  // Periodically refresh loop status while popup is open. Clear on unload
  // even though the document is going away anyway, so the timer doesn't try
  // to fire one last time against a torn-down DOM.
  const statusPollId = setInterval(checkLoopStatus, 2000);
  window.addEventListener('unload', () => clearInterval(statusPollId), { once: true });
}

init();
