// Gilla game server: runs the same room logic as on WebSim (room.js), as a normal Node server with
// WebSockets, so the game works multiplayer from any website (Vercel included).
// No packages needed: the WebSocket protocol is handled here with Node's own http and crypto.
//
//   node host.js           (PORT from the environment, 8080 if unset)
//
// The game connects to  wss://<this server>/ws  (see net-shim.js and GILLA_SERVER in config.js).

import http from 'node:http';
import crypto from 'node:crypto';
import roomServer, { room } from './room.js';
import { ytvHandle } from './ytplay.js';
import { search as ytSearch, searchChannels as ytChannels, channelVideos as ytChannel } from './yt.js';

const PORT = Number(process.env.PORT) || 8080;
const MAX_MESSAGE = 1 << 20;          // 1 MB: anything bigger is dropped (the room itself stops at 50 KB)
const TICK_MS = 20;                   // how often the room's onTick runs
const PING_MS = 25000;                // keep connections alive through proxies

// ---- A tiny word filter for chat and names (the WebSim room had one built in) ----------------------------
const BAD_WORDS = ['fuck', 'shit', 'bitch', 'cunt', 'dick', 'pussy', 'asshole', 'bastard', 'slut', 'whore'];
const BAD_RE = new RegExp(BAD_WORDS.join('|'), 'gi');
const censor = text => String(text).replace(BAD_RE, m => '*'.repeat(m.length));

// ---- Connections and topics ------------------------------------------------------------------------------
const conns = new Map();     // id -> conn
const topics = new Map();    // topic -> Set of conn ids
let nextConnId = 1;

const realtimeRoom = {
  censor,
  publish(topic, message, options) {
    const ids = topics.get(topic); if (!ids) return;
    const except = new Set(options?.except || []);
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    for (const id of ids) if (!except.has(id)) conns.get(id)?.sendText(text);
  },
};

function makeConn(socket) {
  const conn = {
    id: 'c' + nextConnId++, role: '', username: '', socket, topics: new Set(), alive: true, closed: false,
    send(message) { this.sendText(typeof message === 'string' ? message : JSON.stringify(message)); },
    sendText(text) { if (!this.closed) writeFrame(socket, 0x1, Buffer.from(text)); },
    subscribe(topic) { if (!topics.has(topic)) topics.set(topic, new Set()); topics.get(topic).add(this.id); this.topics.add(topic); },
    unsubscribe(topic) { topics.get(topic)?.delete(this.id); if (topics.get(topic)?.size === 0) topics.delete(topic); this.topics.delete(topic); },
    close(code = 1000, reason = '') {
      if (this.closed) return;
      const r = Buffer.from(String(reason).slice(0, 100)), b = Buffer.alloc(2 + r.length);
      b.writeUInt16BE(code, 0); r.copy(b, 2);
      writeFrame(socket, 0x8, b);
      setTimeout(() => socket.destroy(), 500);
      finish(this);
    },
  };
  return conn;
}

function finish(conn) {
  if (conn.closed) return;
  conn.closed = true;
  for (const t of [...conn.topics]) conn.unsubscribe(t);
  conns.delete(conn.id);
  Promise.resolve(room.onClose(conn, realtimeRoom)).catch(e => console.error('onClose', e));
}

// ---- WebSocket frames ------------------------------------------------------------------------------------
function writeFrame(socket, opcode, payload) {
  if (socket.destroyed) return;
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode;
  socket.write(Buffer.concat([head, payload]));
}

function attach(socket, conn) {
  let buf = Buffer.alloc(0), parts = [], partsLen = 0;
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, opcode = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; const big = buf.readBigUInt64BE(2); if (big > BigInt(MAX_MESSAGE)) return conn.close(1009, 'Too big'); len = Number(big); off = 10; }
      if (len > MAX_MESSAGE) return conn.close(1009, 'Too big');
      if (!masked) return conn.close(1002, 'Unmasked');
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (opcode === 0x8) { if (!conn.closed) conn.close(1000); socket.end(); return; }   // (their side of the goodbye: hang up now)
      if (opcode === 0x9) { writeFrame(socket, 0xA, data); continue; }
      if (opcode === 0xA) { conn.alive = true; continue; }
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        parts.push(data); partsLen += data.length;
        if (partsLen > MAX_MESSAGE) return conn.close(1009, 'Too big');
        if (!fin) continue;
        const text = Buffer.concat(parts).toString('utf8'); parts = []; partsLen = 0;
        conn.alive = true;
        Promise.resolve(room.onMessage(conn, text, realtimeRoom)).catch(e => console.error('onMessage', e));
      }
    }
  });
  socket.on('close', () => finish(conn));
  socket.on('error', () => finish(conn));
}

// ---- HTTP: health check, status, and the WebSocket upgrade -----------------------------------------------
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/' || req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Gilla game server is running\n'); return; }
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET', 'access-control-allow-headers': 'range', 'access-control-max-age': '86400' }); res.end(); return; }
  if (req.url.startsWith('/ytv?')) { try { await ytvHandle(req, res); } catch (e) { console.warn('ytv', e.message); if (!res.headersSent) { res.writeHead(500); res.end(); } } return; }   // VR video
  if (req.url.startsWith('/yt?')) {   // the movie theater's YouTube search
    let out = [];
    try {
      const q = new URL(req.url, 'http://x').searchParams;
      if (q.get('channel')) out = await ytChannel(q.get('channel'));          // a channel's videos: { channel, name, list }
      else if (q.get('type') === 'channel') out = await ytChannels(q.get('q'));   // channels: [{ channel, title, handle, subs, thumb }]
      else out = await ytSearch(q.get('q'));                                   // videos: [{ id, title, channel, len, thumb }]
    } catch (e) { console.warn('yt', e.message); }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)); return;
  }
  try {
    const r = await roomServer.fetch(new Request('http://localhost' + req.url, { method: req.method }));
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/plain' });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch { res.writeHead(500); res.end(); }
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const conn = makeConn(socket);
  conn.ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  conns.set(conn.id, conn);
  attach(socket, conn);
  Promise.resolve(room.onConnect(conn, realtimeRoom)).catch(e => console.error('onConnect', e));
});

setInterval(() => { Promise.resolve(room.onTick(realtimeRoom)).catch(e => console.error('onTick', e)); }, TICK_MS);
setInterval(() => {
  for (const conn of conns.values()) {
    if (!conn.alive) { conn.socket.destroy(); finish(conn); continue; }
    conn.alive = false; writeFrame(conn.socket, 0x9, Buffer.alloc(0));
  }
}, PING_MS);

server.listen(PORT, () => console.log('Gilla game server on port ' + PORT));
