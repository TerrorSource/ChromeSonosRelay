// Settings live in localStorage: shared with offscreen.html (same origin), which has no chrome.storage.
const $ = (id) => document.getElementById(id);
const relay = () => (localStorage.relay || 'http://localhost:8765').replace(/\/+$/, '');
const isCasting = async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;

async function render() {
  const casting = await isCasting();
  $('toggle').textContent = casting ? `Stop (${localStorage.castingTo || 'Sonos'})` : 'Cast this tab';
  $('status').textContent = casting ? '' : localStorage.lastError || '';
}

async function loadSpeakers() {
  $('speaker').replaceChildren(new Option('Searching…', ''));
  try {
    const list = await (await fetch(relay() + '/speakers')).json();
    if (list.error) throw new Error(list.error);
    $('speaker').replaceChildren(...list.map((s) => new Option(s.name, s.ip, false, s.ip === localStorage.speaker)));
  } catch (e) {
    $('speaker').replaceChildren(new Option('Relay not reachable', ''));
    $('status').textContent = e.message;
  }
}

$('relay').value = relay();
$('relay').onchange = async () => {
  try {
    const v = $('relay').value.trim();
    const origin = new URL(/^https?:\/\//.test(v) ? v : `http://${v}`).origin; // "192.168.0.10:8765" works too
    await chrome.permissions.request({ origins: [origin + '/*'] });
    localStorage.relay = origin;
  } catch (e) {
    $('status').textContent = e.message;
  }
  loadSpeakers();
};

$('toggle').onclick = async () => {
  if (await isCasting()) {
    await chrome.offscreen.closeDocument();
    return render();
  }
  const sel = $('speaker').selectedOptions[0];
  if (!sel?.value) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    Object.assign(localStorage, { speaker: sel.value, castingTo: sel.text, lastError: '' });
    const q = new URLSearchParams({ streamId, relay: relay(), speaker: sel.value });
    await chrome.offscreen.createDocument({
      url: `offscreen.html?${q}`,
      reasons: ['USER_MEDIA'],
      justification: 'Capture tab audio and send it to Sonos',
    });
  } catch (e) {
    $('status').textContent = e.message;
  }
  render();
};

render();
loadSpeakers();
