// YoMovies content adapter for XstreamOne.
//
// YoMovies (yomovies2.lat) is a movie / web-series download index. Its pages
// are server-rendered Next.js HTML, so browse, search and detail are plain
// HTML parsing (no API keys, no browser). Every title row links to ymdl.store,
// which hands out a short-lived signed MP4 URL on moviesdl.site. The adapter
// resolves that chain server-side so XstreamOne can play the MP4 directly in
// its own player (proxied locally, 302 redirect to the signed CDN URL on
// Vercel).
//
// The two domains the site used before (yomovies.exchange, yomovies.marketing)
// are kept as aliases only. Both currently fail at the Cloudflare origin
// (HTTP 521), so yomovies2.lat — the domain the live site itself declares
// "the only official domain" — is the working base; yomovie.casa is a mirror.

const YOMOVIES_TIMEOUT_MS = 15000;
const HOME_TTL_MS = 30 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const DETAIL_TTL_MS = 60 * 60 * 1000;
const STREAM_TTL_MS = 10 * 60 * 1000;
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const YMDL_BASE = 'https://ymdl.store';
const IMDB_SUGGEST_BASE = 'https://v2.sg.media-imdb.com/suggestion';
const EMBED_BASE = 'https://vidsrc.si/embed';
const FALLBACK_TTL_MS = 12 * 60 * 60 * 1000;
const FALLBACK_MISS_TTL_MS = 10 * 60 * 1000;

export const YOMOVIES_BASES = ['https://yomovies2.lat', 'https://yomovie.casa'];
// Requested domains; they stay in the list so they are tried first the day
// their origin comes back, without blocking the working mirror meanwhile.
export const YOMOVIES_ALIASES = ['https://yomovies.exchange', 'https://yomovies.marketing'];
export const YOMOVIES_CANDIDATES = [...YOMOVIES_ALIASES, ...YOMOVIES_BASES];

