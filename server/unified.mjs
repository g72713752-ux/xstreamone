// Unified catalogue for XstreamOne.
//
// One merged pool over the bundled archive, NetMirror (Netflix, Prime Video,
// Disney+/Hotstar) and the Phisher providers (AniPm, YTS). Live sections are
// fetched server-side and cached; filters and explicit sorts run across the
// whole merged pool, while popular/relevance keep the round-robin interleave
// so every source is represented up front.

import { NETMIRROR_OTTS } from './sources.mjs';

export const UNIFIED_SORTS = ['popular', 'rating', 'newest', 'oldest', 'title', 'runtime', 'relevance', 'random'];

const HOME_PER_SOURCE = 24;
const SEARCH_PER_SOURCE = 16;
const HOME_POOL_TTL_MS = 10 * 60 * 1000;
const SEARCH_POOL_TTL_MS = 5 * 60 * 1000;
const MAX_SEARCH_POOLS = 80;

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cacheSet(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
}

function archiveSummary(catalog, movie, score) {
  const base = catalog.summary(movie);
  return {
    ...base,
    synopsis: movie.synopsis || '',
    kind: 'movie',
    source: 'archive',
    sourceLabel: 'XStreamOne Archive',
    _score: score,
  };
}

function liveSummary(item, family) {
  const id = String(item.id);
  const poster = `/api/v1/movies/${encodeURIComponent(id)}/poster`;
  const licenseName = item.license && typeof item.license === 'object' ? item.license.name : item.license;
  let sourceLabel = 'Phisher Repo';
  if (family === 'netmirror') sourceLabel = `NetMirror · ${item.ottLabel || item.ott || 'Netflix'}`;
  else if (family === 'yomovies') sourceLabel = 'YoMovies';
  else if (item.provider === 'anipm') sourceLabel = 'AniPm';
  else if (item.provider === 'yts') sourceLabel = 'YTS';
  else if (item.providerLabel) sourceLabel = item.providerLabel;
  return {
    id,
    title: String(item.title || 'Untitled'),
    year: Number.isFinite(Number(item.year)) && item.year ? Number(item.year) : null,
    genres: Array.isArray(item.genres) ? item.genres.filter(Boolean) : [],
    runtime: Number(item.runtime) || 0,
    rating: item.rating != null && Number.isFinite(Number(item.rating)) ? Number(item.rating) : null,
    downloads: 0,
    poster,
    backdrop: poster,
    sourceCount: 1,
    hasSubtitles: false,
    license:
      licenseName ||
      (family === 'netmirror' ? 'NetMirror' : family === 'yomovies' ? 'YoMovies' : 'Phisher Repo'),
    synopsis: String(item.synopsis || ''),
    kind: item.kind === 'series' ? 'series' : 'movie',
    source: family,
    sourceLabel,
    _score: 5,
  };
}

function toPublic(item) {
  if (!item) return null;
  const { _score, ...rest } = item;
  return rest;
}

function parseFilters(query) {
  const q = String(query.q || query.search || '').trim();
  const genreRaw = String(query.genre || '').trim();
  const year = query.year ? Number.parseInt(query.year, 10) : null;
  const decadeRaw = String(query.decade || '').replace(/s$/i, '');
  const decade = /^\d{3,4}$/.test(decadeRaw) ? Number.parseInt(decadeRaw, 10) : null;
  const minRating = query.minRating ? Number(query.minRating) : null;
  const maxRuntime = query.maxRuntime ? Number(query.maxRuntime) : null;
  return {
    q,
    genreRaw,
    genreKey: genreRaw.toLowerCase(),
    year: Number.isFinite(year) ? year : null,
    decade,
    minRating: Number.isFinite(minRating) ? minRating : null,
    maxRuntime: Number.isFinite(maxRuntime) ? maxRuntime : null,
  };
}

function matchesFilters(item, f) {
  if (f.genreKey && !(item.genres || []).some((g) => String(g).toLowerCase() === f.genreKey)) return false;
  if (f.year != null && item.year !== f.year) return false;
  if (f.decade != null && (item.year == null || item.year < f.decade || item.year >= f.decade + 10)) return false;
  if (f.minRating != null && (item.rating == null || item.rating < f.minRating)) return false;
  if (f.maxRuntime != null && (Number(item.runtime) || 0) > f.maxRuntime) return false;
  return true;
}

