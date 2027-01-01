// NetMirror (NewTV) content adapter for XstreamOne.
//
// NetMirror's Cloudstream provider scrapes a NewTV API (Netflix, Prime Video
// and Disney+/Hotstar mirrors). This module talks to that API server-side and
// normalises the results into XstreamOne movie objects, so the site can show
// real movies and shows fetched from the NetMirror repository.

import { createImdbMatcher } from './imdb.mjs';

const NEWTV_DOMAINS = [
  'aHR0cHM6Ly9tb2JpbGVkZXRlY3RzLmNvbQ==',
  'aHR0cHM6Ly9tb2JpbGVkZXRlY3QuYXBw',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LmFydA==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LmNj',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LmNsaWNr',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0Lmluaw==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LmxpdmU=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LnBybw==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LnNob3A=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LnNpdGU=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LnNwYWNl',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LnN0b3Jl',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0LnZpcA==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0Lndpa2k=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0Lnh5eg==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5hcnQ=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5jYw==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5pbmZv',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5pbms=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5saXZl',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5wcm8=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5zdG9yZQ==',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy50b3A=',
  'aHR0cHM6Ly9tb2JpZGV0ZWN0cy54eXo=',
];

const NEWTV_BASE_HEADERS = {
  'Cache-Control': 'no-cache, no-store, must-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  'X-Requested-With': 'NetmirrorNewTV v1.0',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0 /OS.GatuNewTV v1.0',
  Accept: 'application/json, text/plain, */*',
};

export const NETMIRROR_OTTS = {
  nf: 'Netflix',
  pv: 'Prime Video',
  hs: 'Disney+ / Hotstar',
};

const HOME_TTL_MS = 30 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const DETAIL_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;

function decodeBase64(value) {
  return Buffer.from(String(value), 'base64').toString('utf8').trim();
}

function resolveUrl(uri, base) {
  try {
    return new URL(String(uri), base).href;
  } catch {
    return String(uri);
  }
}

const NETTV_PLAYLIST_REFERER = 'https://net90.cc';
// Only NewTV's own CDN families may be fetched through the URL-keyed proxy
// routes; everything else is rejected before any outbound request.
const NETTV_HLS_HOST = /^(?:[a-z0-9-]+\.)*(?:freecdn\d*\.top|nm-cdn\d+\.top|imgcdn\.kim|subscdn\.top)$/i;

function isAllowedNewtvUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === 'https:' && !u.username && !u.password && NETTV_HLS_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

function encodeNewtvUrl(url) {
  return Buffer.from(String(url), 'utf8').toString('base64url');
}

function decodeNewtvUrl(encoded) {
  const s = String(encoded || '');
  if (!s || s.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(s)) {
    throw new Error('Invalid NewTV playlist reference');
  }
  const url = Buffer.from(s, 'base64url').toString('utf8');
  if (!isAllowedNewtvUrl(url)) throw new Error('NewTV playlist host not allowed');
  return url;
}

function parseRuntime(value) {
  let total = 0;
  for (const part of String(value || '').split(' ')) {
    if (part.endsWith('h')) total += (Number.parseInt(part, 10) || 0) * 3600;
    else if (part.endsWith('m')) total += (Number.parseInt(part, 10) || 0) * 60;
  }
  return total;
}

