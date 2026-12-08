// Multiplayer outside WebSim: when GILLA_SERVER (config.js) is set, this gives the game the same
// WebsimSocket.joinRoom() it uses on WebSim, but backed by a WebSocket to our own game server (server/host.js).
// It also shows a small ONLINE / CONNECTING / OFFLINE badge in the top-right corner.
(() => {
  // ---- the status badge ----
  let badge = null, status = 'offline', note = '';
  const LOOK = {
    online: ['ONLINE', '#3dff7a'],
    connecting: ['CONNECTING...', '#ffd34d'],
    offline: ['OFFLINE', '#ff5050'],
  };
  function draw() {
    if (!badge) return;
    const [label, colour] = LOOK[status];
    badge.innerHTML = '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;vertical-align:1px;background:' + colour + ';box-shadow:0 0 6px ' + colour + '"></span>' + (note || label);
    badge.style.color = colour;
  }
  function setStatus(s, n = '') { status = s; note = n; draw(); }
  function mount() {
    badge = document.createElement('div');
    badge.id = 'netStatus';
    badge.setAttribute('aria-live', 'polite');
    badge.style.cssText = 'position:fixed;top:calc(10px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));z-index:40;' +
      'padding:5px 11px;border-radius:999px;background:rgba(0,0,0,.6);border:1px solid rgba(255,255,255,.15);' +
      'font:11px/1.4 Silkscreen,"Courier New",monospace;letter-spacing:1px;pointer-events:none;white-space:nowrap';
    document.body.appendChild(badge);
    draw();
  }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

  // ---- on WebSim: keep its own socket, just watch it for the badge ----
  if (window.WebsimSocket?.joinRoom) {
    const real = window.WebsimSocket.joinRoom.bind(window.WebsimSocket);
    window.WebsimSocket.joinRoom = (...args) => {
      setStatus('connecting');
      return real(...args).then(ch => {
        setStatus('online');
        const watch = (k, s) => { let fn = null; Object.defineProperty(ch, k, { configurable: true, get: () => fn, set: v => { fn = (...a) => { setStatus(s); return v?.(...a); }; } }); };
        try { watch('onclose', 'offline'); watch('onreconnect', 'online'); } catch { }
        return ch;
      }, e => { setStatus('offline'); throw e; });
    };
    return;
  }

  const base = String(window.GILLA_SERVER || '').trim().replace(/\/+$/, '');
  if (!base) { setStatus('offline', 'OFFLINE - NO SERVER SET'); return; }
  setStatus('connecting');   // (the game asks to join as soon as it loads)
  const url = (/^wss?:/i.test(base) ? base : base.replace(/^http/i, 'ws').replace(/^(?!ws)/i, 'wss://')) + '/ws';

  // the permanent owner's key: opening the game once with ?owner=KEY keeps it on this device (and takes it out of the address)
  try {
    const u = new URL(location.href), k = (u.searchParams.get('owner') || '').toLowerCase();
    if (/^[0-9a-f]{48}$/.test(k)) { localStorage.setItem('gilla.ownerKey', k); setTimeout(() => alert('This device is now the OWNER\'s.'), 300); }
    if (u.searchParams.has('owner')) { u.searchParams.delete('owner'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
  } catch { }
  const ownerKey = () => { try { const k = localStorage.getItem('gilla.ownerKey') || ''; return /^[0-9a-f]{48}$/.test(k) ? k : ''; } catch { return ''; } };
  function deviceId() {   // (this browser's own id: what the BAN HAMMER bans)
    try {
      let d = localStorage.getItem('gilla.netDevice');
      if (!/^[0-9a-f]{32}$/.test(d || '')) { d = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('gilla.netDevice', d); }
      return d;
    } catch { return ''; }
  }

  window.WebsimSocket = {
    joinRoom() {
      return new Promise(resolve => {
        let ws = null, left = false, ready = false, tries = 0, timer = 0, since = Date.now();
        const channel = {
          onmessage: null, onclose: null, onreconnect: null,
          send(message) {
            if (!ws || ws.readyState !== 1) return;   // (dropped while reconnecting; the game says hello again after)
            if (message && typeof message === 'object' && message.t === 'hello') message = { ...message, device: deviceId(), ownerKey: ownerKey() };
            ws.send(typeof message === 'string' ? message : JSON.stringify(message));
          },
          leave() { left = true; clearTimeout(timer); setStatus('offline'); try { ws && ws.close(1000); } catch { } },
        };
        const open = () => {
          if (left) return;
          // a free server sleeps when nobody's on: after a few seconds, say so
          setStatus('connecting', Date.now() - since > 5000 ? 'WAKING UP THE SERVER...' : '');
          ws = new WebSocket(url);
          ws.onopen = () => {
            tries = 0;
            setStatus('online');
            if (!ready) { ready = true; resolve(channel); }
            else channel.onreconnect?.();
          };
          ws.onmessage = event => channel.onmessage?.({ data: event.data });
          ws.onclose = event => {
            ws = null;
            // Left on purpose, or turned away by the server (room full / refused): tell the game and stop.
            if (left || event.code === 4001 || event.code === 1008) {
              setStatus('offline', event.code === 4001 ? 'OFFLINE - ROOM FULL' : '');
              if (ready) channel.onclose?.(event);
              return;
            }
            // Otherwise keep trying (a free server can take ~30-60s to wake up).
            if (status === 'online') since = Date.now();
            setStatus('connecting', Date.now() - since > 5000 ? 'WAKING UP THE SERVER...' : '');
            timer = setTimeout(open, Math.min(5000, 1000 * 2 ** tries++));
          };
        };
        open();
      });
    },
  };
})();
