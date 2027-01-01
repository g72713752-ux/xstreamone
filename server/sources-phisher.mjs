// Phisher Repo content adapters for XstreamOne.
//
// The Phisher Repo ships 100+ Cloudstream plugins as `.cs3` archives. This
// module wires the ones whose upstream APIs are reachable and stable without
// a browser or a private decrypt service:
//
//   anipm — AniPm (ani.pm): anime browse / search / series detail, and
//           playback through the Settlar embed session handshake.
//   yts   — YTS (yts.bz): movie catalogue, search, details and in-app
//           playback through the IMDb-matched vidfast.vc embed.
//
// Every result is normalised into XstreamOne movie objects with ids shaped
// `phisher:<provider>:<rawId>` so the catalogue detail/poster routes can
// resolve them. Upstream calls happen server-side; the browser only talks to
// this origin.

import { NETMIRROR_OTTS } from './sources.mjs';
import { createImdbMatcher, imdbEmbedUrl, FALLBACK_TTL_MS, FALLBACK_MISS_TTL_MS } from './imdb.mjs';

const PHISHER_TIMEOUT_MS = 15000;
const HOME_TTL_MS = 30 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const DETAIL_TTL_MS = 60 * 60 * 1000;

const ANIPM_BASE = 'https://ani.pm';
const YTS_BASES = ['https://yts.bz', 'https://movies-api.accel.li', 'https://yts.mx'];

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const PHISHER_LICENSE = {
  name: 'Phisher Repo',
  url: 'https://github.com/phisher98/cloudstream-extensions-phisher',
};

export const PHISHER_PROVIDERS = [
  {
    key: 'anipm',
    name: 'AniPm',
    label: 'AniPm — Anime',
    description:
      'Anime catalogue from ani.pm: browse, search and series detail, with episode playback handed to the provider embed player.',
    siteUrl: 'https://ani.pm/',
    playMode: 'embed',
    media: 'anime',
  },
  {
    key: 'yts',
    name: 'YTS',
    label: 'YTS — Movies',
    description:
      'YTS movie catalogue: browse, search and film details with in-app HD playback through the IMDb-matched embed player.',
    siteUrl: 'https://yts.bz/',
    playMode: 'iframe',
    media: 'movies',
  },
];

