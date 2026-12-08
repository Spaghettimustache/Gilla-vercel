const connections = new Map();
const players = new Map();
const playersById = new Map();
let nextPlayerId = 1;

const RELAY_TYPES = new Set([
  'glass', 'door', 'splash', 'sink', 'piece', 'cut', 'gore', 'grab', 'drop',
  'rip', 'tear', 'hit', 'challenge', 'morph', 'powers', 'mako', 'makoCaught',
  'cave', 'm32', 'stain', 'toolDrop', 'toolTake', 'knifeTake', 'doorBlow'
]);
const clampText = (value, max, room) => room.censor(String(value ?? '')).trim().slice(0, max);
const colorValue = value => /^#[0-9a-f]{6}$/i.test(String(value ?? '')) ? String(value).toLowerCase() : '#aaf0ff';
function roomCode(value) {
  const clean = String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
  return clean || 'PUBLIC';
}
const topicFor = code => 'gilla:' + code.toLowerCase();
// ===== Owner: the first player to join a room is that room's owner. When the owner leaves, the player who has
//       been in the room the longest takes over.
const roomOwners = new Map();   // room code -> owner's player id
const isOwner = p => !!p && roomOwners.get(p.room) === p.id;
function pickOwner(code) {
  const current = playersById.get(roomOwners.get(code));
  if (current && current.room === code) return;
  const next = roomPlayers(code).sort((a, b) => a.joinedAt - b.joinedAt || a.id - b.id)[0];
  if (!next) { roomOwners.delete(code); return; }
  roomOwners.set(code, next.id);
  next.conn.send({ t: 'owner', on: true, role: 'owner' });   // (only called when the owner's gone: tell the new one)
  queuePublish(next.topic, { t: 'profile', id: next.id, name: next.name, color: next.color, lv: next.lv, cos: next.cos, mon: next.mon, black: !!next.black, ghost666: !!next.ghost666, title: 'OWNER' }, { except: [next.connId] });
}
function publicPlayer(p) {
  return { title: isOwner(p) ? 'OWNER' : '', id: p.id, name: p.name, color: p.color, lv: p.lv, cos: p.cos, muted: p.muted, morph: p.morph, inv: p.inv, giant: p.giant, mon: p.mon, black: !!p.black, ghost666: !!p.ghost666 };
}
function roomPlayers(code, exceptConnId) {
  return [...players.values()].filter(p => p.room === code && p.connId !== exceptConnId);
}
function sendToRoom(code, message, exceptConnId) {
  for (const player of players.values()) if (player.room === code && player.connId !== exceptConnId) player.conn.send(message);
}
const modeRooms = new Map();
const pendingPublishes = [];
function queuePublish(topic, message, options) {
  if (pendingPublishes.length >= 512) pendingPublishes.shift();
  pendingPublishes.push({ topic, message, options });
}
function getModeRoom(code) {
  if (!modeRooms.has(code)) modeRooms.set(code, {
    monster: { phase: 0, map: -1, round: 0, votesBy: {}, enough: false, monster: 0, players: {}, winner: 0, turns: [], voteEndsAt: 0, voteLastBroadcast: 0, voteExpiredSent: false },
    splash: { phase: 0, map: -1, round: 0, starts: 0, votesBy: {}, states: {}, spots: [], layouts: 0, sink: {} },
    tripod: { active: false, player: 0, line: [], fireAt: 0 },
  });
  return modeRooms.get(code);
}
function modeMessage(code, kind) {
  const roomPlayersHere = roomPlayers(code), active = new Set(roomPlayersHere.map(p => p.id)), state = getModeRoom(code)[kind];
  for (const id of Object.keys(state.votesBy)) if (!active.has(+id)) delete state.votesBy[id];
  const votes = [0, 0, 0];
  for (const selected of Object.values(state.votesBy)) if (Number.isInteger(selected) && selected >= 0 && selected < votes.length) votes[selected]++;
  const voteLeft = kind === 'monster' && state.voteEndsAt ? Math.max(1, state.voteEndsAt - Date.now()) : 0;
  return { t: 'mode', m: kind, ...state, votes, votesBy: { ...state.votesBy }, enough: roomPlayersHere.length >= 2, who: roomPlayersHere.map(p => p.id),
    voteLeft, huntLeft: 0, overLeft: 0, phaseLeft: 0 };
}
function publishModes(code, realtimeRoom) {
  const count = roomPlayers(code).length;
  if (!count) { modeRooms.delete(code); return; }
  const monster = getModeRoom(code).monster;
  if (monster.phase === 0) {
    if (count < 2) { monster.voteEndsAt = 0; monster.voteExpiredSent = false; monster.voteLastBroadcast = 0; }
    else if (!monster.voteEndsAt) { monster.voteEndsAt = Date.now() + 20000; monster.voteExpiredSent = false; monster.voteLastBroadcast = 0; }
  }
  for (const kind of ['monster', 'splash']) queuePublish(topicFor(code), modeMessage(code, kind));
}
function presence(room) {
  const counts = new Map();
  for (const p of players.values()) if (p.room === 'PUBLIC') counts.set(p.room, (counts.get(p.room) || 0) + 1);
  const rooms = [...counts].map(([name, count]) => [name, count]).sort((a, b) => b[1] - a[1]);
  return { t: 'pong', online: players.size, rooms, max: 10 };
}
function validState(s) {
  if (!s || typeof s !== 'object') return false;
  for (const key of ['h', 'l', 'r']) {
    const v = s[key];
    if (!Array.isArray(v) || v.length !== 7 || !v.every(n => Number.isFinite(n) && Math.abs(n) <= 10000)) return false;
  }
  return true;
}
function sendWelcome(conn, p) {
  const tripod = getModeRoom(p.room).tripod;
  conn.send({ t: 'welcome', id: p.id, room: p.room, isPublic: p.room === 'PUBLIC', isOwner: isOwner(p), peers: roomPlayers(p.room, conn.id).map(publicPlayer), tripod: tripod.active ? { active: true, player: tripod.player, line: [...tripod.line] } : null });
  conn.send(presence());
}
function joinPlayer(conn, input, room) {
  const old = players.get(conn.id);
  const code = roomCode(input.room ?? old?.room);
  if ((!old || old.room !== code) && roomPlayers(code, conn.id).length >= 10) {
    conn.send({ t: 'error', msg: 'ROOM FULL' });
    conn.close(4001, 'Room full');
    return;
  }
  const oldTopic = old?.topic, oldRoom = old?.room;
  const topic = topicFor(code);
  if (old && old.room !== code) {
    queuePublish(old.topic, { t: 'leave', id: old.id }, { except: [conn.id] });
    conn.unsubscribe(old.topic);
  }
  const isNew = !old;
  const p = old || { id: nextPlayerId++, connId: conn.id, conn, joinedAt: Date.now(), room: code, topic, stateAt: 0, msgAt: 0, msgCount: 0, pendingState: null };
  if (isNew && nextPlayerId > 2147480000) nextPlayerId = 1;
  p.conn = conn;
  p.room = code;
  p.topic = topic;
  p.name = clampText(input.name || conn.username || 'Gilla', 24, room) || 'Gilla';
  p.color = colorValue(input.color);
  p.black = !!input.black;
  p.ghost666 = !!input.ghost666;
  p.lv = Math.max(1, Math.min(9999, Math.floor(Number(input.lv) || 1)));
  p.cos = Array.isArray(input.cos) ? input.cos.slice(0, 9).map(n => Number.isFinite(Number(n)) ? Math.max(0, Math.min(999999, Math.floor(Number(n)))) : 0) : [];
  p.muted = !!p.muted;
  p.morph = '';
  p.inv = false;
  p.giant = false;
  p.mon = 'Grinner';
  players.set(conn.id, p);
  playersById.set(p.id, p);
  if (oldRoom && oldRoom !== code && roomOwners.get(oldRoom) === p.id) { roomOwners.delete(oldRoom); pickOwner(oldRoom); }
  if (oldRoom && oldRoom !== code) p.joinedAt = Date.now();
  if (!playersById.get(roomOwners.get(code)) || playersById.get(roomOwners.get(code)).room !== code) roomOwners.set(code, p.id);
  const tripod = getModeRoom(code).tripod;
  if (tripod.active && !tripod.line.includes(p.id)) { tripod.line.push(p.id); sendToRoom(code, { t: 'tripodLine', line: [...tripod.line] }); }
  if (!old || oldTopic !== topic) conn.subscribe(topic);
  sendWelcome(conn, p);
  if (isNew || oldTopic !== topic) queuePublish(topic, { t: 'join', ...publicPlayer(p) }, { except: [conn.id] });
  else queuePublish(topic, { t: 'profile', id: p.id, name: p.name, color: p.color, lv: p.lv, cos: p.cos, mon: p.mon, black: !!p.black, ghost666: !!p.ghost666, title: isOwner(p) ? 'OWNER' : '' }, { except: [conn.id] });
  if (oldRoom && oldRoom !== code) publishModes(oldRoom, room);
  publishModes(code, room);
}
function leavePlayer(conn, room) {
  const p = players.get(conn.id);
  if (!p) return;
  queuePublish(p.topic, { t: 'leave', id: p.id }, { except: [conn.id] });
  const tripod = getModeRoom(p.room).tripod, wasOwner = isOwner(p);
  if (tripod.active && (tripod.player === p.id || wasOwner)) { tripod.active = false; tripod.player = 0; tripod.line = []; sendToRoom(p.room, { t: 'tripodStop' }, conn.id); }
  else if (tripod.active) { tripod.line = tripod.line.filter(id => id !== p.id); sendToRoom(p.room, { t: 'tripodLine', line: [...tripod.line] }, conn.id); }
  players.delete(conn.id);
  playersById.delete(p.id);
  if (wasOwner) { roomOwners.delete(p.room); pickOwner(p.room); }
  publishModes(p.room, room);
}

