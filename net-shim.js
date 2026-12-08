// Multiplayer outside WebSim: when GILLA_SERVER (config.js) is set, this gives the game the same
// WebsimSocket.joinRoom() it uses on WebSim, but backed by a WebSocket to our own game server (server/host.js).
// On WebSim itself (WebsimSocket already there) or with no server set, it does nothing.
(() => {
  const base = String(window.GILLA_SERVER || '').trim().replace(/\/+$/, '');
  if (!base || window.WebsimSocket) return;
  const url = (/^wss?:/i.test(base) ? base : base.replace(/^http/i, 'ws').replace(/^(?!ws)/i, 'wss://')) + '/ws';

  window.WebsimSocket = {
    joinRoom() {
      return new Promise(resolve => {
        let ws = null, left = false, ready = false, tries = 0, timer = 0;
        const channel = {
          onmessage: null, onclose: null, onreconnect: null,
          send(message) {
            if (!ws || ws.readyState !== 1) return;   // (dropped while reconnecting; the game says hello again after)
            ws.send(typeof message === 'string' ? message : JSON.stringify(message));
          },
          leave() { left = true; clearTimeout(timer); try { ws && ws.close(1000); } catch { } },
        };
        const open = () => {
          if (left) return;
          ws = new WebSocket(url);
          ws.onopen = () => {
            tries = 0;
            if (!ready) { ready = true; resolve(channel); }
            else channel.onreconnect?.();
          };
          ws.onmessage = event => channel.onmessage?.({ data: event.data });
          ws.onclose = event => {
            ws = null;
            // Left on purpose, or turned away by the server (room full / refused): tell the game and stop.
            if (left || event.code === 4001 || event.code === 1008) { if (ready) channel.onclose?.(event); return; }
            // Otherwise keep trying (a free server can take ~30-60s to wake up).
            timer = setTimeout(open, Math.min(10000, 1000 * 2 ** tries++));
          };
        };
        open();
      });
    },
  };
})();