export const YOMOVIES_PROVIDER = {
  key: 'yomovies',
  name: 'YoMovies',
  label: 'YoMovies — Movies & Web Series',
  description:
    'YoMovies catalogue: browse, search and title details with direct MP4 playback resolved through ymdl.store.',
  siteUrl: 'https://yomovies2.lat/',
  playMode: 'direct',
  media: 'movies',
};

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(Number.parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(value) {
  return decodeEntities(
    String(value || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRating(value) {
  const n = Number(String(value ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 && n <= 10 ? Math.round(n * 10) / 10 : null;
}

function parseDurationMinutes(value) {
  const s = String(value || '');
  const iso = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(s.trim());
  if (iso) {
    return (Number(iso[1] || 0) * 60) + Number(iso[2] || 0) + Math.round(Number(iso[3] || 0) / 60);
  }
  // "6h 15m" / "2h 5m" style values from the info table.
  const h = /(\d+)\s*h/i.exec(s);
  const m = /(\d+)\s*m/i.exec(s);
  const total = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  return total || 0;
}

function normalizeTitle(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function titleMatchScore(queryTitle, candidateTitle) {
  const q = normalizeTitle(queryTitle);
  const c = normalizeTitle(candidateTitle);
  if (!q || !c) return 0;
  if (q === c) return 100;
  const qc = q.replace(/\s+/g, '');
  const cc = c.replace(/\s+/g, '');
  if (qc === cc) return 96;
  if (cc.startsWith(qc) || qc.startsWith(cc)) return 84;
  const qTokens = q.split(' ');
  const cTokens = new Set(c.split(' '));
  const common = qTokens.filter((t) => cTokens.has(t)).length;
  let score = Math.round((common / Math.max(qTokens.length, cTokens.size)) * 70);
  if (qc.includes(cc) || cc.includes(qc)) score = Math.max(score, 82);
  return score;
}

function parseSizeBytes(text) {
  const m = /([\d.]+)\s*(TB|GB|MB|KB)/i.exec(String(text || ''));
  if (!m) return 0;
  const mult = { TB: 1024 ** 4, GB: 1024 ** 3, MB: 1024 ** 2, KB: 1024 }[m[2].toUpperCase()];
  return Math.round(Number(m[1]) * mult) || 0;
}

function heightFromQuality(quality) {
  const m = /(\d{3,4})P/i.exec(String(quality || ''));
  if (m) return Number(m[1]);
  const t = String(quality || '').toLowerCase();
  if (t.includes('4k') || t.includes('uhd')) return 2160;
  // "HD" rows are the small compressed copies; rank them below every numbered
  // resolution so the real 720P/1080P file wins the default pick.
  if (t === 'hd') return 0;
  return 0;
}

function slugFromHref(href) {
  const m = /\/movie\/([a-z0-9][a-z0-9-]*)/i.exec(String(href || ''));
  return m ? m[1] : '';
}

function cleanTitle(raw) {
  // Card titles read "Download King (2026) Hindi 480P | 720P | 1080P".
  let text = String(raw || '').replace(/^Download\s+/i, '').trim();
  const yearMatch = /\((\d{4})\)/.exec(text);
  const year = yearMatch ? Number(yearMatch[1]) : null;
  text = text.replace(/\s*\(\d{4}\)\s*/, ' ').trim();
  // Trailing language + quality block ("Hindi 480P | 720P | 1080P") is not part
  // of the name; the title ends before a resolution token or language qualifier.
  const cut = text.search(/\s+(?:\d{3,4}P\b|HD\b|4K\b|WEB-?DL\b|BluRay\b|HDRip\b|CAMRip\b|Hindi\b|English\b|Tamil\b|Telugu\b|Punjabi\b)/i);
  const title = (cut > 0 ? text.slice(0, cut) : text).trim();
  return { title: title || text || 'Untitled', year };
}

function posterFromSrc(src, base) {
  const s = String(src || '').trim();
  if (!s) return '';
  const abs = /^https?:\/\//i.test(s) ? s : `${base}${s.startsWith('/') ? '' : '/'}${s}`;
  // yomovies2 posters are TMDB thumbs under /img/t/<file>. Use the public TMDB
  // CDN directly when the path matches; it has no hotlink guard.
  const tmdb = /\/img\/t\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))/i.exec(abs);
  if (tmdb) return `https://image.tmdb.org/t/p/w500/${tmdb[1]}`;
  return abs;
}

function parseCards(html, base) {
  const items = [];
  const seen = new Set();
  const cardRe = /<article class="y-card">([\s\S]*?)<\/article>/g;
  let match;
  while ((match = cardRe.exec(String(html || '')))) {
    const card = match[1];
    const href = /<a[^>]*href="(\/movie\/[^"]+)"[^>]*class="y-poster"|<a[^>]*class="y-poster"[^>]*href="(\/movie\/[^"]+)"/.exec(card);
    const slug = slugFromHref(href ? href[1] || href[2] : (/href="(\/movie\/[^"]+)"/.exec(card) || [])[1]);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const img = /<img[^>]*src="([^"]+)"/.exec(card);
    const quality = stripTags((/<span class="y-q">([\s\S]*?)<\/span>/.exec(card) || [])[1] || '');
    const ratingRaw = (/<span class="y-r">([\s\S]*?)<\/span>/.exec(card) || [])[1] || '';
    const titleRaw = stripTags((/<a[^>]*class="y-title"[^>]*>([\s\S]*?)<\/a>/.exec(card) || [])[1] || '');
    if (!titleRaw) continue;
    const { title, year } = cleanTitle(titleRaw);
    const poster = posterFromSrc(img ? img[1] : '', base);
    items.push({
      id: `yomovies:${slug}`,
      source: 'yomovies',
      provider: 'yomovies',
      providerLabel: 'YoMovies',
      repo: 'yomovies',
      rawId: slug,
      kind: 'movie',
      title,
      year,
      genres: [],
      runtime: 0,
      rating: parseRating(ratingRaw),
      downloads: 0,
      poster,
      backdrop: poster,
      synopsis: '',
      qualityLabel: quality,
      license: { name: 'YoMovies', url: YOMOVIES_PROVIDER.siteUrl },
      sourceUrl: `${base}/movie/${slug}`,
    });
  }
  return items;
}

function parseJsonLd(html) {
  const blocks = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(String(html || '')))) {
    try {
      const parsed = JSON.parse(match[1]);
      if (Array.isArray(parsed)) blocks.push(...parsed);
      else if (parsed && Array.isArray(parsed['@graph'])) blocks.push(...parsed['@graph']);
      else if (parsed) blocks.push(parsed);
    } catch {
      // Skip malformed structured data blocks.
    }
  }
  return blocks;
}

function personNames(value) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list
    .map((p) => (typeof p === 'string' ? p : p && p.name))
    .map((s) => String(s || '').trim())
    .filter(Boolean);
}

function parseInfoList(html) {
  const info = new Map();
  const re = /<li><b>([^<]+?)(?:<!--[\s\S]*?-->)?\s*:?\s*<\/b>\s*<span>([\s\S]*?)<\/span><\/li>/g;
  let match;
  while ((match = re.exec(String(html || '')))) {
    const key = stripTags(match[1]).replace(/:$/, '').trim().toLowerCase();
    info.set(key, stripTags(match[2]));
  }
  return info;
}

function parseDownloadRows(html) {
  const rows = [];
  const seen = new Set();
  const rowRe = /<div class="y-dlrow">([\s\S]*?)<\/div>/g;
  let match;
  while ((match = rowRe.exec(String(html || '')))) {
    const row = match[1];
    const labelRaw = stripTags((/<span class="y-dlq">([\s\S]*?)<\/span>/.exec(row) || [])[1] || '');
    const href = (/<a[^>]*href="([^"]+)"[^>]*class="y-dlbtn"|<a[^>]*class="y-dlbtn"[^>]*href="([^"]+)"/.exec(row) || []);
    const url = decodeEntities(href[1] || href[2] || '');
    if (!/^https?:\/\//i.test(url)) continue;
    const vMatch = /[?&]v=(\d+)/.exec(url);
    const v = vMatch ? Number(vMatch[1]) : 0;
    if (seen.has(v)) continue;
    seen.add(v);
    const sizeMatch = /\[([^\]]+)\]\s*$/.exec(labelRaw);
    const sizeText = sizeMatch ? sizeMatch[1] : '';
    const qualityMatch = /\b(2160P|1080P|720P|480P|360P|4K|HD|CAMRip|HDCAM|HDRip|WEB-?DL|BluRay|PFH|Predvd)\b/i.exec(labelRaw);
    const quality = qualityMatch ? qualityMatch[1].toUpperCase() : 'Auto';
    const webdl = /\bWEB-?DL\b/i.test(labelRaw) || /web-?dl/i.test(labelRaw);
    const height = heightFromQuality(quality);
    const sizeBytes = parseSizeBytes(sizeText);
    const parts = [quality];
    if (webdl && quality !== 'WEB-DL') parts.push('WEB-DL');
    if (sizeText) parts.push(sizeText);
    rows.push({
      v,
      quality,
      height,
      sizeText,
      sizeBytes,
      label: parts.join(' · '),
      downloadUrl: url,
      rowLabel: labelRaw,
    });
  }
  // Highest quality first; tie-break on the larger file.
  rows.sort((a, b) => b.height - a.height || b.sizeBytes - a.sizeBytes || a.v - b.v);
  return rows;
}

export function createYoMoviesSources({ fetchImpl = fetch, now = () => Date.now() } = {}) {
  const homeCache = new Map();
  const searchCache = new Map();
  const detailCache = new Map();
  const streamCache = new Map();
  const imdbCache = new Map();
  const fallbackCache = new Map();
  let activeBase = '';
  let activeBaseAt = 0;

  function cacheSet(map, key, value, limit) {
    map.delete(key);
    map.set(key, value);
    while (map.size > limit) map.delete(map.keys().next().value);
  }

  async function fetchText(url, { headers = {}, timeoutMs = YOMOVIES_TIMEOUT_MS } = {}) {
    const res = await fetchImpl(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        ...headers,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res) throw new Error(`No response for ${url}`);
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    if (text.length > MAX_HTML_BYTES) throw new Error(`YoMovies response too large: ${url}`);
    return text;
  }

  // Try the requested aliases once, then the working bases. The last base that
  // answered is kept for six hours so every call does not re-probe the dead
  // domains.
  async function resolveBase(force = false) {
    if (!force && activeBase && now() - activeBaseAt < 6 * 60 * 60 * 1000) return activeBase;
    for (const base of YOMOVIES_CANDIDATES) {
      try {
        const res = await fetchImpl(`${base}/`, {
          headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
          redirect: 'follow',
          signal: AbortSignal.timeout(8000),
        });
        if (res && res.ok) {
          activeBase = base;
          activeBaseAt = now();
          // Drain the body so the connection is reusable and errors surface here.
          await res.text();
          return base;
        }
      } catch {
        // Try the next candidate.
      }
    }
    if (activeBase) return activeBase;
    throw new Error('No reachable YoMovies domain');
  }

  async function fetchPage(path) {
    let base = await resolveBase();
    try {
      return { base, html: await fetchText(`${base}${path}`) };
    } catch (err) {
      // The cached base can drop between probes; re-resolve once.
      if (base) {
        try {
          const fresh = await resolveBase(true);
          if (fresh !== base) return { base: fresh, html: await fetchText(`${fresh}${path}`) };
        } catch {
          // Fall through to the original error.
        }
      }
      throw err;
    }
  }

  async function home({ limit = 24, page = 1 } = {}) {
    const max = clampInt(limit, 1, 60, 24);
    const p = clampInt(page, 1, 500, 1);
    const key = `${p}:${max}`;
    const cached = homeCache.get(key);
    if (cached && now() - cached.at < HOME_TTL_MS) return cached.value;
    const { base, html } = await fetchPage(p > 1 ? `/?page=${p}` : '/');
    const items = parseCards(html, base).slice(0, max);
    const value = {
      repo: 'yomovies',
      provider: 'yomovies',
      page: p,
      fetchedAt: now(),
      sections: [{ key: 'yomovies', label: 'YoMovies', items }],
      items,
    };
    cacheSet(homeCache, key, { at: now(), value }, 30);
    return value;
  }

  async function search({ q, limit = 24 } = {}) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const max = clampInt(limit, 1, 48, 24);
    const key = `${query.toLowerCase()}:${max}`;
    const cached = searchCache.get(key);
    if (cached && now() - cached.at < SEARCH_TTL_MS) return cached.value;
    const { base, html } = await fetchPage(`/?q=${encodeURIComponent(query)}`);
    const items = parseCards(html, base).slice(0, max);
    const value = { repo: 'yomovies', provider: 'yomovies', q: query, fetchedAt: now(), items };
    cacheSet(searchCache, key, { at: now(), value }, 120);
    return value;
  }

  async function movie(rawId) {
    const slug = String(rawId || '').trim();
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) throw new Error('Invalid YoMovies slug');
    const cached = detailCache.get(slug);
    if (cached && now() - cached.at < DETAIL_TTL_MS) return cached.value;
    const { base, html } = await fetchPage(`/movie/${slug}`);
    const ld = parseJsonLd(html);
    const movieLd = ld.find((b) => /Movie|TVSeries|TVEpisode|CreativeWork/i.test(String(b && b['@type']))) || {};
    const info = parseInfoList(html);
    const rows = parseDownloadRows(html);

    const titleFromH1 = (() => {
      const h1 = stripTags((/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html) || [])[1] || '');
      return h1.replace(/^Download\s+/i, '').replace(/\s+\d{3,4}P\b[\s\S]*$/i, '').replace(/\s*\(\d{4}\)\s*$/, '').trim();
    })();
    const title = String(movieLd.name || titleFromH1 || cleanTitle(slug).title || 'Untitled').trim();
    const year =
      Number.parseInt(info.get('release year') || '', 10) ||
      Number.parseInt(String(movieLd.dateCreated || movieLd.datePublished || '').slice(0, 4), 10) ||
      null;

    const genres = Array.isArray(movieLd.genre)
      ? movieLd.genre.map((g) => String(g).trim()).filter(Boolean)
      : String(movieLd.genre || info.get('genre') || '')
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean);

    const synopsis = String(movieLd.description || '').trim() ||
      stripTags((/<div class="y-article">([\s\S]*?)<\/div>/.exec(html) || [])[1] || '');
    const director =
      personNames(movieLd.director).join(', ') || info.get('director') || '';
    const cast = personNames(movieLd.actor);
    // Schema/table runtimes arrive as minutes; the API and player count seconds.
    const runtimeMinutes = parseDurationMinutes(movieLd.duration) || parseDurationMinutes(info.get('runtime') || '');
    const runtime = runtimeMinutes * 60;
    const language = String(movieLd.inLanguage || info.get('language') || '').trim();
    const posterLd = typeof movieLd.image === 'string'
      ? movieLd.image
      : movieLd.image && (movieLd.image.url || movieLd.image['@id']);
    const cardImg = (/<img[^>]*src="([^"]+)"/.exec(html) || [])[1] || '';
    const poster = String(posterLd || '').trim() || posterFromSrc(cardImg, base);

    const item = {
      id: `yomovies:${slug}`,
      source: 'yomovies',
      provider: 'yomovies',
      providerLabel: 'YoMovies',
      repo: 'yomovies',
      rawId: slug,
      kind: 'movie',
      title,
      year: Number.isFinite(year) ? year : null,
      genres,
      runtime,
      rating: null,
      downloads: 0,
      poster,
      backdrop: poster,
      synopsis,
      director,
      cast,
      language,
      quality: info.get('quality') || '',
      size: info.get('size') || '',
      format: info.get('format') || '',
      license: { name: 'YoMovies', url: YOMOVIES_PROVIDER.siteUrl },
      sourceUrl: `${base}/movie/${slug}`,
      variants: rows,
    };
    cacheSet(detailCache, slug, { at: now(), value: item }, 200);
    return item;
  }

  function sourcesFor(item) {
    const slug = String((item && item.rawId) || '');
    const variants = Array.isArray(item && item.variants) ? item.variants : [];
    return variants.map((v, index) => ({
      label: v.label || v.quality || `Source ${index + 1}`,
      height: Number(v.height) || 0,
      width: 0,
      size: Number(v.sizeBytes) || 0,
      quality: v.quality || '',
      streamUrl: `/api/v1/sources/yomovies/stream/${encodeURIComponent(slug)}?v=${encodeURIComponent(v.v)}`,
    }));
  }

  async function movieById(id) {
    const m = /^yomovies:(.+)$/i.exec(String(id || ''));
    if (!m) throw new Error('Invalid YoMovies id');
    return movie(m[1]);
  }

  // Resolve ymdl.store/download/<slug>?v=N → /go/<token> → go.moviesdl.site →
  // dl1.moviesdl.site signed MP4 URL. The signed URL expires, so it is cached
  // only while its own `expires` stamp has headroom.
  async function resolveStream(slug, v = 0) {
    const cleanSlug = String(slug || '').trim();
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(cleanSlug)) throw new Error('Invalid YoMovies slug');
    const variant = clampInt(v, 0, 50, 0);
    const key = `${cleanSlug}:${variant}`;
    const cached = streamCache.get(key);
    if (cached && cached.expiresAt - now() > 90_000 && now() - cached.at < STREAM_TTL_MS) {
      return { url: cached.url, expiresAt: cached.expiresAt, cached: true };
    }

    const pageUrl = `${YMDL_BASE}/download/${encodeURIComponent(cleanSlug)}?v=${variant}`;
    let page;
    try {
      page = await fetchText(pageUrl, { headers: { Referer: `${YMDL_BASE}/` } });
    } catch (err) {
      // Headers on the error carry the status; the caller reports it as 502.
      throw new Error(`ymdl page: ${err.message}`);
    }
    const goMatch = /href="([^"]*\/go\/[A-Za-z0-9._~-]+)"/.exec(page);
    if (!goMatch) throw new Error('ymdl page has no download token');
    const goRaw = decodeEntities(goMatch[1]);
    const goUrl = /^https?:\/\//i.test(goRaw) ? goRaw : `${YMDL_BASE}${goRaw.startsWith('/') ? '' : '/'}${goRaw}`;
    if (!/^https:\/\/ymdl\.store\//i.test(goUrl)) throw new Error('Unexpected download token host');

    let current = goUrl;
    for (let hop = 0; hop < 5; hop++) {
      const res = await fetchImpl(current, {
        method: 'GET',
        headers: { 'User-Agent': BROWSER_UA, Referer: `${YMDL_BASE}/`, Accept: '*/*' },
        redirect: 'manual',
        signal: AbortSignal.timeout(YOMOVIES_TIMEOUT_MS),
      });
      if (!res) throw new Error('No response from download host');
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        // Drain the tiny redirect body before following.
        try { await res.arrayBuffer(); } catch { /* ignore */ }
        const next = new URL(location, current).toString();
        if (!/^https?:\/\//i.test(next)) throw new Error('Invalid redirect target');
        current = next;
        continue;
      }
      const type = String(res.headers.get('content-type') || '').toLowerCase();
      try { await res.arrayBuffer(); } catch { /* ignore */ }
      if (res.ok && (/video\/|octet-stream|mpegurl/i.test(type) || /\.(?:mp4|mkv|m3u8)(?:\?|$)/i.test(current))) {
        break;
      }
      throw new Error(`Download host returned HTTP ${res.status}`);
    }
    if (current === goUrl) throw new Error('Download redirect chain did not resolve');

    const expiresMatch = /[?&]expires=(\d+)/i.exec(current);
    const expiresAt = expiresMatch ? Number(expiresMatch[1]) * 1000 : now() + STREAM_TTL_MS;
    const value = { url: current, expiresAt, cached: false };
    cacheSet(streamCache, key, { at: now(), ...value }, 300);
    return value;
  }

  // Some YoMovies pages have no ymdl rows yet (or their signed CDN copy dies).
  // Match the title/year against IMDb's public suggestion feed and add an
  // embeddable fallback player so every catalogue page still has a playable
  // source. Titles with direct MP4 variants keep those first; the fallback is
  // the last item in the source menu and the auto-fallback on player failure.
  async function findImdbId({ title, year, kind = 'movie' }) {
    const clean = normalizeTitle(title);
    if (!clean) return '';
    const key = `${kind}:${clean}:${Number(year) || ''}`;
    const cached = imdbCache.get(key);
    if (cached && now() - cached.at < FALLBACK_TTL_MS) return cached.value;
    let value = '';
    try {
      const letter = clean.replace(/[^a-z0-9]/g, '').charAt(0) || 'x';
      const url = `${IMDB_SUGGEST_BASE}/${letter}/${encodeURIComponent(clean)}.json`;
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res || !res.ok) throw new Error(`IMDb suggestions HTTP ${res ? res.status : 'none'}`);
      const data = await res.json();
      const wantedSeries = kind === 'series';
      let bestId = '';
      let bestScore = 0;
      for (const row of Array.isArray(data && data.d) ? data.d : []) {
        const id = String((row && row.id) || '');
        if (!/^tt\d{5,}$/.test(id)) continue;
        const qid = String((row && row.qid) || '');
        const kindBonus = wantedSeries
          ? (/tvSeries|tvMiniSeries/i.test(qid) ? 4 : 0)
          : (/movie|tvMovie/i.test(qid) ? 4 : 0);
        const titleScore = titleMatchScore(clean, row.l);
        if (titleScore < 55) continue;
        let yearBonus = 0;
        const candidateYear = Number.parseInt(String(row.y || ''), 10) || null;
        if (year && candidateYear) {
          const diff = Math.abs(Number(year) - candidateYear);
          if (diff === 0) yearBonus = 18;
          else if (diff === 1) yearBonus = 6;
          else if (diff > 2) yearBonus = -28;
        }
        const score = titleScore + yearBonus + kindBonus;
        if (score > bestScore) {
          bestScore = score;
          bestId = id;
        }
      }
      if (bestScore >= 70) value = bestId;
    } catch {
      value = '';
    }
    cacheSet(imdbCache, key, { at: now(), value }, 600);
    return value;
  }

  async function fallbackSource(item) {
    if (!item) return null;
    const slug = String(item.rawId || item.id || item.title || '');
    if (!slug) return null;
    const cached = fallbackCache.get(slug);
    if (cached && now() - cached.at < (cached.value ? FALLBACK_TTL_MS : FALLBACK_MISS_TTL_MS)) return cached.value;
    let value = null;
    try {
      const kind = item.kind === 'series' ? 'series' : 'movie';
      const imdbId = await findImdbId({ title: item.title, year: item.year, kind });
      if (imdbId) {
        value = {
          label: 'Backup player',
          height: 0,
          width: 0,
          size: 0,
          playMode: 'iframe',
          provider: 'vidsrc',
          streamUrl: `${EMBED_BASE}/${kind}/${imdbId}`,
        };
      }
    } catch {
      value = null;
    }
    cacheSet(fallbackCache, slug, { at: now(), value }, 400);
    return value;
  }

  return {
    provider: () => YOMOVIES_PROVIDER,
    bases: () => ({ aliases: YOMOVIES_ALIASES, bases: YOMOVIES_BASES }),
    home,
    search,
    movie,
    movieById,
    sourcesFor,
    fallbackSource,
    resolveStream,
  };
}
