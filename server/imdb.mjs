// Shared IMDb suggestion matcher + vidsrc embed URL builder.
//
// YoMovies, NetMirror and YTS all need the same lookup: clean a title, query
// IMDb's public suggestion endpoint, score candidates by title, year and kind,
// and cache the winning tt-id. One implementation keeps scoring identical
// across adapters and avoids three drifting copies.

const IMDB_SUGGEST_BASE = 'https://v2.sg.media-imdb.com/suggestion';
export const EMBED_BASE = 'https://vidsrc.si/embed';
export const FALLBACK_TTL_MS = 12 * 60 * 60 * 1000;
export const FALLBACK_MISS_TTL_MS = 10 * 60 * 1000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export function normalizeTitle(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function titleMatchScore(queryTitle, candidateTitle) {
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

export function imdbEmbedUrl(imdbId, { kind = 'movie', season = 1, episode = 1 } = {}) {
  const id = String(imdbId || '').trim();
  if (!/^tt\d{5,}$/.test(id)) return '';
  if (kind === 'series') return `${EMBED_BASE}/tv/${id}/${Number(season) || 1}/${Number(episode) || 1}`;
  return `${EMBED_BASE}/movie/${id}`;
}

export function createImdbMatcher({ fetchImpl = fetch, now = () => Date.now(), ttlMs = FALLBACK_TTL_MS } = {}) {
  const cache = new Map();
  const missTtlMs = Math.min(ttlMs, FALLBACK_MISS_TTL_MS);
  const MAX_ENTRIES = 600;

  function cacheSet(key, value) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  }

  async function find({ title, year, kind = 'movie' } = {}) {
    // YTS-style display titles carry the year in the string ("Title (2026)");
    // IMDb suggestions never match that suffix, so strip it before scoring.
    const clean = normalizeTitle(String(title || '').replace(/\s*\(\d{4}\)\s*$/, ''));
    if (!clean) return '';
    const key = `${kind}:${clean}:${Number(year) || ''}`;
    const cached = cache.get(key);
    if (cached && now() - cached.at < (cached.value ? ttlMs : missTtlMs)) return cached.value;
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
        const qid = String((row && row.qid) || row.q || '');
        const kindBonus = wantedSeries
          ? (/tvSeries|tvMiniSeries|tvShort|tvEpisode/i.test(qid) ? 4 : 0)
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
    cacheSet(key, { at: now(), value });
    return value;
  }

  return { find };
}
