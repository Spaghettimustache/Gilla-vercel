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
// ===== Owner: only the permanent owner (APE724), whoever holds the owner key; in any room, under any name. Nobody else.
const roomOwners = new Map();   // room code -> owner's player id
// The permanent owner (APE724): their devices hold a secret key (set once by opening the game with ?owner=KEY); only its
// SHA-256 is here. Whoever has it is the owner of any room they're in, whatever their name, every time they come back.
const OWNER_KEY_HASHES = new Set(['be117a0a7f835e17ae84b8b199a7016d7e869ceae029c4d8ef25be7b70fa2f75']);
async function isOwnerKey(key) {
  if (typeof key !== 'string' || !/^[0-9a-f]{48}$/.test(key)) return false;
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return OWNER_KEY_HASHES.has([...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''));
}
function setOwner(code, p) {   // hand the room to p (the one who had it is told it's gone)
  const old = playersById.get(roomOwners.get(code));
  if (old === p) return;
  roomOwners.set(code, p.id);
  if (old && old.room === code) {
    old.cape = false;
    old.conn.send({ t: 'owner', on: false });
    queuePublish(old.topic, { t: 'profile', id: old.id, name: old.name, color: old.color, lv: old.lv, cos: old.cos, mon: old.mon, black: !!old.black, ghost666: !!old.ghost666, title: '' }, { except: [old.connId] });
  }
}
const isOwner = p => !!p && !!p.permOwner;   // (the owner key's holder; nobody else is ever owner)
function pickOwner() { }   // (no first-joiner owners: nobody takes over when the owner goes)
function pickOwnerOld(code) {
  const current = playersById.get(roomOwners.get(code));
  if (current && current.room === code) return;
  const next = roomPlayers(code).sort((a, b) => (b.permOwner ? 1 : 0) - (a.permOwner ? 1 : 0) || a.joinedAt - b.joinedAt || a.id - b.id)[0];
  if (!next) { roomOwners.delete(code); return; }
  roomOwners.set(code, next.id);
  next.conn.send({ t: 'owner', on: true, role: 'owner' });   // (only called when the owner's gone: tell the new one)
  queuePublish(next.topic, { t: 'profile', id: next.id, name: next.name, color: next.color, lv: next.lv, cos: next.cos, mon: next.mon, black: !!next.black, ghost666: !!next.ghost666, title: 'OWNER' }, { except: [next.connId] });
}
// ===== Bans (by device, and the address it came from) and the owner's events (per room)
const bannedDevices = new Map(), bannedIps = new Map();   // key -> why
const EVENT_KINDS = new Set(['gold', 'punch', 'knife']);
const roomEvents = new Map();   // room code -> { kind, until, by }
function eventMessage(code) {
  const e = roomEvents.get(code);
  return e && e.until > Date.now() ? { t: 'event', kind: e.kind, left: e.until - Date.now(), by: e.by } : { t: 'event', kind: '' };
}
function isBanned(conn, device) {
  return (device && bannedDevices.get(device)) || (conn.ip && bannedIps.get(conn.ip)) || '';
}
// ===== FLOOR IS LAVA: a round per room. PLAY starts a 6 s countdown (anyone pressing PLAY in it, or in the round's first
//       20 s, is in); the lava then rises, faster and faster, for up to 200 s. Out = touched the lava; done = reached the flag
//       (in order, with bolts: 500, 300, then 150). Over when time's up or nobody's left climbing; the room's told each change.
const LAVA_COUNTDOWN = 6000, LAVA_LENGTH = 200000, LAVA_LATE = 20000, LAVA_PRIZES = [500, 300, 150], LAVA_FASTEST = 40000;   // (six levels: nobody's up it in under 40 s)
// ---- RUSSIAN ROULETTE (the card room off the movie theater): up to 8 gorillas round a table and one revolver, 6
//      chambers, 1 bullet. Starts 20 s after a second player sits down; the gun spins on the table to pick who goes
//      first. On your turn (15 s): use any items you hold, then shoot yourself (a click earns a star) or spend a star
//      to shoot someone else. A bang knocks that gorilla out (unless they're shielded), the gun is reloaded and spun,
//      and everyone left gets another item. Last one standing wins bolts. The server holds the gun: nobody can cheat.
const RR_MAX = 8, RR_COUNTDOWN = 20000, RR_TURN = 15000, RR_AFTER = 2900, RR_INTRO = 5200, RR_OVER = 10000, RR_PRIZE = 500, RR_CHAMBERS = 6, RR_HOLD = 4;
// LIGHTS OUT: once a game (after 1 to 3 shots, while 3 or more are left) the lights go out instead of the next turn. One of them,
// picked at random and told only themselves, is the murderer: in the 12 s of dark they can kill anyone at the table (a shield
// still saves you). Then the flash, the lights come back on, and nobody knows who did it. No pick: the lights come back on.
const RR_DARK = 12000, RR_DARK_FLASH = 4500;
const RR_ITEMS = ['peek', 'spin', 'cuffs', 'shield', 'free', 'banana'];
const RR_ITEM_NAME = { peek: 'MAGNIFIER', spin: 'RESPIN', cuffs: 'HANDCUFFS', shield: 'SHIELD', free: 'FREE SHOT', banana: 'BANANA' };
const rrGames = new Map();   // room code -> game
const rrWins = new Map();    // name -> wins (the Hall of Fame, while the server runs)
function rrGame(code) { let G = rrGames.get(code); if (!G) { G = { phase: 'lobby', startsAt: 0, turn: null, turnEndsAt: 0, nextAt: 0, pendingNext: null, overAt: 0, seats: [], waiting: new Set(), pulls: 0, bullet: 0, last: null, lastN: 0, item: null, itemN: 0, intro: null, winner: null, round: 0, feed: [], shots: 0, darkAfter: 0, darkDone: false, dark: null, darkN: 0, murder: null, murderN: 0 }; rrGames.set(code, G); } return G; }
function rrSpin(G) { G.pulls = 0; G.bullet = Math.floor(Math.random() * RR_CHAMBERS); }
function rrFeed(G, text) { G.feed.push(text); if (G.feed.length > 6) G.feed.shift(); }
function rrDeal(G, n) { for (const s of G.seats) if (s.alive) for (let i = 0; i < n && s.items.length < RR_HOLD; i++) s.items.push(RR_ITEMS[Math.floor(Math.random() * RR_ITEMS.length)]); }
function rrHall() { return [...rrWins].sort((a, b) => b[1] - a[1]).slice(0, 6); }
function rrMessage(code) {
  const G = rrGames.get(code), now = Date.now();
  if (!G) return { t: 'rr', phase: 'lobby', players: [], max: RR_MAX, hall: rrHall(), feed: [] };
  return { t: 'rr', phase: G.phase, max: RR_MAX, round: G.round, startsLeft: Math.max(0, G.startsAt - now), turn: G.nextAt ? null : G.turn, turnLeft: G.turn && !G.nextAt ? Math.max(0, G.turnEndsAt - now) : 0,
    pulls: G.pulls, chambers: RR_CHAMBERS, players: G.seats.map(s => [s.id, s.name, s.seat, s.alive ? 1 : 0, s.stars, s.items, s.shield ? 1 : 0, s.free ? 1 : 0, s.skip ? 1 : 0]),
    waiting: [...G.waiting], winner: G.winner, last: G.last, item: G.item, intro: G.intro && now < G.intro.until ? { first: G.intro.first, n: G.intro.n, left: G.intro.until - now } : null,
    dark: G.dark ? { n: G.dark.n, left: Math.max(0, G.dark.until - now) } : null, murder: G.murder,   // (never who the murderer is)
    prize: RR_PRIZE, hall: rrHall(), feed: G.feed };
}
function rrTell(code) { queuePublish(topicFor(code), rrMessage(code)); }
function rrAliveSeats(G) { return G.seats.filter(s => s.alive).sort((a, b) => a.seat - b.seat); }
function rrNextAfter(G, id, consume = true) {   // the next gorilla round the table (handcuffed ones lose that turn)
  const alive = rrAliveSeats(G); if (!alive.length) return null;
  const cur = G.seats.find(s => s.id === id); let at = cur ? cur.seat : -1;
  for (let k = 0; k < alive.length + 1; k++) {
    const nx = alive.find(s => s.seat > at) || alive[0];
    if (nx.skip && nx.id !== id && alive.length > 1) { if (consume) { nx.skip = false; rrFeed(G, nx.name + ' IS CUFFED: TURN SKIPPED'); } at = nx.seat; continue; }
    return nx.id;
  }
  return alive[0].id;
}
function rrSit(G, p) {
  if (G.seats.some(s => s.id === p.id)) return true;
  if (G.seats.length >= RR_MAX) return false;
  let seat = 0; while (G.seats.some(s => s.seat === seat)) seat++;
  G.seats.push({ id: p.id, name: String(p.name || 'GORILLA').slice(0, 16), seat, alive: true, stars: 0, items: [], shield: false, free: false, skip: false }); return true;
}
function rrFire(code, G, shooterId, targetId, now) {
  const s = G.seats.find(x => x.id === shooterId), t = G.seats.find(x => x.id === targetId);
  if (!s || !t || !t.alive) return false;
  let freeShot = false;
  if (t !== s) { if (s.free) { s.free = false; freeShot = true; } else if (s.stars < 1) return false; else s.stars--; }
  const bang = G.pulls === G.bullet; G.pulls++; G.shots = (G.shots || 0) + 1;
  let saved = false;
  if (bang) {
    if (t.shield) { t.shield = false; saved = true; rrFeed(G, 'BANG! ' + t.name + "'S SHIELD SAVED THEM"); }
    else { t.alive = false; t.items = []; rrFeed(G, t === s ? 'BANG! ' + t.name + ' SHOT THEMSELF' : 'BANG! ' + s.name + ' KNOCKED OUT ' + t.name); }
    rrSpin(G);
    if (!saved && rrAliveSeats(G).length > 1) rrDeal(G, 1);   // (the survivors get another item)
  } else if (t === s) s.stars = Math.min(9, s.stars + 1);
  else rrFeed(G, '*CLICK* ' + s.name + ' MISSED ' + t.name);
  G.last = { n: ++G.lastN, by: s.id, target: t.id, bang, saved, free: freeShot };
  G.pendingNext = rrNextAfter(G, s.id); G.nextAt = now + RR_AFTER; G.turnEndsAt = 0;
  rrTell(code); return true;
}
function rrLightsOut(code, G, alive, now) {   // the lights go out: one of them (only they're told) is the murderer
  const m = alive[Math.floor(Math.random() * alive.length)];
  G.darkDone = true; G.turn = null; G.dark = { n: ++G.darkN, murderer: m.id, until: now + RR_DARK };
  rrFeed(G, 'THE LIGHTS WENT OUT...');
  const who = [...players.values()].find(q => q.id === m.id && q.room === code); if (who) who.conn.send({ t: 'rrMurderer', n: G.dark.n });
  rrTell(code);
}
function rrLightsOn(code, G, now, text) { G.dark = null; G.nextAt = now + 1500; rrFeed(G, text || 'THE LIGHTS CAME BACK ON. NOBODY DIED'); rrTell(code); }
function rrMurder(code, G, p, targetId, now) {   // the murderer's pick, in the dark
  if (!G.dark || G.dark.murderer !== p.id) return;
  const s = G.seats.find(x => x.id === p.id), t = G.seats.find(x => x.id === targetId);
  if (!s || !s.alive || !t || !t.alive || t === s) return;
  let saved = false;
  if (t.shield) { t.shield = false; saved = true; rrFeed(G, 'BANG! IN THE DARK... ' + t.name + "'S SHIELD SAVED THEM"); }
  else { t.alive = false; t.items = []; rrFeed(G, 'BANG! ' + t.name + ' WAS MURDERED IN THE DARK. WHO DID IT?'); if (rrAliveSeats(G).length > 1) rrDeal(G, 1); }
  G.murder = { n: ++G.murderN, target: t.id, saved };
  G.dark = null; G.nextAt = now + RR_AFTER + RR_DARK_FLASH;
  if (G.pendingNext === t.id && !saved) G.pendingNext = rrNextAfter(G, t.id, false);
  rrTell(code);
}
function rrUse(code, G, p, i, conn, now) {   // an item, on your turn (it doesn't end your turn)
  const s = G.seats.find(x => x.id === p.id); if (!s || !s.alive) return;
  const it = s.items[i]; if (!it) return;
  const extra = {};
  if (it === 'shield' && s.shield) return; if (it === 'free' && s.free) return;
  s.items.splice(i, 1);
  if (it === 'peek') conn.send({ t: 'rrPeek', live: G.pulls === G.bullet });
  else if (it === 'spin') rrSpin(G);
  else if (it === 'cuffs') { const nx = rrAliveSeats(G).filter(x => x.id !== s.id); const after = nx.find(x => x.seat > s.seat) || nx[0]; if (after) { after.skip = true; extra.target = after.id; } }
  else if (it === 'shield') s.shield = true;
  else if (it === 'free') s.free = true;
  else if (it === 'banana') { const live = G.pulls === G.bullet; extra.live = live; G.pulls++; if (live) rrSpin(G); }
  rrFeed(G, s.name + ' USED ' + RR_ITEM_NAME[it] + (it === 'banana' ? (extra.live ? ': THE BULLET FLEW OUT!' : ': A BLANK FLEW OUT') : extra.target ? ' ON ' + (G.seats.find(x => x.id === extra.target) || {}).name : ''));
  G.item = { n: ++G.itemN, by: s.id, item: it, ...extra };
  G.turnEndsAt = Math.min(now + 20000, G.turnEndsAt + 4000);
  rrTell(code);
}
function rrDrop(code, id) {   // someone left the table (or the room, or the server)
  const G = rrGames.get(code); if (!G) return;
  G.waiting.delete(id);
  const i = G.seats.findIndex(s => s.id === id); if (i < 0) { rrTell(code); return; }
  if (G.phase === 'play') {
    const me = G.seats[i]; if (me.alive) rrFeed(G, me.name + ' LEFT THE TABLE');
    me.alive = false; me.left = true; me.items = [];
    if (G.dark && G.dark.murderer === id) { G.dark = null; G.nextAt = Date.now() + 1500; rrFeed(G, 'THE LIGHTS CAME BACK ON. NOBODY DIED'); }
    if (G.turn === id && !G.nextAt) { G.pendingNext = rrNextAfter(G, id, false); G.nextAt = Date.now() + 400; }
    else if (G.pendingNext === id) G.pendingNext = rrNextAfter(G, id, false);
  } else G.seats.splice(i, 1);
  rrTell(code);
}
function rrTick(now) {
  for (const [code, G] of rrGames) {
    if (!roomPlayers(code).length) { rrGames.delete(code); continue; }
    if (G.phase === 'lobby' && G.seats.length >= 2) { G.phase = 'countdown'; G.startsAt = now + RR_COUNTDOWN; rrTell(code); }
    else if (G.phase === 'countdown') {
      if (G.seats.length < 2) { G.phase = 'lobby'; G.startsAt = 0; rrTell(code); }
      else if (now >= G.startsAt) {
        G.phase = 'play'; G.round++; G.winner = null; G.last = null; G.item = null; G.feed = [];
        for (const s of G.seats) { s.alive = true; s.stars = 0; s.items = []; s.shield = s.free = s.skip = false; }
        rrDeal(G, 2); rrSpin(G);
        G.shots = 0; G.darkDone = false; G.darkAfter = 1 + Math.floor(Math.random() * 3); G.dark = null; G.murder = null;
        const alive = rrAliveSeats(G), first = alive[Math.floor(Math.random() * alive.length)].id;
        G.turn = null; G.pendingNext = first; G.nextAt = now + RR_INTRO; G.intro = { first, n: G.round, until: now + RR_INTRO };   // (the gun spins on the table to pick)
        rrFeed(G, 'ROUND ' + G.round + ': ' + alive.length + ' GORILLAS, 2 ITEMS EACH');
        rrTell(code);
      }
    } else if (G.phase === 'play') {
      if (G.dark) { if (now >= G.dark.until) rrLightsOn(code, G, now); continue; }   // (in the dark: waiting on the murderer)
      if (G.nextAt && now >= G.nextAt) {
        G.nextAt = 0; G.intro = null; const alive = rrAliveSeats(G);
        if (alive.length <= 1) {
          G.phase = 'over'; G.overAt = now; G.turn = null; G.winner = alive[0] ? alive[0].id : null;
          if (alive[0]) { rrWins.set(alive[0].name, (rrWins.get(alive[0].name) || 0) + 1); rrFeed(G, alive[0].name + ' WINS ' + RR_PRIZE + ' BOLTS!'); if (rrWins.size > 200) rrWins.delete(rrWins.keys().next().value); }
          const w = alive[0] && [...players.values()].find(p => p.id === alive[0].id && p.room === code);
          if (w) w.conn.send({ t: 'gift', n: RR_PRIZE, by: 'RUSSIAN ROULETTE' });
        } else if (!G.darkDone && alive.length >= 3 && G.shots >= G.darkAfter) { rrLightsOut(code, G, alive, now); continue; }
        else { G.turn = alive.some(s => s.id === G.pendingNext) ? G.pendingNext : alive[0].id; G.turnEndsAt = now + RR_TURN; }
        rrTell(code);
      } else if (G.turn && !G.nextAt && now >= G.turnEndsAt) rrFire(code, G, G.turn, G.turn, now);   // (out of time: it goes off at yourself)
    } else if (G.phase === 'over' && now - G.overAt > RR_OVER) {   // back to the lobby: the same table, plus whoever was waiting
      G.seats = G.seats.filter(s => !s.left); for (const s of G.seats) { s.alive = true; s.stars = 0; s.items = []; s.shield = s.free = s.skip = false; }
      for (const id of G.waiting) { const p = [...players.values()].find(q => q.id === id && q.room === code); if (p) rrSit(G, p); }
      G.waiting.clear(); G.phase = 'lobby'; G.winner = null; G.last = null; G.item = null; G.turn = null; G.dark = null; rrTell(code);
    }
  }
}
// ---- the movie theater: what's on its screen, per room (anyone can pick; everyone in the room sees the same)
const roomTv = new Map();   // room code -> { id, title, by, startedAt }
function tvMessage(code) { const T = roomTv.get(code); return T ? { t: 'tv', id: T.id, title: T.title, by: T.by, at: Date.now() - T.startedAt } : { t: 'tv', id: '' }; }
const lavaRounds = new Map();   // room code -> { phase, round, startsAt, endsAt, overAt, players: Map(id -> { state, place }) }
let lavaRoundNo = 0;
function lavaMessage(code) {
  const L = lavaRounds.get(code), now = Date.now();
  if (!L) return { t: 'lava', phase: 0, round: 0, players: [] };
  return { t: 'lava', phase: L.phase, round: L.round, startsLeft: L.startsAt - now, endsLeft: L.endsAt - now, players: [...L.players].map(([id, s]) => [id, s.state, s.place]) };
}
function lavaTell(code) { queuePublish(topicFor(code), lavaMessage(code)); }
function lavaDrop(p) {   // someone's gone (left the room or the server): out of the round
  const L = lavaRounds.get(p.room); if (!L || !L.players.has(p.id)) return;
  const me = L.players.get(p.id); if (me.state === 'in') { L.players.delete(p.id); lavaTell(p.room); }
}
function lavaTick(now) {
  if (now - (lavaTick.tvAt || 0) > 5000) { lavaTick.tvAt = now; for (const code of [...roomTv.keys()]) if (!roomPlayers(code).length) roomTv.delete(code); }   // (an empty room's screen goes off)
  for (const [code, L] of lavaRounds) {
    if (!roomPlayers(code).length) { lavaRounds.delete(code); continue; }
    if (L.phase === 1 && now >= L.startsAt) { L.phase = 2; lavaTell(code); }
    else if (L.phase === 2 && (now >= L.endsAt || ![...L.players.values()].some(s => s.state === 'in'))) { L.phase = 3; L.overAt = now; lavaTell(code); }
    else if (L.phase === 3 && now - L.overAt > 9000) { lavaRounds.delete(code); lavaTell(code); }
  }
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
  const device = typeof input.device === 'string' ? input.device.slice(0, 64) : old?.device || '';
  const why = isBanned(conn, device);
  if (why) { conn.send({ t: 'banned', why }); conn.close(1008, 'Banned'); return; }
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
  p.device = device;
  if (typeof input.permOwner === 'boolean') p.permOwner = input.permOwner;
  players.set(conn.id, p);
  playersById.set(p.id, p);
  if (oldRoom && oldRoom !== code) { lavaDrop({ ...p, room: oldRoom }); rrDrop(oldRoom, p.id); }
  if (oldRoom && oldRoom !== code && roomOwners.get(oldRoom) === p.id) { roomOwners.delete(oldRoom); pickOwner(oldRoom); }
  if (oldRoom && oldRoom !== code) p.joinedAt = Date.now();
  // (owner: only the permanent owner, by their key: see isOwner)
  const tripod = getModeRoom(code).tripod;
  if (tripod.active && !tripod.line.includes(p.id)) { tripod.line.push(p.id); sendToRoom(code, { t: 'tripodLine', line: [...tripod.line] }); }
  if (!old || oldTopic !== topic) conn.subscribe(topic);
  sendWelcome(conn, p);
  if (roomEvents.has(code)) conn.send(eventMessage(code));
  if (lavaRounds.has(code)) conn.send(lavaMessage(code));
  if (roomTv.has(code)) conn.send(tvMessage(code));
  if (rrGames.has(code)) conn.send(rrMessage(code));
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
  for (const other of players.values()) if (other.tkBy === p.id) { other.tkBy = 0; other.conn.send({ t: 'tk', id: other.id, on: 0, v: [0, 0, 0] }); }
  lavaDrop(p); rrDrop(p.room, p.id);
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
    lavaTick(now); rrTick(now);
    for (const [code, e] of roomEvents) if (e.until <= now || !counts.get(code)) { roomEvents.delete(code); realtimeRoom.publish(topicFor(code), { t: 'event', kind: '' }); }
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
      input.permOwner = await isOwnerKey(input.ownerKey);
      delete input.ownerKey;
      joinPlayer(conn, input, realtimeRoom);
      return;
    }
    const p = players.get(conn.id);
    if (!p) return;
    if (input.t === 'room') {
      joinPlayer(conn, { ...input, ...publicPlayer(p), permOwner: !!p.permOwner, room: input.room }, realtimeRoom);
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
    // ---- the owner's tools (only the room's owner; the target must be someone else in the same room) ----
    const targetOf = () => { const t = playersById.get(Number(input.id)); return t && t.room === p.room && t.id !== p.id ? t : null; };
    const vec = v => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) <= 10000) ? v.map(Number) : null;
    if (input.t === 'ownerBan' || input.t === 'ownerKick') {
      const target = targetOf();
      if (!isOwner(p) || !target || now - (p.hammerAt || 0) < 800) return;
      p.hammerAt = now;
      if (input.t === 'ownerBan') {
        const why = clampText(input.why || 'BAN HAMMER', 40, realtimeRoom) || 'BAN HAMMER';
        if (target.device) bannedDevices.set(target.device, why);
        if (target.conn.ip && target.conn.ip !== conn.ip) bannedIps.set(target.conn.ip, why);   // (not the owner's own Wi-Fi)
        target.conn.send({ t: 'banned', why });
      } else target.conn.send({ t: 'kicked', by: p.name });
      queuePublish(p.topic, { t: 'smite', id: target.id }, { except: [target.connId] });
      setTimeout(() => target.conn.close(1008, input.t === 'ownerBan' ? 'Banned' : 'Kicked'), 400);
      return;
    }
    if (input.t === 'ownerDeath') {
      const target = targetOf();
      if (!isOwner(p) || !target || now - (p.hammerAt || 0) < 500) return;
      p.hammerAt = now;
      target.conn.send({ t: 'smitten', by: p.id });
      queuePublish(p.topic, { t: 'smite', id: target.id }, { except: [target.connId] });
      return;
    }
    if (input.t === 'ownerHit' || input.t === 'mayhemHit') {
      const target = targetOf(), v = vec(input.v) || [0, 2, 0], at = vec(input.at);
      const mayhem = input.t === 'mayhemHit' && roomEvents.get(p.room)?.kind === 'punch';
      if (!target || !(mayhem || isOwner(p)) || now - (p.punchAt || 0) < 300) return;
      p.punchAt = now;
      queuePublish(p.topic, { t: 'hit', id: target.id, by: p.id, v, at, dmg: mayhem ? 100 : 60 }, { except: [conn.id] });
      return;
    }
    if (input.t === 'ownerCut' || input.t === 'massacreCut') {
      const target = targetOf(), massacre = input.t === 'massacreCut' && roomEvents.get(p.room)?.kind === 'knife';
      if (!target || !(massacre || isOwner(p)) || now - (p.cutAt || 0) < 350) return;
      p.cutAt = now;
      target.conn.send({ t: 'cutYou', id: target.id, by: p.id, at: vec(input.at), v: vec(input.v), n: vec(input.n), dmg: 45 });
      queuePublish(p.topic, { t: 'kblood', id: p.id, a: 0.3 }, { except: [conn.id] });
      return;
    }
    if (input.t === 'gunFire') {
      if (!['pistol', 'shotgun'].includes(input.gun) || now - (p.fireAt || 0) < 120) return;
      p.fireAt = now;
      queuePublish(p.topic, { t: 'gunFire', id: p.id, gun: input.gun, from: vec(input.from), dir: vec(input.dir) }, { except: [conn.id] });
      return;
    }
    if (input.t === 'gunHit') {
      const target = targetOf(), at = vec(input.at), dir = vec(input.dir);
      if (!target || !at || !dir || !['pistol', 'shotgun'].includes(input.gun)) return;
      if ((p.hitCount = now - (p.hitWindow || 0) < 1000 ? (p.hitCount || 0) + 1 : (p.hitWindow = now, 1)) > 12) return;
      const zone = ['head', 'torso', 'armL', 'armR'].includes(input.zone) ? input.zone : 'torso';
      target.conn.send({ t: 'shotYou', id: target.id, by: p.id, gun: input.gun, zone, at, dir });
      return;
    }
    if (input.t === 'ownerFreeze') {
      const target = targetOf();
      if (!isOwner(p) || !target || now - (target.frozenAt || 0) < 1000) return;
      target.frozenAt = now;
      queuePublish(p.topic, { t: 'freeze', id: target.id, by: p.id, s: 6 });
      return;
    }
    if (input.t === 'ownerTk') {
      const target = targetOf();
      if (!isOwner(p) || !target) return;
      if (input.on) { target.tkBy = p.id; queuePublish(p.topic, { t: 'tk', id: target.id, on: 1, by: p.id }); }
      else if (target.tkBy === p.id) { target.tkBy = 0; queuePublish(p.topic, { t: 'tk', id: target.id, on: 0, v: vec(input.v) || [0, 0, 0] }); }
      return;
    }
    if (input.t === 'ownerTkPos') {
      const target = targetOf(), pos = vec(input.p);
      if (!isOwner(p) || !target || target.tkBy !== p.id || !pos) return;
      target.conn.send({ t: 'tkPos', id: target.id, p: pos });
      return;
    }
    if (input.t === 'ownerNoMods') {
      const target = targetOf();
      if (!isOwner(p) || !target) return;
      target.conn.send({ t: 'noMods', on: true });
      queuePublish(p.topic, { t: 'zapped', id: target.id }, { except: [target.connId] });
      return;
    }
    if (input.t === 'eventStart') {
      if (!isOwner(p) || !EVENT_KINDS.has(input.kind) || now - (p.eventAt || 0) < 1000) return;
      p.eventAt = now;
      const minutes = [1, 3, 5, 10].includes(Number(input.minutes)) ? Number(input.minutes) : 3;
      roomEvents.set(p.room, { kind: input.kind, until: now + minutes * 60000, by: p.name });
      queuePublish(p.topic, eventMessage(p.room));
      return;
    }
    if (input.t === 'eventStop') {
      if (!isOwner(p) || !roomEvents.has(p.room)) return;
      roomEvents.delete(p.room);
      queuePublish(p.topic, { t: 'event', kind: '' });
      return;
    }
    if (input.t === 'rrJoin') {   // sit at the roulette table (or wait for the next game)
      const G = rrGame(p.room);
      if (G.seats.some(s => s.id === p.id)) { conn.send(rrMessage(p.room)); return; }
      if (G.phase === 'play' || G.phase === 'over') { if (G.seats.length + G.waiting.size < RR_MAX) G.waiting.add(p.id); else conn.send({ t: 'error', msg: 'THE TABLE IS FULL (8 MAX)' }); rrTell(p.room); return; }
      if (!rrSit(G, p)) conn.send({ t: 'error', msg: 'THE TABLE IS FULL (8 MAX)' });
      rrTell(p.room); return;
    }
    if (input.t === 'rrLeave') { rrDrop(p.room, p.id); return; }
    if (input.t === 'rrItem') {
      const G = rrGames.get(p.room);
      if (!G || G.phase !== 'play' || G.turn !== p.id || G.nextAt) return;
      rrUse(p.room, G, p, Math.floor(Number(input.i)), conn, now); return;
    }
    if (input.t === 'rrMurder') {   // the murderer's pick, in the dark
      const G = rrGames.get(p.room);
      if (!G || G.phase !== 'play') return;
      rrMurder(p.room, G, p, Number(input.target), now); return;
    }
    if (input.t === 'rrShoot') {
      const G = rrGames.get(p.room);
      if (!G || G.phase !== 'play' || G.turn !== p.id || G.nextAt) return;
      rrFire(p.room, G, p.id, input.target === 'self' ? p.id : Number(input.target), now); return;
    }
    if (input.t === 'tvPlay' || input.t === 'tvStop') {   // the movie theater's screen
      if (now - (p.tvAt || 0) < 1500) return; p.tvAt = now;
      if (input.t === 'tvStop') { roomTv.delete(p.room); queuePublish(p.topic, { t: 'tv', id: '', by: p.name }); return; }
      const id = String(input.id || ''); if (!/^[\w-]{11}$/.test(id)) return;
      roomTv.set(p.room, { id, title: String(input.title || '').replace(/[\u0000-\u001f]/g, '').slice(0, 120), by: p.name, startedAt: now - Math.max(0, Math.min(36e6, Number(input.from) || 0) * 1000) });
      queuePublish(p.topic, tvMessage(p.room));
      return;
    }
    if (input.t === 'lavaJoin') {
      let L = lavaRounds.get(p.room);
      if (L && L.phase === 2 && now - L.startsAt > LAVA_LATE) { conn.send({ t: 'error', msg: 'LAVA ROUND ON: WAIT FOR THE NEXT' }); conn.send(lavaMessage(p.room)); return; }
      if (!L || L.phase === 3) { L = { phase: 1, round: ++lavaRoundNo, startsAt: now + LAVA_COUNTDOWN, endsAt: now + LAVA_COUNTDOWN + LAVA_LENGTH, overAt: 0, players: new Map() }; lavaRounds.set(p.room, L); }
      const me = L.players.get(p.id);
      if (!me || me.state === 'left') L.players.set(p.id, { state: 'in', place: 0 });
      lavaTell(p.room);
      return;
    }
    if (input.t === 'lavaOut' || input.t === 'lavaDone' || input.t === 'lavaLeave') {
      const L = lavaRounds.get(p.room), me = L && L.players.get(p.id);
      if (!me || me.state !== 'in' || L.phase === 3) return;
      if (input.t === 'lavaDone') {
        if (L.phase !== 2 || now - L.startsAt < LAVA_FASTEST) return;   // (nobody climbs it that fast)
        const place = [...L.players.values()].filter(s => s.state === 'done').length + 1;
        me.state = 'done'; me.place = place;
        const n = LAVA_PRIZES[Math.min(place, LAVA_PRIZES.length) - 1];
        conn.send({ t: 'gift', n, by: 'FLOOR IS LAVA' });
      } else if (input.t === 'lavaOut') me.state = 'out';
      else L.players.delete(p.id);
      lavaTell(p.room);
      return;
    }
    if (input.t === 'unbanAll') {   // the owner lifts every ban (devices and Wi-Fi)
      if (!isOwner(p)) return;
      const n = bannedDevices.size + bannedIps.size; bannedDevices.clear(); bannedIps.clear();
      conn.send({ t: 'unbanned', n });
      return;
    }
    if (input.t === 'announce') {   // the owner's announcement: everyone in the room (the owner too) gets the banner
      const text = clampText(input.text, 80, realtimeRoom).toUpperCase();
      if (!isOwner(p) || !text || now - (p.announceAt || 0) < 2500) return;
      p.announceAt = now;
      queuePublish(p.topic, { t: 'announce', id: p.id, by: p.name, text });
      return;
    }
    if (input.t === 'giveBolts') {   // the owner gives a player (or themselves) 1000 bolts, no more than one gift a second
      const target = Number(input.id) === p.id ? p : targetOf();
      if (!isOwner(p) || !target || now - (p.giftAt || 0) < 1000) return;
      p.giftAt = now;
      target.conn.send({ t: 'gift', n: 1000, by: p.name });
      return;
    }
    if (input.t === 'cape') {   // the owner's ROYAL CAPE: only the owner may wear it, and everyone sees it
      const on = isOwner(p) && !!input.on;
      if (on === !!p.cape) return;
      p.cape = on;   // (kept to the owner: nobody else is sent it)
      return;
    }
    if (input.t === 'mods') {   // (the only part others see: RGB fur)
      const rgb = !!(input.m && typeof input.m === 'object' && input.m.rgb);
      if (rgb !== !!p.rgb) {   // (only the room's owner is shown other players' RGB)
        p.rgb = rgb;
        for (const owner of roomPlayers(p.room)) if (isOwner(owner) && owner.id !== p.id) owner.conn.send({ t: 'rgb', id: p.id, on: rgb });
      }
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
    if (input.t === 'm32' && input.a === 'rgb') return;   // (RGB is the owner's, and only they see it)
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