export const room = {
  async onTick(realtimeRoom) {
    const now = Date.now(), counts = new Map();
    // Fan-out work happens on the tick, not in onMessage, so a slow publish cannot hold the realtime handler.
    for (let i = 0; i < 4 && pendingPublishes.length; i++) { const item = pendingPublishes.shift(); realtimeRoom.publish(item.topic, item.message, item.options); }
    // Coalesce movement snapshots here instead of making every onMessage wait on a fan-out publish.
    for (const p of players.values()) {
      if (!p.pendingState) continue;
      const state = p.pendingState; p.pendingState = null;
      realtimeRoom.publish(p.topic, { t: 'state', id: p.id, s: state }, { except: [p.connId] });
    }
    for (const p of players.values()) counts.set(p.room, (counts.get(p.room) || 0) + 1);
    for (const [code, modes] of modeRooms) {
      const state = modes.monster;
      if (state.phase !== 0 || !state.voteEndsAt || !(counts.get(code) || 0)) continue;
      if (now - state.voteLastBroadcast < 1000) continue;
      if (now >= state.voteEndsAt) { if (state.voteExpiredSent) continue; state.voteExpiredSent = true; }
      state.voteLastBroadcast = now;
      realtimeRoom.publish(topicFor(code), modeMessage(code, 'monster'));
    }
  },
  onWarning() {
    const roomCounts = Object.create(null);
    for (const p of players.values()) roomCounts[p.room] = (roomCounts[p.room] || 0) + 1;
    return { connectedSockets: connections.size, activePlayers: players.size, queuedFanout: pendingPublishes.length, roomCounts };
  },
  async onConnect(conn) {
    connections.set(conn.id, conn);
  },
  async onMessage(conn, message, realtimeRoom) {
    // Keep oversized client payloads out of the realtime isolate before parsing; normal game/RTC packets are far smaller.
    if (typeof message === 'string' && message.length > 50000) return;
    let input;
    try { input = typeof message === 'string' ? JSON.parse(message) : message; } catch { return; }
    if (!input || typeof input !== 'object' || typeof input.t !== 'string') return;
    if (input.t === 'hello') {
      joinPlayer(conn, input, realtimeRoom);
      return;
    }
    const p = players.get(conn.id);
    if (!p) return;
    if (input.t === 'room') {
      joinPlayer(conn, { ...input, ...publicPlayer(p), room: input.room }, realtimeRoom);
      return;
    }
    if (input.t === 'ping') {
      conn.send(presence());
      return;
    }
    const now = Date.now();
    if (now - p.msgAt >= 1000) { p.msgAt = now; p.msgCount = 0; }
    if (++p.msgCount > 70) return;
    if (input.t === 'ownerBringAll') {
      if (!isOwner(p) || now - (p.bringAllAt || 0) < 3000) return;
      p.bringAllAt = now;
      queuePublish(p.topic, { t: 'ownerBringAll', by: p.id });
      return;
    }
    if (input.t === 'tripodStart') {
      if (!isOwner(p) || now - (p.tripodStartAt || 0) < 2000) return;
      const candidates = roomPlayers(p.room); if (!candidates.length) return;
      const state = getModeRoom(p.room).tripod;
      state.active = true; state.player = candidates[Math.floor(Math.random() * candidates.length)].id; state.line = candidates.map(player => player.id).sort((a, b) => a - b); state.fireAt = 0; p.tripodStartAt = now;
      sendToRoom(p.room, { t: 'tripodStart', player: state.player, line: [...state.line] });
      return;
    }
    if (input.t === 'tripodStop') {
      if (!isOwner(p) || now - (p.tripodStopAt || 0) < 1000) return;
      p.tripodStopAt = now; const state = getModeRoom(p.room).tripod;
      if (state.active) { state.active = false; state.player = 0; state.line = []; sendToRoom(p.room, { t: 'tripodStop' }); }
      return;
    }
    if (input.t === 'tripodFire') {
      const state = getModeRoom(p.room).tripod, targetId = Number(input.id), target = playersById.get(targetId);
      if (!state.active || state.player !== p.id || !Number.isInteger(targetId) || !target || target.room !== p.room || target.id === p.id || now - state.fireAt < 700) return;
      state.fireAt = now; queuePublish(p.topic, { t: 'rip', id: target.id, by: p.id, how: 'rip' });
      return;
    }
    if (input.t === 'ghost666') {
      if (typeof input.on !== 'boolean' || p.ghost666 === input.on) return;
      p.ghost666 = input.on;
      queuePublish(p.topic, { t: 'ghost666', id: p.id, on: p.ghost666 });
      return;
    }
    if (input.t === 'ghost666Tag') {
      const targetId = Number(input.target), target = playersById.get(targetId);
      if (!p.ghost666 || !Number.isInteger(targetId) || !target || target.room !== p.room || target.id === p.id || now - (p.ghost666TagAt || 0) < 8000) return;
      p.ghost666TagAt = now;
      target.conn.send({ t: 'ghost666Scare', id: target.id, by: p.id });
      return;
    }
    if (input.t === 'chat') {
      const text = clampText(input.text, 180, realtimeRoom);
      if (text) queuePublish(p.topic, { t: 'chat', id: p.id, name: p.name, text }, { except: [conn.id] });
      return;
    }
    if (input.t === 'vote') {
      const kind = input.m, map = Number(input.map);
      if ((kind !== 'monster' && kind !== 'splash') || !Number.isInteger(map) || map < 0 || map > 2) return;
      const state = getModeRoom(p.room)[kind];
      if (state.phase !== 0) return;
      state.votesBy[p.id] = map;
      publishModes(p.room, realtimeRoom);
      return;
    }
    if (input.t === 'rtc') {
      const target = playersById.get(Number(input.to)), data = input.data;
      if (!target || target.room !== p.room || !data || typeof data !== 'object' || Array.isArray(data)) return;
      // RTC only relays these small, known signaling shapes; avoid serializing arbitrary nested client objects here.
      const d = data.description, c = data.candidate;
      const validDescription = d && typeof d === 'object' && typeof d.sdp === 'string' && d.sdp.length <= 42000 && ['offer', 'answer', 'pranswer', 'rollback'].includes(d.type);
      const validCandidate = c && typeof c === 'object' && typeof c.candidate === 'string' && c.candidate.length <= 2000;
      if (!validDescription && !validCandidate) return;
      target.conn.send({ t: 'rtc', from: p.id, data });
      return;
    }
    if (input.t === 'state') {
      if (!validState(input.s) || now - p.stateAt < 160) return;
      p.stateAt = now;
      p.pendingState = input.s;
      return;
    }
    if (input.t === 'profile') {
      p.name = clampText(input.name || p.name, 24, realtimeRoom) || 'Gilla';
      p.color = colorValue(input.color || p.color);
      p.black = !!input.black;
      if (typeof input.ghost666 === 'boolean') p.ghost666 = input.ghost666;
      p.lv = Math.max(1, Math.min(9999, Math.floor(Number(input.lv) || p.lv)));
      if (Array.isArray(input.cos)) p.cos = input.cos.slice(0, 9).map(n => Number.isFinite(Number(n)) ? Math.max(0, Math.min(999999, Math.floor(Number(n)))) : 0);
      p.mon = typeof input.mon === 'string' ? input.mon.slice(0, 32) : p.mon;
      queuePublish(p.topic, { t: 'profile', id: p.id, name: p.name, color: p.color, lv: p.lv, cos: p.cos, mon: p.mon, black: !!p.black, ghost666: !!p.ghost666, title: isOwner(p) ? 'OWNER' : '' }, { except: [conn.id] });
      return;
    }
    if (input.t === 'mute') {
      p.muted = !!input.muted;
      queuePublish(p.topic, { t: 'mute', id: p.id, muted: p.muted }, { except: [conn.id] });
      return;
    }
    if (input.t === 'ownerTool') {
      const right = ['banHammer', 'kickHammer', 'deathHammer', 'opPunch', 'knife', 'stabber', 'pistol', 'shotgun'];
      const left = ['freezeRay', 'telekinesis', 'noModsGun'];
      queuePublish(p.topic, { t: 'ownerTool', id: p.id, tool: right.includes(input.tool) ? input.tool : null, left: left.includes(input.left) ? input.left : null }, { except: [conn.id] });
      return;
    }
    if (input.t === 'stabKill') {
      if (!isOwner(p)) return;
      const target = playersById.get(Number(input.id));
      if (!target || target.room !== p.room || target.id === p.id || now - (p.stabAt || 0) < 450) return;
      p.stabAt = now;
      queuePublish(p.topic, { t: 'rip', id: target.id, by: p.id, how: 'stab' }, { except: [conn.id] });
      return;
    }
    if (input.t === 'morph' && input.k === 'HuggyWuggy' && !isOwner(p)) return;
    if (input.t === 'morph') p.morph = typeof input.k === 'string' ? input.k.slice(0, 32) : '';
    if (input.t === 'morph' || input.t === 'powers' || input.t === 'mako' || input.t === 'makoCaught') {
      const msg = { ...input, id: p.id, from: p.id };
      if (JSON.stringify(msg).length <= 45000) queuePublish(p.topic, msg, { except: [conn.id] });
      return;
    }
    if (!RELAY_TYPES.has(input.t)) return;
    const relay = { ...input, from: p.id };
    if (JSON.stringify(relay).length > 45000) return;
    queuePublish(p.topic, relay, { except: [conn.id] });
  },
  async onClose(conn, realtimeRoom) {
    connections.delete(conn.id);
    leavePlayer(conn, realtimeRoom);
  },
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/api/multiplayer-status' && request.method === 'GET') {
      return Response.json({ ok: true, transport: 'websim-realtime', players: players.size });
    }
    return new Response('Not found', { status: 404 });
  },
};
