// Captures the tab audio and sends it as raw PCM (48 kHz, stereo, 16-bit) to the relay.
// Closing this document stops the cast: the WebSocket drops and the relay stops the Sonos.
const p = new URLSearchParams(location.search);

(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: p.get('streamId') } },
  });
  // Fixed 48 kHz: Chrome resamples, the relay needs no format negotiation.
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule('pcm-worklet.js');

  const ws = new WebSocket(`${p.get('relay').replace(/^http/, 'ws')}/ingest?speaker=${encodeURIComponent(p.get('speaker'))}`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.error) localStorage.lastError = m.error;
  };
  ws.onerror = () => (localStorage.lastError ||= 'Could not connect to relay');
  ws.onclose = () => window.close();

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
})().catch((e) => {
  localStorage.lastError = e.message;
  window.close();
});
