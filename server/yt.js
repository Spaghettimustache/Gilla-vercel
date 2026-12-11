// YouTube search for the movie theater, with no API key: the server asks YouTube the way its own web page does and
// picks the videos out of the answer. GET /yt?q=words -> [{ id, title, channel, len, thumb }] (up to 20).
const cache = new Map();   // query -> { at, list }
const CACHE_MS = 10 * 60 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const text = t => !t ? '' : typeof t.simpleText === 'string' ? t.simpleText : Array.isArray(t.runs) ? t.runs.map(r => r.text || '').join('') : '';

// every videoRenderer anywhere in YouTube's answer, in order
function pickVideos(data, most = 20) {
  const out = [], seen = new Set(), stack = [data];
  while (stack.length && out.length < most) {
    const o = stack.pop();
    if (!o || typeof o !== 'object') continue;
    const v = o.videoRenderer;
    if (v && typeof v.videoId === 'string' && /^[\w-]{11}$/.test(v.videoId) && !seen.has(v.videoId)) {
      seen.add(v.videoId);
      out.push({
        id: v.videoId,
        title: text(v.title).slice(0, 140),
        channel: text(v.ownerText || v.longBylineText || v.shortBylineText).slice(0, 80),
        len: text(v.lengthText) || (v.badges ? 'LIVE' : ''),
        thumb: 'https://i.ytimg.com/vi/' + v.videoId + '/mqdefault.jpg',
      });
      continue;
    }
    // (children pushed in reverse so the top result is found first)
    const vals = Array.isArray(o) ? o : Object.values(o);
    for (let i = vals.length - 1; i >= 0; i--) if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
  }
  return out;
}

async function viaApi(q) {   // YouTube's own search call (JSON)
  const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    body: JSON.stringify({ query: q, params: 'EgIQAQ%3D%3D', context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'en', gl: 'US' } } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('api ' + r.status);
  return pickVideos(await r.json());
}
async function viaPage(q) {   // the results page itself (its ytInitialData)
  const r = await fetch('https://www.youtube.com/results?hl=en&gl=US&search_query=' + encodeURIComponent(q), {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('page ' + r.status);
  const html = await r.text(), m = /ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s.exec(html);
  if (!m) throw new Error('no data');
  return pickVideos(JSON.parse(m[1]));
}

async function search(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!q) return [];
  const key = q.toLowerCase(), hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  let list = [];
  try { list = await viaApi(q); } catch (e) { console.warn('yt api', e.message); }
  if (!list.length) { try { list = await viaPage(q); } catch (e) { console.warn('yt page', e.message); } }
  if (list.length) { cache.set(key, { at: Date.now(), list }); if (cache.size > 300) cache.delete(cache.keys().next().value); }
  return list;
}

export { search, pickVideos };
