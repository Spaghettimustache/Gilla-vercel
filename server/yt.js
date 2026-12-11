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

const img = t => { const a = t && t.thumbnails; let u = a && a.length ? a[a.length - 1].url : ''; if (u.startsWith('//')) u = 'https:' + u; return /^https:\/\//.test(u) ? u : ''; };
// every channelRenderer in YouTube's answer
function pickChannels(data, most = 20) {
  const out = [], seen = new Set(), stack = [data];
  while (stack.length && out.length < most) {
    const o = stack.pop();
    if (!o || typeof o !== 'object') continue;
    const c = o.channelRenderer;
    if (c && typeof c.channelId === 'string' && /^UC[\w-]{22}$/.test(c.channelId) && !seen.has(c.channelId)) {
      seen.add(c.channelId);
      // (YouTube shows the @handle where subscribers used to be, and subscribers where the video count was)
      const a = text(c.subscriberCountText), b = text(c.videoCountText), handle = [a, b].find(x => x.startsWith('@')) || '', subs = [a, b].find(x => /subscriber/i.test(x)) || '';
      out.push({ channel: c.channelId, title: text(c.title).slice(0, 100), handle, subs, thumb: img(c.thumbnail) });
      continue;
    }
    const vals = Array.isArray(o) ? o : Object.values(o);
    for (let i = vals.length - 1; i >= 0; i--) if (vals[i] && typeof vals[i] === 'object') stack.push(vals[i]);
  }
  return out;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
async function channelFeed(id) {   // a channel's newest videos (its public feed: the latest 15)
  const r = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + id, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('feed ' + r.status);
  const xml = await r.text(), name = unxml((/<author>\s*<name>([^<]*)<\/name>/.exec(xml) || [])[1] || ''), out = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1], vid = (/<yt:videoId>([\w-]{11})<\/yt:videoId>/.exec(e) || [])[1]; if (!vid) continue;
    const when = (/<published>([^<]+)<\/published>/.exec(e) || [])[1] || '';
    out.push({ id: vid, title: unxml((/<title>([^<]*)<\/title>/.exec(e) || [])[1] || '').slice(0, 140), channel: name, len: when ? new Date(when).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '', thumb: 'https://i.ytimg.com/vi/' + vid + '/mqdefault.jpg' });
  }
  return { name, list: out };
}
async function channelBrowse(id) {   // its Videos tab, through YouTube's own call (more than 15, when it answers)
  const r = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    body: JSON.stringify({ browseId: id, params: 'EgZ2aWRlb3PyBgQKAjoA', context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'en', gl: 'US' } } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('browse ' + r.status);
  const d = await r.json(), name = text(d?.metadata?.channelMetadataRenderer ? { simpleText: d.metadata.channelMetadataRenderer.title } : null);
  return { name, list: pickVideos(d, 30).map(v => ({ ...v, channel: v.channel || name })) };
}
async function resolveHandle(h) {   // @name -> its channel id
  h = String(h || '').replace(/^@/, ''); if (!/^[\w.-]{1,60}$/.test(h)) return '';
  const r = await fetch('https://www.youtube.com/@' + encodeURIComponent(h), { headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) return '';
  const html = await r.text(), m = /"externalId":"(UC[\w-]{22})"/.exec(html) || /<meta itemprop="identifier" content="(UC[\w-]{22})"/.exec(html) || /"channelId":"(UC[\w-]{22})"/.exec(html);
  return m ? m[1] : '';
}

async function viaApi(q, params = 'EgIQAQ%3D%3D', pick = pickVideos) {   // YouTube's own search call (JSON)
  const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    body: JSON.stringify({ query: q, params: decodeURIComponent(params), context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'en', gl: 'US' } } }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('api ' + r.status);
  return pick(await r.json());
}
async function viaPage(q, sp = 'EgIQAQ%3D%3D', pick = pickVideos) {   // the results page itself (its ytInitialData)
  const r = await fetch('https://www.youtube.com/results?hl=en&gl=US&sp=' + sp + '&search_query=' + encodeURIComponent(q), {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('page ' + r.status);
  const html = await r.text(), m = /ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s.exec(html);
  if (!m) throw new Error('no data');
  return pick(JSON.parse(m[1]));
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

async function searchChannels(q) {
  q = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!q) return [];
  const key = 'c:' + q.toLowerCase(), hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  let list = [];
  try { list = await viaApi(q, 'EgIQAg%3D%3D', pickChannels); } catch (e) { console.warn('yt channels api', e.message); }
  if (!list.length) { try { list = await viaPage(q, 'EgIQAg%3D%3D', pickChannels); } catch (e) { console.warn('yt channels page', e.message); } }
  if (list.length) cache.set(key, { at: Date.now(), list });
  return list;
}
// a channel's videos, by its id (UC...) or @handle -> { channel, name, list }
async function channelVideos(idOrHandle) {
  let id = String(idOrHandle || '').trim();
  if (!/^UC[\w-]{22}$/.test(id)) { try { id = await resolveHandle(id); } catch (e) { console.warn('yt handle', e.message); id = ''; } }
  if (!id) return { channel: '', name: '', list: [] };
  const key = 'v:' + id, hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list;
  let out = { name: '', list: [] };
  try { out = await channelBrowse(id); } catch (e) { console.warn('yt browse', e.message); }
  if (out.list.length < 5) { try { const f = await channelFeed(id); if (f.list.length > out.list.length) out = { name: out.name || f.name, list: f.list }; else out.name = out.name || f.name; } catch (e) { console.warn('yt feed', e.message); } }
  const res = { channel: id, name: out.name, list: out.list };
  if (res.list.length) cache.set(key, { at: Date.now(), list: res });
  return res;
}

export { search, searchChannels, channelVideos, pickVideos, pickChannels };
