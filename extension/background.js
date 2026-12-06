/* PageMCP extension background.
 * The popup injects the runtime into the active tab. The runtime talks to
 * 127.0.0.1:8765 directly; no page data leaves the machine.
 */
chrome.runtime.onInstalled.addListener(() => {
  chrome.action.setBadgeBackgroundColor({ color: '#238636' });
  chrome.action.setBadgeText({ text: '' });
});
