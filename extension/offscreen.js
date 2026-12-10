// Captures the tab audio and sends it as raw PCM (48 kHz, stereo, 16-bit) to the relay.
// Closing this document stops the cast: the WebSocket drops and the relay stops the Sonos.
const p = new URLSearchParams(location.search);
const url = `${p.get('relay').replace(/^http/, 'ws')}/ingest?speaker=${encodeURIComponent(p.get('speaker'))}`;
const RETRIES = 10; // x 3 s: rides out a relay restart or a short network drop
const report = (cast) => chrome.runtime.sendMessage({ cast }).catch(() => {}); // background.js sets the badge

async function done(error) {
  if (error) localStorage.lastError = error;
  await report(false);
  window.close();
}

(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: p.get('streamId') } },
  });
  // The tab was closed: end the cast instead of streaming silence.
  stream.getAudioTracks()[0].onended = () => done();

  // Fixed 48 kHz: Chrome resamples, the relay needs no format negotiation.
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule('pcm-worklet.js');

  let ws;
  let retries = 0;
  let opened = false;
  const connect = () => {
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      opened = true;
      retries = 0;
      localStorage.lastError = '';
      report(true);
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.error) localStorage.lastError = m.error;
    };
    ws.onclose = (e) => {
      // A clean close means the relay ended the cast on purpose. Only a dropped connection is retried.
      if (opened && !e.wasClean && retries < RETRIES) {
        retries++;
        report(true); // keep the badge while reconnecting
        return setTimeout(connect, 3000);
      }
      done(opened ? (e.wasClean ? '' : 'Lost connection to relay') : 'Could not connect to relay');
    };
  };
  connect();

  // 20 ms per message; no output needed, so numberOfOutputs 0 (still processed).
  const node = new AudioWorkletNode(ctx, 'pcm', {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 2,
    channelCountMode: 'explicit',
    processorOptions: { frames: 960 },
  });
  // Rather a gap than growing latency: drop when the send buffer fills up.
  node.port.onmessage = (e) => ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 64000 && ws.send(e.data);
  ctx.createMediaStreamSource(stream).connect(node);
})().catch((e) => done(e.message));
