/**
 * Claudezilla helper status
 *
 * Shared by the popup and the welcome page: asks the background script for the
 * state of the native helper, and copies the setup command.
 */

/**
 * @returns {Promise<object>} Result of checkHelper() in background.js
 */
async function requestHelperStatus() {
  let detail;
  try {
    const response = await browser.runtime.sendMessage({ action: 'checkHelper' });
    if (response?.success) return response.result;
    detail = response?.error;
  } catch (error) {
    detail = error.message;
  }
  return { state: 'lost', addon: browser.runtime.getManifest().version, detail: detail || 'The add-on did not answer' };
}

/**
 * Copy the text of `source` when `button` is clicked
 * @param {HTMLButtonElement} button
 * @param {HTMLElement} source
 */
function enableCopyButton(button, source) {
  const label = button.textContent;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = 'Copied';
    } catch {
      window.getSelection().selectAllChildren(source);
      button.textContent = 'Selected, copy it now';
    }
    setTimeout(() => { button.textContent = label; }, 2000);
  });
}
