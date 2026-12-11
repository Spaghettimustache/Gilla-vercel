// VR video for the movie theater. A VR headset can't show the YouTube page inside the 3D world, but it can play a
// plain video on the 3D screen. So the server asks YouTube for the video's stream the way YouTube's own apps do, and
// passes the bytes through (stream links only work for whoever asked for them, so the server has to fetch them itself).
//   GET /ytv?id=ID&info=1        -> { ok, muxed, video, audio, why }
//   GET /ytv?id=ID&f=muxed|video|audio  (with Range) -> the bytes, 206, in chunks
import { Readable } from 'node:stream';

const CLIENTS = [
  { name: 'ANDROID_VR', id: 28, version: '1.62.27', ua: 'com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    extra: { deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L' } },
  { name: 'IOS', id: 5, version: '20.10.4', ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    extra: { deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82' } },
  { name: 'ANDROID', id: 3, version: '19.44.38', ua: 'com.google.android.youtube/19.44.38 (Linux; U; Android 11) gzip',
    extra: { androidSdkVersion: 30, osName: 'Android', osVersion: '11' } },
];
const cache = new Map();   // id -> { at, info } (stream links last ~6 h)
const KEEP_MS = 3 * 60 * 60 * 1000, CHUNK = 4 * 1024 * 1024;

const height = f => f.height || parseInt(/(\d+)p/.exec(f.qualityLabel || '') ? /(\d+)p/.exec(f.qualityLabel)[1] : '0');
function choose(sd) {
  const direct = f => typeof f.url === 'string' && f.url.startsWith('https://');
  const mp4 = f => /^video\/mp4/.test(f.mimeType || ''), m4a = f => /^audio\/mp4/.test(f.mimeType || '');
  const muxed = (sd.formats || []).filter(f => direct(f) && mp4(f)).sort((a, b) => height(b) - height(a))[0] || null;
  const vids = (sd.adaptiveFormats || []).filter(f => direct(f) && mp4(f) && /avc1/.test(f.mimeType) && height(f) <= 720).sort((a, b) => height(b) - height(a) || (b.bitrate || 0) - (a.bitrate || 0));
  const auds = (sd.adaptiveFormats || []).filter(f => direct(f) && m4a(f)).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const pack = f => f && { url: f.url, mime: (f.mimeType || '').split(';')[0], len: Number(f.contentLength) || 0, h: height(f) };
  return { muxed: pack(muxed), video: pack(vids[0]), audio: pack(auds[0]) };
}
async function ask(id, c) {
  const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': c.ua, 'x-youtube-client-name': String(c.id), 'x-youtube-client-version': c.version, origin: 'https://www.youtube.com' },
    body: JSON.stringify({ videoId: id, contentCheckOk: true, racyCheckOk: true, context: { client: { clientName: c.name, clientVersion: c.version, hl: 'en', gl: 'US', ...c.extra } },
      playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } } }),
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error(c.name + ' ' + r.status);
  const d = await r.json(), st = d.playabilityStatus || {};
  if (st.status !== 'OK') throw new Error(c.name + ': ' + (st.reason || st.status || 'not playable'));
  const pick = choose(d.streamingData || {});
  if (!pick.muxed && !(pick.video && pick.audio)) throw new Error(c.name + ': no direct streams');
  return { ...pick, ua: c.ua, client: c.name, live: !!(d.videoDetails && d.videoDetails.isLive) };
}
async function streams(id, fresh = false) {
  const hit = cache.get(id);
  if (!fresh && hit && Date.now() - hit.at < KEEP_MS) return hit.info;
  const why = [];
  for (const c of CLIENTS) {
    try { const info = await ask(id, c); cache.set(id, { at: Date.now(), info }); if (cache.size > 200) cache.delete(cache.keys().next().value); return info; }
    catch (e) { why.push(e.message); }
  }
  const err = new Error(why.join(' | ') || 'no stream'); err.why = why; throw err;
}
// a byte range of the stream, in chunks of at most 4 MB (YouTube serves those fast; a whole file at once is slowed down)
async function upstream(fmt, ua, a, b, signal) {
  const end = Math.min(b, a + CHUNK - 1, fmt.len ? fmt.len - 1 : Infinity);
  const r = await fetch(fmt.url + '&range=' + a + '-' + (Number.isFinite(end) ? end : a + CHUNK - 1), { headers: { 'user-agent': ua }, signal });
  return { r, end };
}

export async function ytvHandle(req, res) {
  const q = new URL(req.url, 'http://x').searchParams, id = q.get('id') || '';
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
  if (!/^[\w-]{11}$/.test(id)) { res.writeHead(400); res.end(); return; }
  if (q.get('info')) {
    let out;
    try { const s = await streams(id); out = { ok: !s.live, muxed: !!s.muxed, video: !!s.video, audio: !!s.audio, h: (s.muxed || s.video || {}).h || 0, why: s.live ? 'LIVE STREAMS CAN\'T PLAY IN VR YET' : '' }; }
    catch (e) { console.warn('ytv', id, e.message); out = { ok: false, why: 'YOUTUBE WON\'T LET THIS VIDEO PLAY IN VR' }; }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)); return;
  }
  const f = q.get('f') === 'video' || q.get('f') === 'audio' ? q.get('f') : 'muxed';
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ''), a = m ? Number(m[1]) : 0, b = m && m[2] ? Number(m[2]) : Infinity;
  const ac = new AbortController(); res.on('close', () => ac.abort());
  for (let tryNo = 0; tryNo < 2; tryNo++) {
    let s; try { s = await streams(id, tryNo > 0); } catch { res.writeHead(404); res.end(); return; }
    const fmt = s[f] || (f === 'muxed' ? null : null);
    if (!fmt) { res.writeHead(404); res.end(); return; }
    let up; try { up = await upstream(fmt, s.ua, a, b, ac.signal); } catch { if (!res.headersSent) { res.writeHead(502); res.end(); } return; }
    const { r, end } = up;
    if (r.status === 403 || r.status === 410) { try { r.body?.cancel(); } catch { } continue; }   // (the link expired: ask again)
    if (!r.ok || !r.body) { res.writeHead(502); res.end(); return; }
    const got = Number(r.headers.get('content-length')) || 0, last = got ? a + got - 1 : end;
    const total = fmt.len || (Number.isFinite(end) && got < CHUNK ? last + 1 : '*');
    res.writeHead(206, { 'content-type': fmt.mime || 'video/mp4', 'accept-ranges': 'bytes', 'content-range': 'bytes ' + a + '-' + last + '/' + total, ...(got ? { 'content-length': String(got) } : {}), 'cache-control': 'no-store' });
    Readable.fromWeb(r.body).on('error', () => { try { res.destroy(); } catch { } }).pipe(res);
    return;
  }
  res.writeHead(403); res.end();
}
export { choose };
