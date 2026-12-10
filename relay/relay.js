#!/usr/bin/env node
'use strict';
// Local relay: the Chrome extension sends raw PCM over WebSocket, Sonos pulls it as an endless WAV over HTTP.
// Sonos is controlled directly via UPnP (port 1400). No cloud, no dependencies. Node 18+.
const http = require('node:http');
const net = require('node:net');
const dgram = require('node:dgram');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 8765;
const RATE = 48000; // the extension always sends 48 kHz, stereo, 16-bit little-endian

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const attr = (s, k) => (s.match(new RegExp(`\\b${k}="([^"]*)"`)) || [])[1];

// ---------- Sonos via UPnP ----------

async function soap(ip, path, service, action, args = '') {
  const body =
    '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:${service}:1">${args}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(`http://${ip}:1400${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: `"urn:schemas-upnp-org:service:${service}:1#${action}"` },
    body,
    signal: AbortSignal.timeout(5000),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${action} returned HTTP ${r.status}: ${text.slice(0, 300)}`);
  return text;
}

const avt = (ip, action, args = '') =>
  soap(ip, '/MediaRenderer/AVTransport/Control', 'AVTransport', action, `<InstanceID>0</InstanceID>${args}`);

async function play(ip, url) {
  const meta =
    '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">' +
    '<item id="0" parentID="-1" restricted="1"><dc:title>Chrome</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class>' +
    `<res protocolInfo="http-get:*:audio/wav:*">${esc(url)}</res></item></DIDL-Lite>`;
  await avt(ip, 'SetAVTransportURI', `<CurrentURI>${esc(url)}</CurrentURI><CurrentURIMetaData>${esc(meta)}</CurrentURIMetaData>`);
  await avt(ip, 'Play', '<Speed>1</Speed>');
}

// Group volume (0-100) via the coordinator: changes all speakers in the group proportionally.
const grc = (ip, action, args = '') =>
  soap(ip, '/MediaRenderer/GroupRenderingControl/Control', 'GroupRenderingControl', action, `<InstanceID>0</InstanceID>${args}`);
const getVolume = async (ip) => Number((await grc(ip, 'GetGroupVolume')).match(/<CurrentVolume>(\d+)</)[1]);
const setVolume = (ip, v) => grc(ip, 'SetGroupVolume', `<DesiredVolume>${v}</DesiredVolume>`);
const getMute = async (ip) => (await grc(ip, 'GetGroupMute')).match(/<CurrentMute>(\d)</)[1] === '1';
const setMute = (ip, m) => grc(ip, 'SetGroupMute', `<DesiredMute>${m}</DesiredMute>`);

// First Sonos that answers SSDP; it knows the whole topology.
function findOneSonos(timeout = 2000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (err, ip) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.close();
      err ? reject(err) : resolve(ip);
    };
    const timer = setTimeout(() => finish(new Error('No Sonos found via SSDP (set SONOS_IP if multicast does not work)')), timeout);
    sock.on('message', (_msg, rinfo) => finish(null, rinfo.address));
    sock.on('error', (e) => finish(e));
    const msg =
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n';
    sock.send(msg, 1900, '239.255.255.250');
  });
}

// Groups with their coordinator: only the coordinator accepts a new source.
async function groups() {
  const seed = process.env.SONOS_IP || (await findOneSonos());
  const xml = unesc(await soap(seed, '/ZoneGroupTopology/Control', 'ZoneGroupTopology', 'GetZoneGroupState'));
  const out = [];
  for (const [, attrs, inner] of xml.matchAll(/<ZoneGroup ([^>]*)>([\s\S]*?)<\/ZoneGroup>/g)) {
    const coordinator = attr(attrs, 'Coordinator');
    const members = [...inner.matchAll(/<ZoneGroupMember ([^>]*?)\/?>/g)].map((m) => m[1]).filter((a) => attr(a, 'Invisible') !== '1');
    const c = members.find((a) => attr(a, 'UUID') === coordinator);
    if (!c) continue;
    const name = [...new Set(members.map((a) => unesc(attr(a, 'ZoneName') || '?')))].join(' + ');
    out.push({ name, ip: new URL(attr(c, 'Location')).hostname });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Our own IP address as the Sonos sees it (right network interface).
function localIpFor(ip) {
  return new Promise((resolve, reject) => {
    const s = net.connect(1400, ip, () => {
      resolve(s.localAddress.replace(/^::ffff:/, ''));
      s.destroy();
    });
    s.setTimeout(3000, () => s.destroy(new Error(`Sonos ${ip} not reachable`)));
    s.on('error', reject);
  });
}

// ---------- WAV stream ----------

function wavHeader() {
  const data = 0xffffff00; // shortcut: ~6 hours at 48 kHz stereo, then Sonos stops; cast again if that ever matters
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(data + 36, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(2, 22); // stereo
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data, 40);
  return h;
}

let live = null; // { sock, ip, listeners: Set<ServerResponse>, ended }

function endSession(s) {
  if (s.ended) return Promise.resolve();
  s.ended = true;
  if (live === s) live = null;
  // Only stop if the Sonos still listens to us; otherwise it is already playing something else.
  const sonosStillOurs = s.listeners.size > 0;
  for (const res of s.listeners) res.end();
  s.sock.end(Buffer.from([0x88, 0x00]));
  console.log(`stop ${s.ip}`);
  return sonosStillOurs ? avt(s.ip, 'Stop').catch(() => {}) : Promise.resolve();
}

// ---------- minimal WebSocket server (only what Chrome sends) ----------

function readFrames(sock, head, onData) {
  let buf = head;
  const pump = (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 2) {
      const op = buf[0] & 0x0f;
      const masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      if (len > 1 << 24) return sock.destroy();
      const mask = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const data = buf.subarray(off, off + len);
      if (masked) for (let i = 0; i < len; i++) data[i] ^= buf[mask + (i & 3)];
      buf = buf.subarray(off + len);
      if (op === 0x8) return sock.end(Buffer.from([0x88, 0x00]));
      if (op === 0x2 || op === 0x0) onData(data); // binary (or continuation): PCM, fragmentation does not matter
    }
  };
  sock.on('data', pump);
  if (head.length) pump(Buffer.alloc(0));
}

function sendText(sock, str) {
  const b = Buffer.from(str);
  const h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 0xff]);
  sock.write(Buffer.concat([h, b]));
}

// ---------- HTTP ----------

const server = http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];

  if (path === '/speakers') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');
    try {
      res.end(JSON.stringify(await groups()));
    } catch (e) {
      res.statusCode = 502;
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // GET /volume?speaker=IP reads; POST /volume?speaker=IP&level=0-100 and/or &mute=0|1 sets. Answers {"volume": n, "muted": bool}.
  if (path === '/volume') {
    const q = new URL(req.url, 'http://relay').searchParams;
    const ip = q.get('speaker') || '';
    const level = q.get('level');
    const mute = q.get('mute');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');
    const okLevel = level === null || /^(100|\d\d?)$/.test(level);
    const okMute = mute === null || mute === '0' || mute === '1';
    if (!net.isIPv4(ip) || !okLevel || !okMute || (req.method === 'POST' && level === null && mute === null)) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'need speaker=IPv4; POST also needs level=0-100 and/or mute=0|1' }));
    }
    try {
      if (req.method === 'POST' && level !== null) await setVolume(ip, Number(level));
      if (req.method === 'POST' && mute !== null) await setMute(ip, mute);
      res.end(JSON.stringify({ volume: await getVolume(ip), muted: await getMute(ip) }));
    } catch (e) {
      res.statusCode = 502;
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (path === '/stream.wav') {
    const s = live;
    if (!s) {
      res.statusCode = 404;
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    res.socket.setNoDelay(true);
    res.write(wavHeader());
    s.listeners.add(res);
    console.log(`Sonos ${req.socket.remoteAddress} listening`);
    res.on('close', () => s.listeners.delete(res));
    return;
  }

  res.end('ChromeSonosRelay is running\n');
});

server.on('upgrade', async (req, sock, head) => {
  const url = new URL(req.url, 'http://relay');
  const ip = url.searchParams.get('speaker') || '';
  const key = req.headers['sec-websocket-key'];
  if (url.pathname !== '/ingest' || !net.isIPv4(ip) || !key) return sock.destroy();

  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.setNoDelay(true);

  const old = live;
  const s = { sock, ip, listeners: new Set(), ended: false };
  live = s;
  // No buffer: audio that arrives while no Sonos is listening is dropped. That keeps latency minimal.
  readFrames(sock, head, (pcm) => {
    for (const res of s.listeners) res.write(pcm);
  });
  sock.on('close', () => endSession(s));
  sock.on('error', () => {});
  if (old) await endSession(old); // Stop first, then the new Play (same speaker)

  try {
    const host = process.env.PUBLIC_HOST || (await localIpFor(ip));
    const streamUrl = `http://${host}:${PORT}/stream.wav?t=${Date.now()}`;
    await play(ip, streamUrl);
    console.log(`casting to ${ip} via ${streamUrl}`);
  } catch (e) {
    console.error(`cast failed: ${e.message}`);
    sendText(sock, JSON.stringify({ error: `Sonos did not start: ${e.message.slice(0, 300)}` }));
    endSession(s);
  }
});

server.listen(PORT, () => console.log(`ChromeSonosRelay listening on port ${PORT}`));
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${PORT} is already in use on this host. Stop the other service or set PORT to a free port.`);
  process.exit(1);
});
