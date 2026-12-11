# Gilla WebXR

## The website (Vercel)
Static site — Vercel Framework Preset **Other**, no build command. `index.html` is the entry page; the map and
textures load from the asset site set in `config.js`.

## Multiplayer (Render, free)
`server/` is the game server: rooms, chat, voice-chat setup, game modes, and the owner rule
(the first player in a room is owner; when they leave, whoever has been there longest takes over).

- `server/room.js` — the room logic (the same file works as `server.js` on WebSim).
- `server/host.js` — runs it as a normal Node server with WebSockets (no packages needed).
- `render.yaml` — tells Render how to run it.

Once the server is up, put its address in `config.js`:

```js
window.GILLA_SERVER = 'https://YOUR-SERVER.onrender.com';
```

`net-shim.js` then connects the game to it. With `GILLA_SERVER` empty the game plays single-player.
Render's free plan sleeps after ~15 minutes idle; the first player then waits ~30–60 seconds while it wakes up.