function parseRating(value) {
  const n = Number(String(value ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 && n <= 10 ? Math.round(n * 10) / 10 : null;
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseDurationMinutes(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // AniPm reports duration in minutes for browse/detail and seconds for episodes.
    return value > 300 ? Math.round(value / 60) : Math.round(value);
  }
  const s = String(value || '');
  const h = /(\d+)\s*h/i.exec(s);
  const m = /(\d+)\s*m/i.exec(s);
  const total = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  if (total) return total;
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

function absAnipm(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `${ANIPM_BASE}${s.startsWith('/') ? '' : '/'}${s}`;
}

function anipmHeaders(extra = {}) {
  return {
    'User-Agent': BROWSER_UA,
    Accept: 'application/json, text/plain, */*',
    Referer: `${ANIPM_BASE}/`,
    Origin: ANIPM_BASE,
    ...extra,
  };
}

function ytsHeaders(extra = {}) {
  return {
    'User-Agent': BROWSER_UA,
    Accept: 'application/json, text/plain, */*',
    ...extra,
  };
}

function anipmKind(raw) {
  const type = String(raw.type || '').toLowerCase();
  if (type === 'movie') return 'movie';
  if (/tv|ova|ona|special/.test(type)) return 'series';
  return Number(raw.episodeCount || raw.episodes?.length || 0) > 1 ? 'series' : 'movie';
}

function normalizeAnipm(raw) {
  if (!raw || raw.id == null) return null;
  const id = String(raw.id);
  const kind = anipmKind(raw);
  const poster = absAnipm(raw.poster);
  const banner = absAnipm(raw.banner);
  const synopsis = String(raw.synopsis || raw.description || '').trim();
  const genres = Array.isArray(raw.genres) ? raw.genres.map(String).filter(Boolean) : [];
  const studios = Array.isArray(raw.studios) ? raw.studios.map(String).filter(Boolean) : [];
  const episodes = Array.isArray(raw.episodes)
    ? raw.episodes
        .filter((e) => e && Number.isFinite(Number(e.number)))
        .map((e) => {
          const number = Number(e.number);
          return {
            id: String(e.routeId || `${id}:${number}`),
            number,
            title: String(e.title || '').trim() || `Episode ${number}`,
            episode: number,
            season: 1,
            runtime: Number(e.runtimeSeconds) || (Number(e.runtime) || 0) * 60,
            sub: e.sub !== false,
            dub: Boolean(e.dub),
            thumbnail: absAnipm(e.thumbnail),
            aired: e.aired || null,
          };
        })
        .sort((a, b) => a.number - b.number)
    : [];
  const runtimeMinutes = parseDurationMinutes(raw.duration);
  const runtime = kind === 'movie'
    ? (episodes[0]?.runtime || runtimeMinutes * 60 || 0)
    : (episodes[0]?.runtime || runtimeMinutes * 60 || 0);
  return {
    id: `phisher:anipm:${id}`,
    repo: 'phisher',
    provider: 'anipm',
    providerLabel: 'AniPm',
    rawId: id,
    kind,
    title: String(raw.title || raw.native || id).trim(),
    year: Number.parseInt(raw.year, 10) || null,
    genres,
    synopsis,
    director: studios[0] || null,
    cast: [],
    runtime,
    rating: parseRating(raw.score),
    poster: poster || banner || '',
    banner: banner || poster || '',
    posterReferer: `${ANIPM_BASE}/`,
    status: raw.status || null,
    totalEpisodes: Number(raw.episodeCount) || episodes.length || (kind === 'movie' ? 1 : 0),
    episodes,
    seasons: [],
    license: { ...PHISHER_LICENSE, name: 'Phisher Repo · AniPm' },
    sourceUrl: String(raw.slug || raw.routeId)
      ? `${ANIPM_BASE}/anime/${encodeURIComponent(String(raw.routeId || raw.slug))}`
      : `${ANIPM_BASE}/`,
    origin: ANIPM_BASE,
  };
}

function normalizeYts(raw) {
  if (!raw || raw.id == null) return null;
  const id = String(raw.id);
  const title = String(raw.title || raw.title_english || raw.title_long || id).trim();
  const poster = String(raw.large_cover_image || raw.medium_cover_image || raw.background_image || '').trim();
  const banner = String(raw.background_image || raw.large_cover_image || '').trim();
  return {
    id: `phisher:yts:${id}`,
    repo: 'phisher',
    provider: 'yts',
    providerLabel: 'YTS',
    rawId: id,
    kind: 'movie',
    title,
    year: Number.parseInt(raw.year, 10) || null,
    genres: Array.isArray(raw.genres) ? raw.genres.map(String).filter(Boolean) : [],
    synopsis: String(raw.summary || raw.description_full || '').trim(),
    director: null,
    cast: [],
    runtime: (Number(raw.runtime) || 0) * 60,
    rating: parseRating(raw.rating),
    poster,
    banner: banner || poster,
    posterReferer: '',
    status: 'Released',
    totalEpisodes: 1,
    episodes: [],
    seasons: [],
    torrents: Array.isArray(raw.torrents) ? raw.torrents : [],
    imdbId: /^tt\d{5,}$/.test(String(raw.imdb_code || '').trim()) ? String(raw.imdb_code).trim() : null,
    license: { ...PHISHER_LICENSE, name: 'Phisher Repo · YTS' },
    sourceUrl: String(raw.url || `https://yts.bz/movies/${raw.slug || id}`),
    origin: 'https://yts.bz',
    language: raw.language || null,
    mpaRating: raw.mpa_rating || null,
  };
}

export function createPhisherSources(options = {}) {
  const {
    fetchImpl = fetch,
    now = () => Date.now(),
    timeoutMs = PHISHER_TIMEOUT_MS,
  } = options;

  let ytsBase = '';
  let ytsBaseAt = 0;
  const homeCache = new Map();
  const searchCache = new Map();
  const detailCache = new Map();
  const imdb = createImdbMatcher({ fetchImpl, now });
  const imdbCache = new Map();

  async function fetchJson(url, headers = {}) {
    const res = await fetchImpl(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'no response'} for ${url}`);
    const text = await res.text();
    if (text.length > 3 * 1024 * 1024) throw new Error(`Upstream response too large: ${url}`);
    return JSON.parse(text);
  }

  async function resolveYtsBase(force = false) {
    if (!force && ytsBase && now() - ytsBaseAt < 6 * 60 * 60 * 1000) return ytsBase;
    for (const base of YTS_BASES) {
      try {
        const data = await fetchJson(`${base}/api/v2/list_movies.json?limit=1`, ytsHeaders());
        if (data && data.status === 'ok') {
          ytsBase = base;
          ytsBaseAt = now();
          return base;
        }
      } catch {
        // Try the next mirror.
      }
    }
    if (ytsBase) return ytsBase;
    throw new Error('YTS API is unreachable');
  }

  /* ---------------- AniPm ---------------- */

  async function anipmBrowse(page = 1, limit = 24) {
    const p = clampInt(page, 1, 500, 1);
    const max = clampInt(limit, 1, 48, 24);
    const key = `anipm:${p}:${max}`;
    const cached = homeCache.get(key);
    if (cached && now() - cached.at < HOME_TTL_MS) return cached.value;
    const data = await fetchJson(
      `${ANIPM_BASE}/api/anime/browse?sort=popular&page=${p}`,
      anipmHeaders(),
    );
    const items = (Array.isArray(data.items) ? data.items : [])
      .map(normalizeAnipm)
      .filter(Boolean)
      .slice(0, max);
    const value = {
      provider: 'anipm',
      page: p,
      lastPage: Number(data.lastPage) || p,
      total: Number(data.total) || items.length,
      fetchedAt: now(),
      items,
    };
    homeCache.set(key, { at: now(), value });
    return value;
  }

  async function anipmSearch(q, limit = 24) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const max = clampInt(limit, 1, 48, 24);
    const key = `anipm:${query.toLowerCase()}:${max}`;
    const cached = searchCache.get(key);
    if (cached && now() - cached.at < SEARCH_TTL_MS) return cached.value;
    const data = await fetchJson(
      `${ANIPM_BASE}/api/anime/search?q=${encodeURIComponent(query)}`,
      anipmHeaders(),
    );
    const items = (Array.isArray(data.items) ? data.items : [])
      .map(normalizeAnipm)
      .filter(Boolean)
      .slice(0, max);
    const value = { provider: 'anipm', q: query, fetchedAt: now(), items };
    searchCache.set(key, { at: now(), value });
    return value;
  }

  async function anipmDetail(rawId) {
    const id = String(rawId || '').trim();
    if (!/^\d+$/.test(id)) throw new Error('Invalid AniPm series id');
    const cached = detailCache.get(`anipm:${id}`);
    if (cached && now() - cached.at < DETAIL_TTL_MS) return cached.value;
    const data = await fetchJson(
      `${ANIPM_BASE}/api/anime/series/${encodeURIComponent(id)}?routes=e4`,
      anipmHeaders(),
    );
    const item = normalizeAnipm(data);
    if (!item) throw new Error('AniPm series returned no usable data');
    const value = { ...item, fetchedAt: now() };
    detailCache.set(`anipm:${id}`, { at: now(), value });
    return value;
  }

  function anipmSources(item) {
    const id = encodeURIComponent(item.rawId);
    const sources = [];
    const episodes = item.episodes && item.episodes.length
      ? item.episodes
      : [{ number: 1, sub: true, dub: false }];
    for (const ep of episodes) {
      const number = ep.number || 1;
      const langList = [];
      if (ep.sub !== false) langList.push('sub');
      if (ep.dub) langList.push('dub');
      if (!langList.length) langList.push('sub');
      for (const lang of langList) {
        sources.push({
          label: `${item.kind === 'movie' ? 'Movie' : `EP ${number}`} · ${lang.toUpperCase()}`,
          height: 0,
          width: 0,
          size: 0,
          episode: number,
          lang,
          playMode: 'embed',
          streamUrl: `/api/v1/sources/phisher/stream/anipm/${id}?ep=${number}&lang=${lang}`,
        });
      }
    }
    return sources;
  }

  async function anipmStream(rawId, { ep = 1, lang = 'sub' } = {}) {
    const id = String(rawId || '').trim();
    if (!/^\d+$/.test(id)) throw new Error('Invalid AniPm series id');
    const episode = clampInt(ep, 1, 5000, 1);
    const language = lang === 'dub' ? 'dub' : 'sub';
    const boot = await fetchJson(
      `${ANIPM_BASE}/api/anime/playback-bootstrap/settlar/${encodeURIComponent(id)}?ep=${episode}&lang=${language}&backup=1`,
      anipmHeaders(),
    );
    const selection = String(boot && boot.settlarSelection || '').trim();
    if (!selection) {
      const backup = boot && boot.backupEmbed;
      const backupUrl = backup && typeof backup === 'object' ? backup.url || backup.embedUrl || backup.iframe : '';
      if (/^https?:\/\//i.test(String(backupUrl || ''))) {
        return {
          type: 'embed',
          provider: 'anipm',
          url: String(backupUrl),
          episode,
          lang: language,
          title: String((boot && boot.core && boot.core.title) || ''),
        };
      }
      throw new Error('AniPm playback bootstrap returned no Settlar selection');
    }
    const session = await fetchJson(
      `${ANIPM_BASE}/api/anime/settlar/session?selection=${encodeURIComponent(selection)}&provider=anipm&ep=${episode}&channel=${language}&telemetry=0`,
      anipmHeaders(),
    );
    const embedUrl = String(session && session.embedUrl || '').trim();
    if (!/^https?:\/\//i.test(embedUrl)) throw new Error('AniPm Settlar session returned no embed URL');
    return {
      type: 'embed',
      provider: 'anipm',
      url: embedUrl,
      expiresAt: Number(session.expiresAt) || null,
      episode,
      lang: language,
      title: String((boot && boot.core && boot.core.title) || ''),
    };
  }

  /* ---------------- YTS ---------------- */

  async function ytsList(params) {
    const base = await resolveYtsBase();
    const qs = new URLSearchParams(params);
    const data = await fetchJson(`${base}/api/v2/list_movies.json?${qs.toString()}`, ytsHeaders());
    const payload = data && data.data ? data.data : {};
    return {
      movies: Array.isArray(payload.movies) ? payload.movies : [],
      movieCount: Number(payload.movie_count) || 0,
      pageNumber: Number(payload.page_number) || 1,
    };
  }

  async function ytsHome(limit = 24) {
    const max = clampInt(limit, 1, 48, 24);
    const key = `yts:home:${max}`;
    const cached = homeCache.get(key);
    if (cached && now() - cached.at < HOME_TTL_MS) return cached.value;
    const { movies, movieCount } = await ytsList({
      sort_by: 'download_count',
      order_by: 'desc',
      limit: String(max),
    });
    const items = movies.map(normalizeYts).filter(Boolean).slice(0, max);
    const value = { provider: 'yts', page: 1, total: movieCount || items.length, fetchedAt: now(), items };
    homeCache.set(key, { at: now(), value });
    return value;
  }

  async function ytsSearch(q, limit = 24) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const max = clampInt(limit, 1, 48, 24);
    const key = `yts:${query.toLowerCase()}:${max}`;
    const cached = searchCache.get(key);
    if (cached && now() - cached.at < SEARCH_TTL_MS) return cached.value;
    const { movies, movieCount } = await ytsList({
      query_term: query,
      limit: String(max),
    });
    const items = movies.map(normalizeYts).filter(Boolean).slice(0, max);
    const value = { provider: 'yts', q: query, total: movieCount || items.length, fetchedAt: now(), items };
    searchCache.set(key, { at: now(), value });
    return value;
  }

  async function ytsDetail(rawId) {
    const id = String(rawId || '').trim();
    if (!/^\d+$/.test(id)) throw new Error('Invalid YTS movie id');
    const cached = detailCache.get(`yts:${id}`);
    if (cached && now() - cached.at < DETAIL_TTL_MS) return cached.value;
    const base = await resolveYtsBase();
    const data = await fetchJson(
      `${base}/api/v2/movie_details.json?movie_id=${encodeURIComponent(id)}&with_images=true&with_cast=true`,
      ytsHeaders(),
    );
    const raw = data && data.data && data.data.movie;
    const item = normalizeYts(raw);
    if (!item) throw new Error('YTS movie_details returned no usable data');
    if (!item.imdbId) {
      const lookup = await imdb.find({ title: item.title, year: item.year, kind: 'movie' });
      item.imdbId = lookup || null;
    }
    const value = { ...item, fetchedAt: now() };
    detailCache.set(`yts:${id}`, { at: now(), value });
    return value;
  }

  async function resolveYtsImdb(item) {
    const explicit = String((item && item.imdbId) || '').trim();
    if (/^tt\d{5,}$/.test(explicit)) return explicit;
    const key = String((item && item.rawId) || (item && item.id) || '');
    const cached = imdbCache.get(key);
    if (cached && now() - cached.at < (cached.value ? FALLBACK_TTL_MS : FALLBACK_MISS_TTL_MS)) return cached.value;
    const found = await imdb.find({ title: item && item.title, year: item && item.year, kind: 'movie' });
    imdbCache.set(key, { at: now(), value: found || '' });
    return found || '';
  }

  // YTS has no legal in-browser stream of its own. Every title resolves to the
  // IMDb-matched vidfast embed so playback stays in the app instead of handing
  // off to an external torrent client. One HD source per film.
  async function ytsSources(item) {
    const imdbId = await resolveYtsImdb(item);
    if (!imdbId) return [];
    const url = imdbEmbedUrl(imdbId, { kind: 'movie' });
    if (!url) return [];
    return [
      {
        label: 'HD',
        height: 1080,
        width: 0,
        size: 0,
        playMode: 'iframe',
        provider: 'vidfast',
        streamUrl: url,
      },
    ];
  }

  async function ytsStream(rawId) {
    const item = await ytsDetail(rawId);
    const imdbId = await resolveYtsImdb(item);
    if (!imdbId) throw new Error('No IMDb match for this YTS title');
    const url = imdbEmbedUrl(imdbId, { kind: 'movie' });
    return {
      type: 'embed',
      provider: 'yts',
      url,
      imdbId,
      title: item.title,
    };
  }

  /* ---------------- Public provider surface ---------------- */

  async function home({ provider = 'all', limit = 24 } = {}) {
    const max = clampInt(limit, 1, 48, 24);
    const key = `home:${provider}:${max}`;
    const cached = homeCache.get(key);
    if (cached && now() - cached.at < HOME_TTL_MS) return cached.value;

    const providers = provider === 'all' ? ['anipm', 'yts'] : [provider];
    const sections = [];
    for (const p of providers) {
      try {
        let value = null;
        if (p === 'anipm') value = await anipmBrowse(1, max);
        else if (p === 'yts') value = await ytsHome(max);
        if (value && value.items.length) {
          sections.push({
            key: p,
            label: `${(PHISHER_PROVIDERS.find((x) => x.key === p) || {}).name || p} — live`,
            items: value.items,
          });
        }
      } catch {
        // A provider being down must not take the whole Phisher feed down.
      }
    }
    const items = [];
    const seen = new Set();
    for (let i = 0; items.length < max; i++) {
      let added = false;
      for (const section of sections) {
        const item = section.items[i];
        if (!item) continue;
        added = true;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
        if (items.length >= max) break;
      }
      if (!added) break;
    }
    if (!items.length) throw new Error('No Phisher provider returned content');
    const value = {
      repo: 'phisher',
      provider,
      providers: PHISHER_PROVIDERS,
      fetchedAt: now(),
      sections: sections.map((s) => ({ ...s, items: s.items.slice(0, max) })),
      items: items.slice(0, max),
    };
    homeCache.set(key, { at: now(), value });
    return value;
  }

  async function search({ q, provider = 'all', limit = 24 } = {}) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const max = clampInt(limit, 1, 48, 24);
    const providers = provider === 'all' ? ['anipm', 'yts'] : [provider];
    const batches = [];
    for (const p of providers) {
      try {
        let value = null;
        if (p === 'anipm') value = await anipmSearch(query, max);
        else if (p === 'yts') value = await ytsSearch(query, max);
        if (value && value.items.length) batches.push(value.items);
      } catch {
        // Provider failure is isolated.
      }
    }
    const items = [];
    const seen = new Set();
    for (let i = 0; items.length < max; i++) {
      let added = false;
      for (const batch of batches) {
        const item = batch[i];
        if (!item) continue;
        added = true;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
        if (items.length >= max) break;
      }
      if (!added) break;
    }
    return { repo: 'phisher', provider, q: query, fetchedAt: now(), items };
  }

  async function movie(provider, rawId) {
    if (provider === 'anipm') return anipmDetail(rawId);
    if (provider === 'yts') return ytsDetail(rawId);
    throw new Error('Unknown Phisher provider');
  }

  function sourcesFor(item) {
    if (!item) return [];
    if (item.provider === 'anipm') return anipmSources(item);
    if (item.provider === 'yts') {
      const imdbId = String(item.imdbId || '').trim();
      const url = imdbEmbedUrl(imdbId, { kind: 'movie' });
      if (!url) return [];
      return [{ label: 'HD', height: 1080, width: 0, size: 0, playMode: 'iframe', provider: 'vidfast', streamUrl: url }];
    }
    return [];
  }

  async function movieById(id) {
    const m = /^phisher:([a-z0-9]+):(.+)$/i.exec(String(id || ''));
    if (!m) throw new Error('Invalid Phisher id');
    return movie(m[1].toLowerCase(), m[2]);
  }

  async function stream(provider, rawId, params = {}) {
    if (provider === 'anipm') return anipmStream(rawId, { ep: params.ep, lang: params.lang });
    if (provider === 'yts') return ytsStream(rawId, { hash: params.hash });
    throw new Error('Unknown Phisher provider');
  }

  return {
    providers: () => PHISHER_PROVIDERS,
    home,
    search,
    movie,
    movieById,
    sourcesFor,
    stream,
  };
}

// Mega Repository is one plugin that pulls every repository in at once. Here
// it aggregates the live content backends behind the repositories wired into
// XstreamOne — NetMirror (every OTT section) and the Phisher Repo adapters —
// into one feed.
export function createMegaSources({ netmirror, phisher, yomovies, now = () => Date.now() } = {}) {
  const TTL_MS = 15 * 60 * 1000;
  const cache = new Map();
  const otts = Object.keys(NETMIRROR_OTTS);

  async function home({ limit = 24 } = {}) {
    const max = clampInt(limit, 1, 48, 24);
    const key = `home:${max}`;
    const cached = cache.get(key);
    if (cached && now() - cached.at < TTL_MS) return cached.value;
    const [nmSettled, ph, ym] = await Promise.all([
      Promise.allSettled(otts.map((ott) => netmirror.home({ ott, limit: max }))),
      Promise.resolve()
        .then(() => phisher.home({ provider: 'all', limit: max }))
        .catch(() => null),
      yomovies
        ? Promise.resolve()
            .then(() => yomovies.home({ limit: max }))
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    const sections = [];
    nmSettled.forEach((res, i) => {
      if (res.status !== 'fulfilled' || !res.value || !Array.isArray(res.value.items)) return;
      const items = res.value.items.filter((it) => it && it.id).slice(0, max);
      if (!items.length) return;
      const ott = otts[i];
      sections.push({
        key: `netmirror-${ott}`,
        label: `NetMirror · ${NETMIRROR_OTTS[ott]}`,
        items,
      });
    });
    if (ph && ph.sections) {
      for (const s of ph.sections) {
        sections.push({ key: `phisher-${s.key}`, label: `Phisher · ${s.label}`, items: s.items });
      }
    }
    if (ym && Array.isArray(ym.items) && ym.items.length) {
      sections.push({ key: 'yomovies', label: 'YoMovies', items: ym.items.slice(0, max) });
    }
    if (!sections.length) throw new Error('No Mega source returned content');
    // Round-robin across sections so every backend is represented up front.
    const items = [];
    const seen = new Set();
    for (let i = 0; items.length < max; i++) {
      let added = false;
      for (const section of sections) {
        const item = section.items[i];
        if (!item) continue;
        added = true;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
        if (items.length >= max) break;
      }
      if (!added) break;
    }
    const value = {
      repo: 'mega',
      fetchedAt: now(),
      sections: sections.map((s) => ({ ...s, items: s.items.slice(0, max) })),
      items,
    };
    cache.set(key, { at: now(), value });
    return value;
  }

  async function search({ q, limit = 24 } = {}) {
    const query = String(q || '').trim();
    if (!query) throw new Error('Missing search query');
    const max = clampInt(limit, 1, 48, 24);
    const [nmSettled, ph, ym] = await Promise.all([
      Promise.allSettled(otts.map((ott) => netmirror.search({ q: query, ott, limit: max }))),
      Promise.resolve()
        .then(() => phisher.search({ q: query, provider: 'all', limit: max }))
        .catch(() => null),
      yomovies
        ? Promise.resolve()
            .then(() => yomovies.search({ q: query, limit: max }))
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    const batches = [];
    nmSettled.forEach((res) => {
      if (res.status === 'fulfilled' && res.value && Array.isArray(res.value.items)) {
        batches.push(res.value.items);
      }
    });
    if (ph && Array.isArray(ph.items)) batches.push(ph.items);
    if (ym && Array.isArray(ym.items)) batches.push(ym.items);
    const items = [];
    const seen = new Set();
    for (let i = 0; items.length < max; i++) {
      let added = false;
      for (const batch of batches) {
        const item = batch[i];
        if (!item) continue;
        added = true;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
        if (items.length >= max) break;
      }
      if (!added) break;
    }
    return { repo: 'mega', q: query, fetchedAt: now(), items };
  }

  return { home, search };
}
