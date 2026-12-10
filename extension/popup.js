// Settings live in localStorage: shared with offscreen.html (same origin), which has no chrome.storage.
const $ = (id) => document.getElementById(id);
const relay = () => localStorage.relay || '';
const isCasting = async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
const status = (msg = '') => ($('status').textContent = msg);

async function api(path, method = 'GET') {
  const r = await fetch(relay() + path, { method, signal: AbortSignal.timeout(8000) });
  const data = await r.json().catch(() => {
    throw new Error('Relay is outdated: update the container (re-pull the image).');
  });
  if (data.error) throw new Error(data.error);
  return data;
}

async function render() {
  const casting = await isCasting();
  $('toggle').textContent = casting ? `Stop (${localStorage.castingTo || 'Sonos'})` : 'Cast this tab';
  $('speaker').disabled = casting; // the volume slider follows the speaker that is playing
  if (!casting && localStorage.lastError) status(localStorage.lastError);
}

async function loadSpeakers() {
  $('main').hidden = false;
  $('speaker').replaceChildren(new Option('Searching…', ''));
  $('volume').disabled = $('mute').disabled = true;
  status();
  try {
    const list = await api('/speakers');
    if (!list.length) throw new Error('No speakers found');
    $('speaker').replaceChildren(...list.map((s) => new Option(s.name, s.ip, false, s.ip === localStorage.speaker)));
    loadVolume();
  } catch (e) {
    $('speaker').replaceChildren(new Option('Relay not reachable', ''));
    status(e.message);
  }
}

function showVolume({ volume, muted }) {
  $('volume').value = $('volumeValue').textContent = volume;
  $('mute').textContent = muted ? '🔇' : '🔊';
  $('mute').title = $('mute').ariaLabel = muted ? 'Unmute' : 'Mute';
  $('mute').ariaPressed = String(muted);
  $('volume').disabled = $('mute').disabled = false;
}

async function loadVolume() {
  const ip = $('speaker').value;
  if (!ip) return;
  try {
    showVolume(await api(`/volume?speaker=${ip}`));
  } catch (e) {
    status(e.message);
  }
}

$('relayForm').onsubmit = async (ev) => {
  ev.preventDefault();
  try {
    const v = $('relay').value.trim();
    const origin = new URL(/^https?:\/\//.test(v) ? v : `http://${v}`).origin; // "192.168.0.10:8765" works too
    if (!(await chrome.permissions.request({ origins: [origin + '/*'] }))) return status('Access to the relay was not allowed.');
    localStorage.relay = origin;
    $('relay').value = origin.replace(/^http:\/\//, '');
    loadSpeakers();
  } catch (e) {
    status(`Invalid address: ${e.message}`);
  }
};

$('speaker').onchange = () => {
  localStorage.speaker = $('speaker').value;
  loadVolume();
};

let volumeTimer;
$('volume').oninput = () => {
  $('volumeValue').textContent = $('volume').value;
  clearTimeout(volumeTimer); // send at most every 150 ms while dragging
  volumeTimer = setTimeout(() => api(`/volume?speaker=${$('speaker').value}&level=${$('volume').value}`, 'POST').catch((e) => status(e.message)), 150);
};

$('mute').onclick = async () => {
  const mute = $('mute').ariaPressed === 'true' ? 0 : 1;
  try {
    showVolume(await api(`/volume?speaker=${$('speaker').value}&mute=${mute}`, 'POST'));
  } catch (e) {
    status(e.message);
  }
};

$('toggle').onclick = async () => {
  if (await isCasting()) {
    await chrome.offscreen.closeDocument();
    chrome.action.setBadgeText({ text: '' });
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
    status();
  } catch (e) {
    status(e.message);
  }
  render();
};

if (relay()) {
  $('relay').value = relay().replace(/^http:\/\//, '');
  loadSpeakers();
} else {
  status('Enter the relay address and click Save.');
}
render();
