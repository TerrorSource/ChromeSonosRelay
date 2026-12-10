// Shows "ON" on the toolbar icon while a cast runs. The offscreen document reports start and end
// (it cannot use chrome.action itself); the popup clears the badge when you click Stop.
chrome.action.setBadgeBackgroundColor({ color: '#1a7f37' });
chrome.runtime.onMessage.addListener((m) => {
  if (typeof m.cast === 'boolean') chrome.action.setBadgeText({ text: m.cast ? 'ON' : '' });
});
chrome.runtime.onStartup.addListener(() => chrome.action.setBadgeText({ text: '' }));
