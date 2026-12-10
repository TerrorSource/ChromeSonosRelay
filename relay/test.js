// Self-test without a real Sonos: fake Sonos on 127.0.0.1:1400, relay on 18765, Node's WebSocket as the extension.
// Run: node test.js
'use strict';
const assert = require('node:assert');
const http = require('node:http');
const { spawn } = require('node:child_process');

const PORT = 18765;
const calls = [];
let received = Buffer.alloc(0);
let gotAudio;
const audioDone = new Promise((r) => (gotAudio = r));

// Frames that hit the 7-, 16- and 64-bit length paths.
const chunks = [100, 3840, 70000].map((n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + n) & 0xff)));
const expected = Buffer.concat(chunks);

const volume = (q, method = 'GET') => fetch(`http://127.0.0.1:${PORT}/volume?${q}`, { method }).then(async (r) => [r.status, await r.json()]);

const fakeSonos = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const action = req.headers.soapaction.split('#')[1].replace('"', '');
    calls.push(action);
    if (action === 'SetAVTransportURI') fakeSonos.uri = body.match(/<CurrentURI>(.*?)<\/CurrentURI>/)[1].replace(/&amp;/g, '&');
    if (action === 'Play')
      http.get(fakeSonos.uri, (s) => {
        assert.strictEqual(s.headers['content-type'], 'audio/wav');
        s.on('data', (c) => {
          received = Buffer.concat([received, c]);
          if (received.length >= 44 + expected.length) gotAudio();
        });
      });
    if (action === 'SetGroupVolume') fakeSonos.volume = Number(body.match(/<DesiredVolume>(\d+)</)[1]);
    if (action === 'SetGroupMute') fakeSonos.mute = body.match(/<DesiredMute>(\d)</)[1];
    if (action === 'GetGroupVolume') return res.end(`<CurrentVolume>${fakeSonos.volume}</CurrentVolume>`);
    if (action === 'GetGroupMute') return res.end(`<CurrentMute>${fakeSonos.mute}</CurrentMute>`);
    res.end('<ok/>');
  });
});

fakeSonos.volume = 20;
fakeSonos.mute = '0';
fakeSonos.listen(1400, '127.0.0.1', () => {
  const relay = spawn(process.execPath, [__dirname + '/relay.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  relay.stdout.on('data', (d) => process.stdout.write('[relay] ' + d));
  const fail = (e) => {
    console.error('FAIL', e);
    relay.kill();
    process.exit(1);
  };
  setTimeout(() => fail(`timeout, received ${received.length} of ${44 + expected.length} bytes`), 8000);

  setTimeout(() => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ingest?speaker=127.0.0.1`);
    ws.onerror = (e) => fail(e.message || 'websocket error');
    ws.onopen = () => {
      // Wait until the fake Sonos listens; before that the relay drops audio on purpose.
      const t = setInterval(() => {
        if (!received.length) return;
        clearInterval(t);
        chunks.forEach((c) => ws.send(c));
      }, 20);
    };
    audioDone.then(() => {
      try {
        assert.strictEqual(received.subarray(0, 4).toString(), 'RIFF');
        assert.strictEqual(received.readUInt32LE(24), 48000);
        assert.ok(received.subarray(44).equals(expected), 'PCM arrives unchanged');
        ws.onerror = null;
        ws.close();
        setTimeout(() => (async () => {
          assert.deepStrictEqual(calls, ['SetAVTransportURI', 'Play', 'Stop']);
          assert.deepStrictEqual(await volume('speaker=127.0.0.1'), [200, { volume: 20, muted: false }]);
          assert.deepStrictEqual(await volume('speaker=127.0.0.1&level=42', 'POST'), [200, { volume: 42, muted: false }]);
          assert.deepStrictEqual(await volume('speaker=127.0.0.1&mute=1', 'POST'), [200, { volume: 42, muted: true }]);
          assert.strictEqual((await volume('speaker=127.0.0.1', 'POST'))[0], 400);
          assert.strictEqual((await volume('speaker=127.0.0.1&mute=2', 'POST'))[0], 400);
          assert.strictEqual((await volume('speaker=127.0.0.1&level=101', 'POST'))[0], 400);
          assert.strictEqual((await volume('speaker=evil.example'))[0], 400);
          console.log('OK: header, PCM, Stop, volume and mute are correct');
          relay.kill();
          process.exit(0);
        })().catch(fail), 300);
      } catch (e) {
        fail(e);
      }
    });
  }, 300);
});
