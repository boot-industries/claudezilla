/**
 * Claudezilla Welcome Page
 * First-run onboarding experience
 */

const HELPER_POLL_MS = 2000;

/**
 * What the page shows for each state checkHelper() in background.js reports
 */
const HELPER_VIEWS = {
  connected: {
    badge: 'enabled',
    title: 'Connected',
    hint: ({ helper }) => `Helper ${helper} is running. If your coding agent was already open, restart it.`,
    done: true,
  },
  outdated: {
    badge: 'waiting',
    title: 'Connected, helper out of date',
    hint: ({ helper, addon }) => `Installed: ${helper ?? 'very old, version unknown'}. Current: ${addon}. Claudezilla keeps working. ` +
      'To update, run the command above. Then restart Firefox and your coding agent.',
    done: true,
  },
  missing: {
    badge: 'waiting',
    title: 'Waiting for the helper',
    hint: () => 'This changes when the helper connects. If it does not change, restart Firefox.',
  },
  lost: {
    badge: 'waiting',
    title: 'Waiting for the helper',
    hint: () => 'Firefox cannot reach the helper. Run the command above. If this does not change, restart Firefox.',
  },
};

// Each check also tries to connect, so this notices a finished setup. It stops
// once the helper answers.
async function watchHelper() {
  const status = await requestHelperStatus();
  const view = HELPER_VIEWS[status.state];
  document.getElementById('helperStatus').className = `status-badge ${view.badge}`;
  document.getElementById('helperStatusText').textContent = view.title;
  document.getElementById('helperHint').textContent = view.hint(status);
  document.getElementById('helperDetail').textContent = status.state === 'lost' ? status.detail : '';
  if (!view.done) setTimeout(watchHelper, HELPER_POLL_MS);
}

enableCopyButton(document.getElementById('copyCommandBtn'), document.getElementById('setupCommand'));
watchHelper();

// Check permission status on load
async function checkPermissionStatus() {
  const permissionBadge = document.getElementById('permissionStatus');

  try {
    const hasPermission = await browser.extension.isAllowedIncognitoAccess();

    if (hasPermission) {
      permissionBadge.classList.remove('disabled');
      permissionBadge.classList.add('enabled');
      // SECURITY: Build via DOM methods (no innerHTML — AMO UNSAFE_VAR_ASSIGNMENT)
      permissionBadge.replaceChildren();
      const dot = document.createElement('span');
      dot.className = 'dot';
      permissionBadge.appendChild(dot);
      permissionBadge.appendChild(document.createTextNode('Private Windows: Enabled ✓'));
    }
  } catch (e) {
    console.log('[claudezilla] Could not check permission status:', e);
  }
}

// Check permission status
checkPermissionStatus();

// Recheck every 2 seconds in case user enables permission. Stop polling once
// the permission flips to "enabled" so a long-open welcome tab doesn't keep
// the interval running forever.
const permissionPollId = setInterval(async () => {
  await checkPermissionStatus();
  const badge = document.getElementById('permissionStatus');
  if (badge && badge.classList.contains('enabled')) {
    clearInterval(permissionPollId);
  }
}, 2000);

/**
 * Support button - open support page in new tab
 */
const supportBtn = document.getElementById('supportBtn');
if (supportBtn) {
  supportBtn.addEventListener('click', () => {
    browser.tabs.create({ url: browser.runtime.getURL('support.html') });
  });
}

/**
 * Check for Stripe checkout success redirect
 * Stripe redirects to: /extension/welcome.html?session_id=cs_...
 */
function checkForPaymentSuccess() {
  const urlParams = new URLSearchParams(window.location.search);
  const sessionId = urlParams.get('session_id');

  if (sessionId) {
    showThankYouModal();
    // Clear session_id from URL
    const newUrl = window.location.pathname;
    window.history.replaceState({}, document.title, newUrl);
  }
}

/**
 * Display thank you modal after successful payment
 * SECURITY: Uses safe DOM methods instead of innerHTML to prevent XSS
 */
function showThankYouModal() {
  // Create overlay
  const overlay = document.createElement('div');
  overlay.className = 'thank-you-overlay';

  // SECURITY: Build modal using safe DOM methods (no innerHTML)
  const modal = document.createElement('div');
  modal.className = 'thank-you-modal';

  const checkmark = document.createElement('div');
  checkmark.className = 'checkmark';
  checkmark.textContent = '✓';

  const heading = document.createElement('h2');
  heading.textContent = 'Thank You!';

  const message = document.createElement('p');
  message.textContent = 'Your support keeps Claudezilla free and open source.';

  const receiptNote = document.createElement('p');
  receiptNote.className = 'receipt-note';
  receiptNote.textContent = "You'll receive a receipt via email shortly.";

  modal.appendChild(checkmark);
  modal.appendChild(heading);
  modal.appendChild(message);
  modal.appendChild(receiptNote);
  overlay.appendChild(modal);

  document.body.appendChild(overlay);

  // Auto-close after 4 seconds
  setTimeout(() => {
    overlay.style.opacity = '0';
    setTimeout(() => overlay.remove(), 300);
  }, 4000);
}

// Check for payment success on page load
checkForPaymentSuccess();
