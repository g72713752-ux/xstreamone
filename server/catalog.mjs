import { readFileSync } from 'node:fs';

export const SORTS = ['popular', 'rating', 'newest', 'oldest', 'title', 'runtime', 'relevance', 'random'];

export function loadCatalogFile(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  if (!raw || !Array.isArray(raw.movies)) {
    throw new Error(`Invalid catalog file: ${path}`);
  }
  return raw;
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function buildPosterSvg(movie) {
  let hash = 2166136261;
  for (const ch of String(movie.id)) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  const hue2 = (hue + 42) % 360;
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  const words = String(movie.title || 'Untitled').split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    if ((line + ' ' + word).trim().length > 18 && line) {
      lines.push(line.trim());
      line = word;
    } else {
      line = (line + ' ' + word).trim();
    }
    if (lines.length === 3) break;
  }
  if (line && lines.length < 4) lines.push(line.trim());
  const shown = lines.slice(0, 4);
  const fontSize = shown.length >= 3 ? 64 : shown.length === 2 ? 74 : 86;
  const startY = 420 - (shown.length - 1) * (fontSize * 0.52);
  const text = shown
    .map((l, i) => `<text x="64" y="${Math.round(startY + i * fontSize * 1.02)}" font-family="Arial Narrow, Arial, sans-serif" font-weight="800" font-size="${fontSize}" fill="#ffffff" letter-spacing="-1">${esc(l)}</text>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue} 52% 20%)"/>
      <stop offset="0.55" stop-color="hsl(${hue2} 58% 13%)"/>
      <stop offset="1" stop-color="#07070b"/>
    </linearGradient>
    <radialGradient id="r" cx="0.82" cy="0.12" r="0.85">
      <stop offset="0" stop-color="hsl(${hue2} 88% 54%)" stop-opacity="0.48"/>
      <stop offset="1" stop-color="hsl(${hue2} 88% 54%)" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0.45" stop-color="#050508" stop-opacity="0"/>
      <stop offset="1" stop-color="#050508" stop-opacity="0.78"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="675" fill="url(#g)"/>
  <rect width="1200" height="675" fill="url(#r)"/>
  <rect width="1200" height="675" fill="url(#fade)"/>
  <g stroke="#ff453a" stroke-width="2" opacity="0.65">
    <line x1="64" y1="128" x2="238" y2="128"/>
  </g>
  <text x="64" y="112" font-family="Arial, sans-serif" font-size="24" font-weight="800" fill="#ff453a" letter-spacing="6">XSTREAMONE</text>
  <text x="1136" y="112" text-anchor="end" font-family="Arial, sans-serif" font-size="16" font-weight="700" fill="#ffffff" opacity="0.55" letter-spacing="4">OPEN CINEMA</text>
  ${text}
  <text x="64" y="596" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="#ff5a4f" letter-spacing="2">${esc(movie.year || '')}</text>
  <text x="${movie.year ? 190 : 64}" y="596" font-family="Arial, sans-serif" font-size="24" fill="#d4d4dc" opacity="0.9">${esc((movie.genres || []).slice(0, 2).join(' · '))}</text>
  <circle cx="1080" cy="596" r="46" fill="#ff453a" opacity="0.92"/>
  <path d="M1067 573 L1101 596 L1067 619 Z" fill="#0b0b0f"/>
</svg>`;
}

function normalizeMovie(raw) {
  const sources = (raw.sources || []).map((s) => ({
    label: s.label || 'SD',
    height: Number(s.height) || 0,
    width: Number(s.width) || 0,
    size: Number(s.size) || 0,
    url: s.url,
    fileName: s.fileName || '',
  }));
  const subtitles = (raw.subtitles || []).map((s) => ({
    language: s.language || 'English',
    format: s.format || 'srt',
    url: s.url,
    fileName: s.fileName || '',
  }));
  return {
    ...raw,
    id: String(raw.id),
    title: String(raw.title || 'Untitled'),
    year: Number(raw.year) || null,
    genres: Array.isArray(raw.genres) ? raw.genres.filter(Boolean) : [],
    synopsis: String(raw.synopsis || ''),
    director: raw.director || null,
    runtime: Number(raw.runtime) || 0,
    rating: Number.isFinite(Number(raw.rating)) && raw.rating != null ? Number(raw.rating) : null,
    downloads: Number(raw.downloads) || 0,
    poster: raw.poster || `https://archive.org/services/img/${encodeURIComponent(String(raw.id))}`,
    sources,
    subtitles,
    license: raw.license || { name: 'Public Domain', url: '' },
    sourceUrl: raw.sourceUrl || '',
    added: raw.added || null,
  };
}

export function createCatalog(raw) {
  const movies = (raw.movies || []).map(normalizeMovie).filter((m) => m.id && m.sources.length > 0);
  const byId = new Map(movies.map((m) => [m.id, m]));
  const genreNames = new Map();
  for (const m of movies) {
    for (const g of m.genres) {
      const key = g.toLowerCase();
      if (!genreNames.has(key)) genreNames.set(key, g);
    }
  }

  function posterPath(id) {
    return `/api/v1/movies/${encodeURIComponent(id)}/poster`;
  }

  function summary(m) {
    return {
      id: m.id,
      title: m.title,
      year: m.year,
      genres: m.genres,
      runtime: m.runtime,
      rating: m.rating,
      downloads: m.downloads,
      poster: posterPath(m.id),
      backdrop: posterPath(m.id),
      sourceCount: m.sources.length,
      hasSubtitles: m.subtitles.length > 0,
      license: m.license?.name || 'Public Domain',
    };
  }

  function detail(m) {
    const id = encodeURIComponent(m.id);
    return {
      ...summary(m),
      synopsis: m.synopsis,
      director: m.director,
      license: m.license,
      sourceUrl: m.sourceUrl,
      added: m.added,
      sources: m.sources.map((s, i) => ({
        label: s.label,
        height: s.height,
        width: s.width,
        size: s.size,
        streamUrl: `/api/v1/movies/${id}/stream?source=${i}`,
      })),
      subtitles: m.subtitles.map((s, i) => ({
        language: s.language,
        format: 'vtt',
        url: `/api/v1/movies/${id}/subtitles/${i}.vtt`,
      })),
    };
  }

  function scoreQuery(m, q) {
    if (!q) return 1;
    const needle = q.toLowerCase();
    const title = m.title.toLowerCase();
    let score = 0;
    if (title === needle) score += 12;
    else if (title.startsWith(needle)) score += 8;
    else if (title.includes(needle)) score += 5;
    if (m.director && m.director.toLowerCase().includes(needle)) score += 3;
    if (m.genres.some((g) => g.toLowerCase().includes(needle))) score += 3;
    if (m.synopsis.toLowerCase().includes(needle)) score += 1;
    if (String(m.year) === needle) score += 4;
    return score;
  }

  function filterList(query = {}) {
    const q = String(query.q || query.search || '').trim();
    // Unknown genres simply match nothing instead of silently disabling the filter.
    const genreKey = String(query.genre || '').trim().toLowerCase();
    const year = query.year ? Number.parseInt(query.year, 10) : null;
    const decadeRaw = String(query.decade || '').replace(/s$/i, '');
    const decade = /^\d{3,4}$/.test(decadeRaw) ? Number.parseInt(decadeRaw, 10) : null;
    const minRating = query.minRating ? Number(query.minRating) : null;
    const maxRuntime = query.maxRuntime ? Number(query.maxRuntime) : null;

    let items = [];
    for (const m of movies) {
      if (genreKey && !m.genres.some((g) => g.toLowerCase() === genreKey)) continue;
      if (Number.isFinite(year) && m.year !== year) continue;
      if (Number.isFinite(decade) && (m.year == null || m.year < decade || m.year >= decade + 10)) continue;
      if (Number.isFinite(minRating) && (m.rating == null || m.rating < minRating)) continue;
      if (Number.isFinite(maxRuntime) && m.runtime > maxRuntime) continue;
      const score = scoreQuery(m, q);
      if (q && score <= 0) continue;
      items.push({ movie: m, score });
    }
    return items;
  }

  function sortItems(items, sort, hasQuery) {
    const byDownloads = (a, b) => b.movie.downloads - a.movie.downloads;
    const byRating = (a, b) =>
      (b.movie.rating ?? 0) - (a.movie.rating ?? 0) || byDownloads(a, b);
    const map = {
      popular: byDownloads,
      rating: byRating,
      newest: (a, b) => (b.movie.year ?? 0) - (a.movie.year ?? 0) || byDownloads(a, b),
      oldest: (a, b) => (a.movie.year ?? 9999) - (b.movie.year ?? 9999) || byDownloads(a, b),
      title: (a, b) => a.movie.title.localeCompare(b.movie.title),
      runtime: (a, b) => a.movie.runtime - b.movie.runtime || byDownloads(a, b),
      relevance: (a, b) => b.score - a.score || byRating(a, b),
      random: () => Math.random() - 0.5,
    };
    const chosen = map[sort] || (hasQuery ? map.relevance : map.popular);
    return [...items].sort(chosen);
  }

  function list(query = {}) {
    const q = String(query.q || query.search || '').trim();
    const sort = SORTS.includes(query.sort) ? query.sort : q ? 'relevance' : 'popular';
    const limit = clampInt(query.limit, 1, 60, 24);
    const page = clampInt(query.page, 1, 100000, 1);
    const genreRaw = String(query.genre || '').trim();
    const genre = genreRaw ? genreNames.get(genreRaw.toLowerCase()) || genreRaw : '';
    const filtered = filterList(query);
    const sorted = sortItems(filtered, sort, Boolean(q));
    const total = sorted.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const slice = sorted.slice((page - 1) * limit, page * limit).map((x) => x.movie);
    return {
      page,
      limit,
      total,
      totalPages,
      hasMore: page * limit < total,
      sort,
      applied: {
        q: q || null,
        genre: genre || null,
        year: Number.isFinite(Number(query.year)) && query.year ? Number(query.year) : null,
        decade: query.decade || null,
        minRating: query.minRating ? Number(query.minRating) : null,
      },
      items: slice.map(summary),
    };
  }

  // Every matching movie with its query score, unfiltered by pagination.
  // Used by the unified catalogue to merge the archive with live sources.
  function all(query = {}) {
    const q = String(query.q || query.search || '').trim();
    return { q, entries: filterList(query) };
  }

  function related(id, limit = 8) {
    const m = byId.get(id);
    if (!m) return null;
    const max = clampInt(limit, 1, 24, 8);
    const others = movies.filter((x) => x.id !== m.id);
    const scored = others.map((x) => {
      let overlap = 0;
      for (const g of x.genres) if (m.genres.includes(g)) overlap++;
      let score = overlap * 10;
      if (x.director && m.director && x.director === m.director) score += 6;
      if (x.year && m.year && Math.abs(x.year - m.year) <= 5) score += 2;
      score += Math.log10(x.downloads + 10) * 0.5;
      return { x, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, max).map((s) => summary(s.x));
  }

  function get(id) {
    const m = byId.get(id);
    if (!m) return null;
    return { ...detail(m), related: related(id, 8) };
  }

  function genres() {
    const counts = new Map();
    for (const m of movies) for (const g of m.genres) counts.set(g, (counts.get(g) || 0) + 1);
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  function years() {
    const counts = new Map();
    for (const m of movies) {
      if (!m.year) continue;
      counts.set(m.year, (counts.get(m.year) || 0) + 1);
    }
    return [...counts.entries()]
      .map(([year, count]) => ({ year, count }))
      .sort((a, b) => b.year - a.year);
  }

  function topBy(sort, limit, extra = {}) {
    const res = list({ ...extra, sort, limit, page: 1 });
    return res.items;
  }

  function featured(limit = 6) {
    const scored = movies
      .map((m) => ({
        m,
        score: (m.rating ?? 3.4) * Math.log10(m.downloads + 100) * (m.runtime >= 35 * 60 ? 1.06 : 1),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    return scored.map(({ m }) => ({
      ...detail(m),
      // Featured cards never need the full synopsis repeated per slide; keep it, clients clamp visually.
    }));
  }

  function collections() {
    const defs = [
      { slug: 'trending', title: 'Trending Now', subtitle: 'The films everyone is pressing play on', query: { sort: 'popular' }, limit: 14, href: '/movies?sort=popular' },
      { slug: 'top-rated', title: 'Top Rated', subtitle: 'Audience favourites above 4.2', query: { sort: 'rating', minRating: 4.2 }, limit: 14, href: '/movies?sort=rating&minRating=4.2' },
      { slug: 'newly-added', title: 'Newest Additions', subtitle: 'Fresh transfers and modern open films', query: { sort: 'newest' }, limit: 14, href: '/movies?sort=newest' },
      { slug: 'film-noir', title: 'Film Noir', subtitle: 'Shadows, smoke and double crosses', query: { genre: 'Film Noir', sort: 'popular' }, limit: 14, href: '/movies?genre=Film%20Noir' },
      { slug: 'sci-fi', title: 'Sci-Fi & Beyond', subtitle: 'Atomic-age futures and open-source worlds', query: { genre: 'Sci-Fi', sort: 'popular' }, limit: 14, href: '/movies?genre=Sci-Fi' },
      { slug: 'horror', title: 'Gothic & Horror', subtitle: 'Haunted houses and midnight monsters', query: { genre: 'Horror', sort: 'popular' }, limit: 14, href: '/movies?genre=Horror' },
      { slug: 'animation', title: 'Animation Classics', subtitle: 'Hand-drawn shorts and landmark open films', query: { genre: 'Animation', sort: 'popular' }, limit: 14, href: '/movies?genre=Animation' },
      { slug: 'quick-gems', title: 'Quick Gems', subtitle: 'Short films you can finish in one sitting', query: { maxRuntime: 20 * 60, sort: 'rating' }, limit: 14, href: '/movies?maxRuntime=1200&sort=rating' },
      { slug: 'westerns', title: 'Western Frontier', subtitle: 'High plains drifters and outlaws', query: { genre: 'Western', sort: 'popular' }, limit: 14, href: '/movies?genre=Western' },
      { slug: 'silent-era', title: 'The Silent Era', subtitle: 'Masterworks before the microphone', query: { genre: 'Silent Film', sort: 'rating' }, limit: 14, href: '/movies?genre=Silent%20Film' },
    ];
    return defs
      .map((d) => ({ slug: d.slug, title: d.title, subtitle: d.subtitle, href: d.href, items: topBy(d.query.sort, d.limit, d.query) }))
      .filter((c) => c.items.length >= 3);
  }

  function home() {
    return {
      featured: featured(6),
      collections: collections(),
      genres: genres().filter((g) => g.count >= 3).slice(0, 14),
      stats: stats(),
    };
  }

  function stats() {
    const totalRuntime = movies.reduce((sum, m) => sum + m.runtime, 0);
    let publicDomain = 0;
    let creativeCommons = 0;
    for (const m of movies) {
      const name = String(m.license?.name || '').toLowerCase();
      const url = String(m.license?.url || '').toLowerCase();
      // CC0, the Public Domain Mark and "Public Domain" labels are all public
      // domain dedications even though they live on creativecommons.org.
      const isPublicDomain = /public[\s-]*domain|publicdomain|cc0|zero/.test(name) || /publicdomain|\/zero\//.test(url);
      const isCc = /cc[\s-]*by|creative[\s-]*commons/.test(name) || /creativecommons\.org\/(licenses|licences)\//.test(url);
      if (!isPublicDomain && isCc) creativeCommons++;
      else publicDomain++;
    }
    return {
      movies: movies.length,
      genres: genres().length,
      yearsSpanned: (() => {
        const ys = movies.map((m) => m.year).filter(Boolean);
        return ys.length ? `${Math.min(...ys)}–${Math.max(...ys)}` : '';
      })(),
      totalRuntimeMinutes: Math.round(totalRuntime / 60),
      sources: movies.reduce((sum, m) => sum + m.sources.length, 0),
      subtitled: movies.filter((m) => m.subtitles.length > 0).length,
      licenses: { publicDomain, creativeCommons },
      source: 'Internet Archive',
    };
  }

  function randomId() {
    if (!movies.length) return null;
    return movies[Math.floor(Math.random() * movies.length)].id;
  }

  function rawMovie(id) {
    return byId.get(id) || null;
  }

  return {
    meta: raw.meta || {},
    movies,
    byId,
    summary,
    detail,
    list,
    all,
    get,
    related,
    genres,
    years,
    featured,
    collections,
    home,
    stats,
    randomId,
    rawMovie,
    posterSvg: (movie) => buildPosterSvg(movie),
  };
}

export function srtToVtt(input) {
  let text = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(text.trimStart())) return text.trimStart();
  const pad = (frac) => frac.padEnd(3, '0');
  // Full timestamps: HH:MM:SS,mmm — the archive's auto-generated SRT files
  // sometimes use one or two fractional digits, so accept 1–3 and pad.
  text = text.replace(
    /(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/g,
    (_, ts, frac) => `${ts}.${pad(frac)}`,
  );
  // Some SRT files omit hours: MM:SS,mmm --> MM:SS,mmm
  text = text.replace(
    /(^|\n)(\d{1,2}:\d{2})[,.](\d{1,3})(?=\s*-->)/g,
    (_, pre, ts, frac) => `${pre}00:${ts}.${pad(frac)}`,
  );
  text = text.replace(
    /(-->\s*)(\d{1,2}:\d{2})[,.](\d{1,3})/g,
    (_, arrow, ts, frac) => `${arrow}00:${ts}.${pad(frac)}`,
  );
  return `WEBVTT\n\n${text.trim()}\n`;
}