function interleave(sections) {
  const out = [];
  const seen = new Set();
  let maxLen = 0;
  for (const section of sections) maxLen = Math.max(maxLen, section.items.length);
  for (let i = 0; i < maxLen; i++) {
    for (const section of sections) {
      const item = section.items[i];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

function compareRating(a, b) {
  return (
    (b.rating ?? 0) - (a.rating ?? 0) ||
    (b.downloads || 0) - (a.downloads || 0) ||
    a.title.localeCompare(b.title)
  );
}

function sortMerged(items, sort) {
  const copy = [...items];
  if (sort === 'rating') return copy.sort(compareRating);
  if (sort === 'newest') {
    return copy.sort(
      (a, b) => (b.year ?? 0) - (a.year ?? 0) || compareRating(a, b) || a.title.localeCompare(b.title),
    );
  }
  if (sort === 'oldest') {
    return copy.sort(
      (a, b) => (a.year ?? 9999) - (b.year ?? 9999) || compareRating(a, b) || a.title.localeCompare(b.title),
    );
  }
  if (sort === 'title') return copy.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === 'runtime') {
    return copy.sort(
      (a, b) => (a.runtime || 0) - (b.runtime || 0) || a.title.localeCompare(b.title),
    );
  }
  if (sort === 'random') {
    return copy
      .map((item) => ({ item, key: Math.random() }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);
  }
  return copy;
}

export function createUnifiedCatalog({ catalog, sources, phisher, yomovies, now = () => Date.now() } = {}) {
  if (!catalog) throw new Error('createUnifiedCatalog requires a catalogue');
  if (!sources) throw new Error('createUnifiedCatalog requires the NetMirror source adapter');
  if (!phisher) throw new Error('createUnifiedCatalog requires the Phisher source adapter');

  const otts = Object.keys(NETMIRROR_OTTS);
  const phisherProviders = [
    ['anipm', 'AniPm'],
    ['yts', 'YTS'],
  ];

  let homePool = null;
  let homePending = null;
  const searchPools = new Map();
  const searchPending = new Map();

  function archiveHomeSection() {
    const items = catalog.movies
      .map((m) => archiveSummary(catalog, m, 1))
      .sort((a, b) => (b.downloads || 0) - (a.downloads || 0) || a.title.localeCompare(b.title));
    return { key: 'archive', label: 'XStreamOne Archive', source: 'archive', items };
  }

  async function buildHomeSections() {
    const [nmSettled, phValue, ymValue] = await Promise.all([
      Promise.allSettled(otts.map((ott) => sources.home({ ott, limit: HOME_PER_SOURCE }))),
      Promise.resolve()
        .then(() => phisher.home({ provider: 'all', limit: HOME_PER_SOURCE }))
        .catch(() => null),
      yomovies
        ? Promise.resolve()
            .then(() => yomovies.home({ limit: HOME_PER_SOURCE }))
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    const sections = [archiveHomeSection()];

    nmSettled.forEach((res, i) => {
      if (res.status !== 'fulfilled' || !res.value || !Array.isArray(res.value.items)) return;
      const ott = otts[i];
      const items = res.value.items
        .filter((it) => it && it.id)
        .slice(0, HOME_PER_SOURCE)
        .map((it) => liveSummary(it, 'netmirror'));
      if (!items.length) return;
      sections.push({
        key: `netmirror-${ott}`,
        label: `NetMirror · ${NETMIRROR_OTTS[ott]}`,
        source: 'netmirror',
        items,
      });
    });

    if (phValue && Array.isArray(phValue.sections)) {
      for (const section of phValue.sections) {
        const rawKey = String(section.key || '');
        const items = (Array.isArray(section.items) ? section.items : [])
          .filter((it) => it && it.id)
          .slice(0, HOME_PER_SOURCE)
          .map((it) => liveSummary(it, 'phisher'));
        if (!items.length) continue;
        const label =
          rawKey === 'anipm' ? 'AniPm' : rawKey === 'yts' ? 'YTS' : String(section.label || 'Phisher Repo');
        sections.push({ key: `phisher-${rawKey}`, label, source: 'phisher', items });
      }
    }

    if (ymValue && Array.isArray(ymValue.items)) {
      const items = ymValue.items
        .filter((it) => it && it.id)
        .slice(0, HOME_PER_SOURCE)
        .map((it) => liveSummary(it, 'yomovies'));
      if (items.length) {
        sections.push({ key: 'yomovies', label: 'YoMovies', source: 'yomovies', items });
      }
    }

    return sections;
  }

  async function getHomeSections() {
    if (homePool && now() - homePool.at < HOME_POOL_TTL_MS) return homePool.value;
    if (homePending) return homePending;
    homePending = (async () => {
      try {
        const sections = await buildHomeSections();
        homePool = { at: now(), value: sections };
        return sections;
      } finally {
        homePending = null;
      }
    })();
    return homePending;
  }

  async function buildSearchSections(q) {
    const archive = catalog.all({ q });
    const archiveItems = archive.entries
      .map(({ movie, score }) => archiveSummary(catalog, movie, score))
      .sort((a, b) => b._score - a._score || compareRating(a, b));

    const [nmSettled, phSettled, ymSettled] = await Promise.all([
      Promise.allSettled(otts.map((ott) => sources.search({ q, ott, limit: SEARCH_PER_SOURCE }))),
      Promise.allSettled(
        phisherProviders.map(([provider]) => phisher.search({ q, provider, limit: SEARCH_PER_SOURCE })),
      ),
      yomovies
        ? Promise.resolve()
            .then(() => yomovies.search({ q, limit: SEARCH_PER_SOURCE }))
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    const sections = [];
    if (archiveItems.length) {
      sections.push({ key: 'archive', label: 'XStreamOne Archive', source: 'archive', items: archiveItems });
    }

    nmSettled.forEach((res, i) => {
      if (res.status !== 'fulfilled' || !res.value || !Array.isArray(res.value.items)) return;
      const ott = otts[i];
      const items = res.value.items
        .filter((it) => it && it.id)
        .slice(0, SEARCH_PER_SOURCE)
        .map((it) => liveSummary(it, 'netmirror'));
      if (!items.length) return;
      sections.push({
        key: `netmirror-${ott}`,
        label: `NetMirror · ${NETMIRROR_OTTS[ott]}`,
        source: 'netmirror',
        items,
      });
    });

    phSettled.forEach((res, i) => {
      if (res.status !== 'fulfilled' || !res.value || !Array.isArray(res.value.items)) return;
      const [provider, label] = phisherProviders[i];
      const items = res.value.items
        .filter((it) => it && it.id)
        .slice(0, SEARCH_PER_SOURCE)
        .map((it) => liveSummary(it, 'phisher'));
      if (!items.length) return;
      sections.push({ key: `phisher-${provider}`, label, source: 'phisher', items });
    });

    if (ymSettled && Array.isArray(ymSettled.items)) {
      const items = ymSettled.items
        .filter((it) => it && it.id)
        .slice(0, SEARCH_PER_SOURCE)
        .map((it) => liveSummary(it, 'yomovies'));
      if (items.length) {
        sections.push({ key: 'yomovies', label: 'YoMovies', source: 'yomovies', items });
      }
    }

    return sections;
  }

  async function getSearchSections(q) {
    const key = q.trim().toLowerCase();
    const cached = searchPools.get(key);
    if (cached && now() - cached.at < SEARCH_POOL_TTL_MS) return cached.value;
    if (searchPending.has(key)) return searchPending.get(key);
    const promise = (async () => {
      try {
        const sections = await buildSearchSections(q);
        cacheSet(searchPools, key, { at: now(), value: sections }, MAX_SEARCH_POOLS);
        return sections;
      } finally {
        searchPending.delete(key);
      }
    })();
    searchPending.set(key, promise);
    return promise;
  }

  async function list(query = {}) {
    const f = parseFilters(query);
    const rawSort = String(query.sort || '').trim().toLowerCase();
    const sort = UNIFIED_SORTS.includes(rawSort) ? rawSort : f.q ? 'relevance' : 'popular';
    const limit = clampInt(query.limit, 1, 60, 24);
    const page = clampInt(query.page, 1, 100000, 1);

    const sections = f.q ? await getSearchSections(f.q) : await getHomeSections();
    const filtered = sections
      .map((section) => ({ ...section, items: section.items.filter((item) => matchesFilters(item, f)) }))
      .filter((section) => section.items.length > 0);

    let merged = interleave(filtered);
    if (sort !== 'popular' && sort !== 'relevance') merged = sortMerged(merged, sort);

    const total = merged.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const slice = merged.slice((page - 1) * limit, page * limit).map(toPublic);
    const applied = {
      q: f.q || null,
      genre: f.genreRaw || null,
      year: f.year,
      decade: query.decade || null,
      minRating: f.minRating,
    };
    return {
      page,
      limit,
      total,
      totalPages,
      hasMore: page * limit < total,
      sort,
      applied,
      sources: filtered.map((section) => ({
        key: section.key,
        label: section.label,
        source: section.source,
        count: section.items.length,
      })),
      items: slice,
    };
  }

  async function meta() {
    const sections = await getHomeSections();
    const genreCounts = new Map();
    const yearCounts = new Map();
    let total = 0;
    for (const section of sections) {
      for (const item of section.items) {
        total++;
        for (const g of item.genres || []) {
          const key = String(g).toLowerCase();
          if (!key) continue;
          const entry = genreCounts.get(key);
          if (entry) entry.count++;
          else genreCounts.set(key, { name: String(g), count: 1 });
        }
        if (item.year) yearCounts.set(item.year, (yearCounts.get(item.year) || 0) + 1);
      }
    }
    const genres = [...genreCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const years = [...yearCounts.entries()]
      .map(([year, count]) => ({ year, count }))
      .sort((a, b) => b.year - a.year);
    return {
      genres,
      years,
      total,
      sources: sections.map((section) => ({
        key: section.key,
        label: section.label,
        source: section.source,
        live: section.source !== 'archive',
        count: section.items.length,
      })),
    };
  }

  async function random() {
    const sections = await getHomeSections();
    const merged = interleave(sections);
    if (!merged.length) return null;
    return toPublic(merged[Math.floor(Math.random() * merged.length)]);
  }

  return { list, meta, random };
}