function parseRating(value) {
  const n = Number(String(value || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 && n <= 10 ? Math.round(n * 10) / 10 : null;
}

function posterFromTemplate(template, id) {
  const t = String(template || '').trim();
  if (!t) return '';
  if (t.includes('------------------')) return t.replace('------------------', encodeURIComponent(id));
  return `${t.replace(/\/+$/, '')}/${encodeURIComponent(id)}.jpg`;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const i = index++;
      try {
        out[i] = await fn(items[i], i);
      } catch {
        out[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out.filter(Boolean);
}

function cacheSet(map, key, value, maxEntries) {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) map.delete(map.keys().next().value);
}

function withTokenParam(url, token) {
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}xso_token=${encodeURIComponent(token)}`;
}

export function createSources(options = {}) {
  const {
    fetchImpl = fetch,
    now = () => Date.now(),
    timeoutMs = FETCH_TIMEOUT_MS,
  } = options;

  let apiBase = '';
  let apiBaseAt = 0;
  const homeCache = new Map();
  const searchCache = new Map();
  const detailCache = new Map();
  // Lightweight poster lookup populated by every normalise pass so poster
  // requests for series do not have to reload every season's episode list.
  const posterLookup = new Map();
  const imdb = createImdbMatcher({ fetchImpl, now });

  function rememberPoster(ott, id, poster, referer, title) {
    const value = String(poster || '').trim();
    if (!value) return;
    cacheSet(
      posterLookup,
      `${ott}:${String(id)}`,
      { poster: value, referer: String(referer || '').trim(), title: String(title || '').trim() },
      2000,
    );
  }

  async function fetchJsonDirect(url, headers = {}) {
    const res = await fetchImpl(url, {
      headers: { ...NEWTV_BASE_HEADERS, ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = res ? await res.text() : '';
    if (!res || !res.ok) {
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 140);
      throw new Error(`HTTP ${res ? res.status : 'no response'} for ${url}${snippet ? ` — ${snippet}` : ''}`);
    }
    if (text.length > 2 * 1024 * 1024) throw new Error(`NewTV response too large: ${url}`);
    return JSON.parse(text);
  }

  // Some hosts (Vercel's bom1 egress in particular) get an HTML 403 from
  // tv.imgcdn.kim while residential IPs get the JSON. r.jina.ai fetches the
  // URL from its own egress and wraps the body in a Markdown header; pull the
  // JSON back out of that envelope.
  async function fetchJsonViaRelay(url) {
    const relayUrl = `https://r.jina.ai/${url}`;
    const res = await fetchImpl(relayUrl, {
      method: 'GET',
      headers: { Accept: 'text/plain', 'User-Agent': NEWTV_BASE_HEADERS['User-Agent'] },
      signal: AbortSignal.timeout(Math.max(timeoutMs, 20000)),
    });
    const text = res ? await res.text() : '';
    if (!res || !res.ok) {
      throw new Error(`Relay HTTP ${res ? res.status : 'no response'} for ${url}`);
    }
    const marker = text.indexOf('Markdown Content:');
    const body = (marker >= 0 ? text.slice(marker + 'Markdown Content:'.length) : text).trim();
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error(`Relay returned no JSON for ${url}`);
    const raw = body.slice(start, end + 1);
    if (raw.length > 2 * 1024 * 1024) throw new Error(`NewTV relay response too large: ${url}`);
    return JSON.parse(raw);
  }

  async function fetchJson(url, headers = {}) {
    let directError = null;
    try {
      return await fetchJsonDirect(url, headers);
    } catch (err) {
      directError = err;
    }
    try {
      return await fetchJsonViaRelay(url);
    } catch (relayError) {
      const message = directError && directError.message ? directError.message : String(directError);
      throw new Error(`${message} (relay: ${relayError.message})`);
    }
  }

  async function resolveApiBase(force = false) {
    if (!force && apiBase && now() - apiBaseAt < 12 * 60 * 60 * 1000) return apiBase;
    for (const encoded of NEWTV_DOMAINS) {
      const base = decodeBase64(encoded).replace(/\/+$/, '');
      try {
        const data = await fetchJson(`${base}/checknewtv.php`);
        const resolved = data && data.token_hash ? decodeBase64(data.token_hash).replace(/\/+$/, '') : '';
        if (resolved) {
          apiBase = resolved;
          apiBaseAt = now();
          return apiBase;
        }
      } catch {
        // Try the next domain.
      }
    }
    if (apiBase) return apiBase;
    throw new Error('Failed to resolve the NewTV API base URL');
  }

  function ottHeaders(ott, extra = {}) {
    return { Ott: String(ott || 'nf'), ...extra };
  }

  function normalizePost(post, id, ott, referer) {
    if (!post || typeof post !== 'object') return null;
    const title = String(post.title || post.title_name || '').trim() || String(id);
    const type = String(post.type || '').toLowerCase();
    const hasEpisodes = Array.isArray(post.episodes) && post.episodes.some((e) => e && e.id);
    const kind = type === 't' || (type !== 'm' && hasEpisodes) ? 'series' : 'movie';
    const genres = String(post.genre || '')
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    if (!genres.length) {
      for (const detail of post.moredetails || []) {
        if (detail && /genre/i.test(String(detail.k || ''))) {
          for (const g of String(detail.v || '').split(',')) {
            const g2 = g.trim();
            if (g2 && !genres.includes(g2)) genres.push(g2);
          }
        }
      }
    }
    const cast = String(post.cast || '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    const posterTemplate = post.main_poster || post.main_poster;
    const seasons = (post.season || [])
      .filter((s) => s && s.id)
      .map((s, i) => ({ id: String(s.id), number: Number.parseInt(String(s.s || '').replace(/\D/g, ''), 10) || i + 1 }));
    const episodes = (post.episodes || [])
      .filter((e) => e && e.id)
      .map((e, i) => ({
        id: String(e.id),
        title: String(e.t || '').trim() || `Episode ${Number.parseInt(String(e.ep || '').replace(/\D/g, ''), 10) || i + 1}`,
        episode: Number.parseInt(String(e.ep || '').replace(/\D/g, ''), 10) || i + 1,
        season: Number.parseInt(String(e.s || '').replace(/\D/g, ''), 10) || seasons[0]?.number || 1,
        runtime: parseRuntime(e.time),
      }));
    if (posterTemplate) rememberPoster(ott, id, posterFromTemplate(posterTemplate, id), referer, title);
    return {
      id: `netmirror:${ott}:${id}`,
      repo: 'netmirror',
      ott,
      ottLabel: NETMIRROR_OTTS[ott] || ott,
      rawId: String(id),
      kind,
      title,
      year: Number.parseInt(String(post.year || ''), 10) || null,
      genres,
      synopsis: String(post.desc || '').trim(),
      director: cast[0] || null,
      cast: cast.slice(0, 6),
      runtime: parseRuntime(post.runtime) || (kind === 'movie' ? 0 : episodes.length ? episodes[0].runtime : 0),
      rating: parseRating(post.match),
      poster: posterFromTemplate(posterTemplate, id),
      posterReferer: referer || '',
      seasons,
      episodes,
      license: { name: 'NetMirror', url: 'https://github.com/Sushan64/NetMirror-Extension' },
      sourceUrl: 'https://github.com/Sushan64/NetMirror-Extension',
    };
  }

  async function getDetail(id, ott = 'nf') {
    const base = await resolveApiBase();
    const post = await fetchJson(
      `${base}/newtv/post.php?id=${encodeURIComponent(id)}`,
      ottHeaders(ott, { Lastep: '', Usertoken: '' }),
    );
    const item = normalizePost(post, id, ott, post.img_referer);
    if (!item) throw new Error('NewTV post.php returned no usable data');
    return item;
  }

  async function getStream(id, ott = 'nf') {
    const base = await resolveApiBase();
    const data = await fetchJson(
      `${base}/newtv/player.php?id=${encodeURIComponent(id)}`,
      ottHeaders(ott, { Usertoken: '' }),
    );
    const url = String(data && data.video_link || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('NewTV player.php returned no stream');
    return {
      url,
      referer: String(data.referer || '').trim(),
      type: /\.m3u8($|\?)/i.test(url) ? 'hls' : 'direct',
      title: String(data.title || '').trim(),
    };
  }

  async function episodesForSeason(item, seasonId, ott, seasonNumber) {
    const base = await resolveApiBase();
    const out = [];
    let page = 1;
    for (let guard = 0; guard < 10 && page <= 10; guard++) {
      const data = await fetchJson(
        `${base}/newtv/episodes.php?id=${encodeURIComponent(seasonId)}&page=${page}`,
        ottHeaders(ott),
      );
      for (const e of data && data.episodes ? data.episodes : []) {
        if (e && e.id) {
          out.push({
            id: String(e.id),
            title: String(e.t || '').trim() || `Episode ${out.length + 1}`,
            episode: Number.parseInt(String(e.ep || '').replace(/\D/g, ''), 10) || out.length + 1,
            season: Number.parseInt(String(e.s || '').replace(/\D/g, ''), 10) || seasonNumber || 1,
            runtime: parseRuntime(e.time),
          });
        }
      }
      if (!data || data.nextPageShow !== 1) break;
      page++;
    }
    return out;
  }

  async function netmirrorHome({ ott = 'nf', limit = 24 } = {}) {
    const max = Math.min(60, Math.max(1, Number(limit) || 24));
    // Keying by limit matters: a small first request must not truncate a
    // later larger one.
    const key = `${ott}:${max}`;
    const cached = homeCache.get(key);
    if (cached && now() - cached.at < HOME_TTL_MS) {
      return { ...cached.value, items: cached.value.items.slice(0, max) };
    }
    const base = await resolveApiBase();
    const main = await fetchJson(
      `${base}/newtv/main.php`,
      ottHeaders(ott, { Page: 'all', Recentplay: '', Watchlist: '', Usertoken: '' }),
    );
    const posterTemplate = (main.imgcdn_v || main.imgcdn_h || '').trim();
    const referer = String(main.img_referer || '').trim();
    const categories = (main.post || [])
      .filter((c) => c && String(c.ids || '').trim())
      .map((c) => ({
        title: String(c.cate || '').trim() || 'NetMirror',
        horizontal: String(c.row || '').toLowerCase() === 'h',
        ids: String(c.ids)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      }));
    if (!categories.length) throw new Error('NewTV main.php returned no categories');

    const picked = [];
    const seen = new Set();
    for (const category of categories) {
      for (const id of category.ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        picked.push({ id, category: category.title, horizontal: category.horizontal });
        if (picked.length >= max) break;
      }
      if (picked.length >= max) break;
    }

    const detailed = await mapLimit(picked, 8, async (pick) => {
      const post = await fetchJson(
        `${base}/newtv/post.php?id=${encodeURIComponent(pick.id)}`,
        ottHeaders(ott, { Lastep: '', Usertoken: '' }),
      );
      const item = normalizePost(post, pick.id, ott, post.img_referer || referer);
      if (!item) return null;
      if (!item.poster && posterTemplate) item.poster = posterFromTemplate(posterTemplate, pick.id);
      if (!item.posterReferer) item.posterReferer = referer;
      rememberPoster(ott, pick.id, item.poster, item.posterReferer, item.title);
      return { ...item, collection: pick.category };
    });

    const value = {
      ott,
      ottLabel: NETMIRROR_OTTS[ott] || ott,
      fetchedAt: now(),
      categories: categories.slice(0, 12).map((c) => ({ title: c.title, count: c.ids.length })),
      items: detailed,
    };
    cacheSet(homeCache, key, { at: now(), value }, 60);
    return value;
  }

  async function netmirrorSearch({ q, ott = 'nf', limit = 24 } = {}) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const max = Math.min(48, Math.max(1, Number(limit) || 24));
    const key = `${ott}:${query.toLowerCase()}:${max}`;
    const cached = searchCache.get(key);
    if (cached && now() - cached.at < SEARCH_TTL_MS) {
      return { ...cached.value, items: cached.value.items.slice(0, max) };
    }
    const base = await resolveApiBase();
    const data = await fetchJson(
      `${base}/newtv/search.php?s=${encodeURIComponent(query)}`,
      ottHeaders(ott),
    );
    const results = (data.searchResult || []).filter((r) => r && r.id);
    if (!results.length) {
      const value = { q: query, ott, ottLabel: NETMIRROR_OTTS[ott] || ott, fetchedAt: now(), items: [] };
      cacheSet(searchCache, key, { at: now(), value }, 200);
      return value;
    }
    const posterTemplate = (data.imgcdn || data.detailsimgcdn || '').trim();
    const referer = String(data.img_referer || '').trim();
    const detailed = await mapLimit(results.slice(0, max), 8, async (r) => {
      const post = await fetchJson(
        `${base}/newtv/post.php?id=${encodeURIComponent(r.id)}`,
        ottHeaders(ott, { Lastep: '', Usertoken: '' }),
      );
      const item = normalizePost(post, r.id, ott, post.img_referer || referer);
      if (!item) return null;
      if (!item.title || item.title === String(r.id)) item.title = String(r.t || item.title);
      if (!item.poster && posterTemplate) item.poster = posterFromTemplate(posterTemplate, r.id);
      if (!item.posterReferer) item.posterReferer = referer;
      rememberPoster(ott, r.id, item.poster, item.posterReferer, item.title);
      return item;
    });
    const value = { q: query, ott, ottLabel: NETMIRROR_OTTS[ott] || ott, fetchedAt: now(), items: detailed };
    cacheSet(searchCache, key, { at: now(), value }, 200);
    return value;
  }

  async function netmirrorDetail(id, ott = 'nf') {
    const key = `${ott}:${id}`;
    const cached = detailCache.get(key);
    if (cached && now() - cached.at < DETAIL_TTL_MS) return cached.value;

    const item = await getDetail(id, ott);
    if (item.kind === 'series') {
      const seenEpisodeIds = new Set(item.episodes.map((e) => e.id));
      const extra = [];
      for (const season of item.seasons) {
        if (season.id === item.rawId) continue;
        try {
          const episodes = await episodesForSeason(item, season.id, ott, season.number);
          for (const e of episodes) {
            if (!seenEpisodeIds.has(e.id)) {
              seenEpisodeIds.add(e.id);
              extra.push(e);
            }
          }
        } catch {
          // Keep whatever episodes we already have for this season set.
        }
      }
      item.episodes = [...item.episodes, ...extra].sort(
        (a, b) => (a.season || 1) - (b.season || 1) || (a.episode || 0) - (b.episode || 0),
      );
    }
    const value = { ...item, fetchedAt: now() };
    cacheSet(detailCache, key, { at: now(), value }, 400);
    return value;
  }

  // ---- HLS playlist proxying ----
  // NewTV streams are M3U8 playlists pointing at third-party CDNs. Every URI
  // — plain lines and URI="..." attributes on any tag, relative or absolute —
  // is resolved against the playlist that carried it and rewritten to a
  // same-origin route so playback works under the strict CSP. Parsed master
  // and variant playlists are cached, so segment requests index into the
  // cached resource list instead of refetching a playlist for every chunk.

  const playlistCache = new Map();
  const variantCache = new Map();
  const PLAYLIST_TTL_MS = 5 * 60 * 1000;
  const MAX_PLAYLIST_CHARS = 2 * 1024 * 1024;
  const MAX_PLAYLIST_ENTRIES = 300;

  function isMasterPlaylist(text) {
    return /^#EXT-X-(?:STREAM-INF|MEDIA|I-FRAME-STREAM-INF|SESSION-KEY|SESSION-DATA):/m.test(text);
  }

  // Every URI in the playlist, in the same left-to-right order used by
  // rewritePlaylist, resolved against the playlist URL that contained it.
  function extractUris(text, baseUrl) {
    const uris = [];
    for (const line of String(text).split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('#')) {
        const re = /URI="([^"]*)"/g;
        let m;
        while ((m = re.exec(t))) {
          const uri = m[1].trim();
          if (uri) uris.push(resolveUrl(uri, baseUrl));
        }
        continue;
      }
      uris.push(resolveUrl(t, baseUrl));
    }
    return uris;
  }

  function rewritePlaylist(text, makeUrl) {
    let index = 0;
    return String(text)
      .split(/\r?\n/)
      .map((line) => {
        const t = line.trim();
        if (!t) return line;
        if (t.startsWith('#')) {
          return line.replace(/URI="([^"]*)"/g, (match, raw) => {
            const uri = raw.trim();
            if (!uri) return match;
            return `URI="${makeUrl(index++)}"`;
          });
        }
        return makeUrl(index++);
      })
      .join('\n');
  }

  function normalizedIndex(index, length) {
    if (!length) return 0;
    const n = Number.parseInt(index, 10);
    if (!Number.isFinite(n) || n < 0) return 0;
    return n % length;
  }

  function detectSegmentType(buf, contentType, url) {
    const raw = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii') === 'WEBVTT') {
      return 'text/vtt; charset=utf-8';
    }
    if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '#EXTM') {
      return 'application/vnd.apple.mpegurl; charset=utf-8';
    }
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.subarray(8, 12).toString('ascii');
      if (/^(?:avif|avis|heic|heix|mif1|msf1)$/.test(brand)) return raw.startsWith('image/') ? raw : 'image/avif';
      return 'video/mp4';
    }
    if (buf.length > 0 && buf[0] === 0x47) return 'video/mp2t';
    if (/\.vtt(?:$|\?)/i.test(url || '')) return 'text/vtt; charset=utf-8';
    if (/\.(?:m4s|mp4)(?:$|\?)/i.test(url || '')) return 'video/mp4';
    if (/\.ts(?:$|\?)/i.test(url || '')) return 'video/mp2t';
    if (raw.startsWith('video/') || raw.startsWith('audio/') || raw.startsWith('image/')) return raw;
    if (raw.startsWith('text/')) return raw === 'text/vtt' ? 'text/vtt; charset=utf-8' : raw;
    return 'application/octet-stream';
  }

  async function fetchPlaylist(url, referer, label) {
    const res = await fetchImpl(url, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: referer || undefined, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`NewTV ${label} unavailable: HTTP ${res ? res.status : 'no response'}`);
    const text = await res.text();
    if (text.length > MAX_PLAYLIST_CHARS) throw new Error(`NewTV ${label} too large`);
    return text;
  }

  async function loadPlaylist(id, ott) {
    const key = `${ott}:${id}`;
    const cached = playlistCache.get(key);
    if (cached && now() - cached.at < PLAYLIST_TTL_MS) return cached;
    const stream = await getStream(id, ott);
    const text = await fetchPlaylist(stream.url, stream.referer, 'playlist');
    const entry = {
      at: now(),
      url: stream.url,
      referer: stream.referer,
      text,
      master: isMasterPlaylist(text),
      uris: extractUris(text, stream.url),
    };
    cacheSet(playlistCache, key, entry, MAX_PLAYLIST_ENTRIES);
    return entry;
  }

  function directVariant(id, ott, entry) {
    const key = `${ott}:${id}:0`;
    const cached = variantCache.get(key);
    if (cached && now() - cached.at < PLAYLIST_TTL_MS) return cached;
    const variant = { at: entry.at, url: entry.url, referer: entry.referer, text: entry.text, uris: entry.uris };
    cacheSet(variantCache, key, variant, MAX_PLAYLIST_ENTRIES * 2);
    return variant;
  }

  async function variantFor(id, ott, slot, entry) {
    const key = `${ott}:${id}:${slot}`;
    const cached = variantCache.get(key);
    if (cached && now() - cached.at < PLAYLIST_TTL_MS) return cached;
    const target = entry.uris[slot];
    if (!target) throw new Error('NewTV playlist has no variants');
    let text = await fetchPlaylist(target, entry.referer, 'variant');
    let variantUrl = target;
    if (isMasterPlaylist(text)) {
      // Nested master: follow its first listed playlist once.
      const nested = extractUris(text, target);
      if (!nested.length) throw new Error('NewTV nested playlist is empty');
      variantUrl = nested[0];
      text = await fetchPlaylist(variantUrl, entry.referer, 'variant');
    }
    const variant = {
      at: now(),
      url: variantUrl,
      referer: entry.referer,
      text,
      uris: extractUris(text, variantUrl),
    };
    cacheSet(variantCache, key, variant, MAX_PLAYLIST_ENTRIES * 2);
    return variant;
  }

  function rewriteVariant(id, ott, slot, variant, token) {
    const segBase = `/api/v1/sources/netmirror/hls-seg/${encodeURIComponent(id)}?ott=${encodeURIComponent(ott)}&u=${slot}`;
    const rewritten = rewritePlaylist(variant.text, (i) => withTokenParam(`${segBase}&s=${i}`, token));
    return `${rewritten.trimEnd()}\n`;
  }

  async function hlsMaster(id, ott = 'nf', token = '') {
    const entry = await loadPlaylist(id, ott);
    if (!entry.master) {
      directVariant(id, ott, entry);
      return rewriteVariant(id, ott, 0, entry, token);
    }
    const base = `/api/v1/sources/netmirror/hls/${encodeURIComponent(id)}?ott=${encodeURIComponent(ott)}`;
    const rewritten = rewritePlaylist(entry.text, (i) => withTokenParam(`${base}&u=${i}`, token));
    return `${rewritten.trimEnd()}\n`;
  }

  async function hlsVariant(id, ott = 'nf', index = 0, token = '') {
    const entry = await loadPlaylist(id, ott);
    if (!entry.master) {
      const variant = directVariant(id, ott, entry);
      return rewriteVariant(id, ott, 0, variant, token);
    }
    const slot = normalizedIndex(index, entry.uris.length);
    const variant = await variantFor(id, ott, slot, entry);
    return rewriteVariant(id, ott, slot, variant, token);
  }

  async function hlsSegment(id, ott = 'nf', index = 0, segIndex = 0) {
    const entry = await loadPlaylist(id, ott);
    let variant;
    if (entry.master) {
      const slot = normalizedIndex(index, entry.uris.length);
      variant = await variantFor(id, ott, slot, entry);
    } else {
      variant = directVariant(id, ott, entry);
    }
    if (!variant.uris.length) throw new Error('NewTV playlist has no segments');
    const target = variant.uris[normalizedIndex(segIndex, variant.uris.length)];
    const seg = await fetchImpl(target, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: entry.referer || undefined, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!seg || !seg.ok) throw new Error(`NewTV segment unavailable: HTTP ${seg ? seg.status : 'no response'}`);
    const buf = Buffer.from(await seg.arrayBuffer());
    if (buf.length > 64 * 1024 * 1024) throw new Error('NewTV segment too large');
    return { buf, type: detectSegmentType(buf, seg.headers.get('content-type'), target) };
  }

  // ---- URL-keyed HLS relay (used when this host cannot reach the master) ----
  // The browser fetches the master playlist from tv.imgcdn.kim directly (CORS
  // *), rewrites its URIs to these routes, and hls.js loads variants, audio,
  // subtitles and segments through the same-origin proxy below. Each upstream
  // URL travels base64url-encoded in the path so the routes stay stateless
  // across serverless instances.

  function rewriteRemotePlaylist(text, baseUrl, makeUrl) {
    return String(text)
      .split(/\r?\n/)
      .map((line) => {
        const t = line.trim();
        if (!t) return line;
        if (t.startsWith('#')) {
          return line.replace(/URI="([^"]*)"/g, (match, raw) => {
            const uri = raw.trim();
            if (!uri) return match;
            return `URI="${makeUrl(resolveUrl(uri, baseUrl))}"`;
          });
        }
        return makeUrl(resolveUrl(t, baseUrl));
      })
      .join('\n');
  }

  async function fetchRemotePlaylist(url) {
    const res = await fetchImpl(url, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: NETTV_PLAYLIST_REFERER, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) {
      throw new Error(`NewTV remote playlist unavailable: HTTP ${res ? res.status : 'no response'}`);
    }
    const text = await res.text();
    if (text.length > MAX_PLAYLIST_CHARS) throw new Error('NewTV remote playlist too large');
    return text;
  }

  async function hlsRemotePlaylist(encoded, token = '') {
    const url = decodeNewtvUrl(encoded);
    const text = await fetchRemotePlaylist(url);
    const target = isMasterPlaylist(text)
      ? (resolved) => `/api/v1/sources/netmirror/hls-url/${encodeNewtvUrl(resolved)}`
      : (resolved) => `/api/v1/sources/netmirror/seg-url/${encodeNewtvUrl(resolved)}`;
    const rewritten = rewriteRemotePlaylist(text, url, (resolved) => withTokenParam(target(resolved), token));
    return `${rewritten.trimEnd()}\n`;
  }

  async function hlsRemoteSegment(encoded) {
    const url = decodeNewtvUrl(encoded);
    const seg = await fetchImpl(url, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: NETTV_PLAYLIST_REFERER, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!seg || !seg.ok) {
      throw new Error(`NewTV segment unavailable: HTTP ${seg ? seg.status : 'no response'}`);
    }
    const buf = Buffer.from(await seg.arrayBuffer());
    if (buf.length > 64 * 1024 * 1024) throw new Error('NewTV segment too large');
    return { buf, type: detectSegmentType(buf, seg.headers.get('content-type'), url) };
  }

  function posterFor(id, ott = 'nf') {
    return posterLookup.get(`${ott}:${id}`) || null;
  }

  return {
    resolveApiBase,
    home: netmirrorHome,
    search: netmirrorSearch,
    detail: netmirrorDetail,
    stream: getStream,
    hlsMaster,
    hlsVariant,
    hlsSegment,
    hlsRemotePlaylist,
    hlsRemoteSegment,
    posterFor,
    imdbLookup: ({ title, year, kind } = {}) => imdb.find({ title, year, kind }),
  };
}