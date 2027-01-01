// NetMirror (NewTV) content adapter for XstreamOne.
//
// NetMirror's Cloudstream provider scrapes a NewTV API (Netflix, Prime Video
// and Disney+/Hotstar mirrors). This module talks to that API server-side and
// normalises the results into XstreamOne movie objects, so the site can show
// real movies and shows fetched from the NetMirror repository.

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

  async function fetchJson(url, headers = {}) {
    const res = await fetchImpl(url, {
      headers: { ...NEWTV_BASE_HEADERS, ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'no response'} for ${url}`);
    const text = await res.text();
    if (text.length > 2 * 1024 * 1024) throw new Error(`NewTV response too large: ${url}`);
    return JSON.parse(text);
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

  async function episodesForSeason(item, seasonId, ott) {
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
            season: Number.parseInt(String(e.s || '').replace(/\D/g, ''), 10) || null,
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
    const key = String(ott);
    const cached = homeCache.get(key);
    const max = Math.min(60, Math.max(1, Number(limit) || 24));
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
      return { ...item, collection: pick.category };
    });

    const value = {
      ott,
      ottLabel: NETMIRROR_OTTS[ott] || ott,
      fetchedAt: now(),
      categories: categories.slice(0, 12).map((c) => ({ title: c.title, count: c.ids.length })),
      items: detailed,
    };
    homeCache.set(key, { at: now(), value });
    return value;
  }

  async function netmirrorSearch({ q, ott = 'nf', limit = 24 } = {}) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const key = `${ott}:${query.toLowerCase()}`;
    const cached = searchCache.get(key);
    const max = Math.min(48, Math.max(1, Number(limit) || 24));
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
      searchCache.set(key, { at: now(), value });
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
      return item;
    });
    const value = { q: query, ott, ottLabel: NETMIRROR_OTTS[ott] || ott, fetchedAt: now(), items: detailed };
    searchCache.set(key, { at: now(), value });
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
          const episodes = await episodesForSeason(item, season.id, ott);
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
      item.episodes = [...item.episodes, ...extra];
    }
    const value = { ...item, fetchedAt: now() };
    detailCache.set(key, { at: now(), value });
    return value;
  }

  // ---- HLS playlist proxying ----
  // The NewTV streams are M3U8 playlists pointing at third-party CDNs. The
  // site rewrites every URI to a same-origin route so playback works under
  // the strict CSP and no upstream host needs to be allow-listed.

  const masterCache = new Map();
  const MASTER_TTL_MS = 5 * 60 * 1000;

  function proxyBase(id, ott) {
    return `/api/v1/sources/netmirror/hls/${encodeURIComponent(id)}?ott=${encodeURIComponent(ott)}`;
  }

  function rewriteLines(text, rewrite) {
    return text
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return trimmed.startsWith('#EXT-X-MEDIA:')
            ? line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${rewrite(uri.trim())}"`)
            : line;
        }
        return rewrite(trimmed);
      })
      .join('\n');
  }

  async function masterFor(id, ott) {
    const key = `${ott}:${id}`;
    const cached = masterCache.get(key);
    if (cached && now() - cached.at < MASTER_TTL_MS) return cached.value;
    const stream = await getStream(id, ott);
    const res = await fetchImpl(stream.url, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: stream.referer || undefined, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`NewTV playlist unavailable: HTTP ${res ? res.status : 'no response'}`);
    const text = await res.text();
    if (text.length > 512 * 1024) throw new Error('NewTV playlist too large');
    const value = { text, referer: stream.referer, url: stream.url };
    masterCache.set(key, { at: now(), value });
    if (masterCache.size > 200) masterCache.delete(masterCache.keys().next().value);
    return value;
  }

  function playlistUris(text) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('#')) {
        if (t.startsWith('#EXT-X-MEDIA:')) {
          const m = /URI="([^"]+)"/.exec(t);
          if (m) out.push(m[1]);
        }
        continue;
      }
      out.push(t);
    }
    return out;
  }

  async function hlsMaster(id, ott = 'nf') {
    const { text } = await masterFor(id, ott);
    const base = proxyBase(id, ott);
    let i = 0;
    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        const t = line.trim();
        if (!t) return line;
        if (t.startsWith('#EXT-X-MEDIA:')) {
          return line.replace(/URI="[^"]+"/g, () => `URI="${base}&u=${i++}"`);
        }
        if (t.startsWith('#')) return line;
        return `${base}&u=${i++}`;
      })
      .join('\n');
    return `${rewritten.trimEnd()}\n`;
  }

  async function hlsVariant(id, ott = 'nf', index = 0) {
    const { text, referer, url } = await masterFor(id, ott);
    const uris = playlistUris(text);
    const slot = Number(index) % Math.max(1, uris.length);
    const target = resolveUrl(uris[slot], url);
    if (!target) throw new Error('NewTV playlist has no variants');
    const res = await fetchImpl(target, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: referer || undefined, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`NewTV variant unavailable: HTTP ${res ? res.status : 'no response'}`);
    const body = await res.text();
    if (body.length > 2 * 1024 * 1024) throw new Error('NewTV variant playlist too large');
    const base = proxyBase(id, ott);
    let segment = 0;
    const rewritten = rewriteLines(body, (uri) =>
      /^https?:\/\//i.test(uri) ? `${base}&u=${slot}&s=${segment++}` : uri,
    );
    return `${rewritten.trimEnd()}\n`;
  }

  async function hlsSegment(id, ott = 'nf', index = 0, segIndex = 0) {
    const { text, referer, url } = await masterFor(id, ott);
    const uris = playlistUris(text);
    const variantUrl = resolveUrl(uris[Number(index) % Math.max(1, uris.length)], url);
    if (!variantUrl) throw new Error('NewTV playlist has no variants');
    const res = await fetchImpl(variantUrl, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: referer || undefined, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`NewTV variant unavailable: HTTP ${res ? res.status : 'no response'}`);
    const body = await res.text();
    const segments = playlistUris(body);
    const target = resolveUrl(segments[Number(segIndex) % Math.max(1, segments.length)], variantUrl);
    const seg = await fetchImpl(target, {
      headers: { ...NEWTV_BASE_HEADERS, Referer: referer || undefined, Accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!seg || !seg.ok) throw new Error(`NewTV segment unavailable: HTTP ${seg ? seg.status : 'no response'}`);
    const buf = Buffer.from(await seg.arrayBuffer());
    // Some NewTV CDNs report MPEG-TS segments as image/jpeg; sniff the sync
    // byte so players demux them correctly.
    let type = String(seg.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (buf.length > 4 && buf[0] === 0x47) type = 'video/mp2t';
    else if (!type.startsWith('video/') && !type.startsWith('audio/') && !type.startsWith('text/')) type = 'video/mp2t';
    return { buf, type: type || 'video/mp2t' };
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
  };
}