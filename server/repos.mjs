// Source-repository integration for XstreamOne.
//
// XstreamOne aggregates Cloudstream repository manifests (NetMirror, Phisher
// Repo and the Mega Repository), normalises every provider they expose and
// serves them through this site's own API. All upstream fetches happen
// server-side, so the browser only ever talks to the XstreamOne origin.

const REPO_TIMEOUT_MS = 12000;
const REPO_TTL_MS = 6 * 60 * 60 * 1000;
const REPO_MAX_BYTES = 4 * 1024 * 1024;

export const REPO_DEFS = [
  {
    key: 'netmirror',
    name: 'NetMirror',
    description: 'Netflix, Prime Video and Disney+ Hotstar content in multiple languages.',
    siteUrl: 'https://github.com/Sushan64/NetMirror-Extension',
    repoUrl: 'https://raw.githubusercontent.com/Sushan64/NetMirror-Extension/refs/heads/builds/Netflix.json',
    accent: '#e50914',
  },
  {
    key: 'phisher',
    name: 'Phisher Repo',
    description: 'A large catalogue of Cloudstream providers for movies, series, anime and more.',
    siteUrl: 'https://github.com/phisher98/cloudstream-extensions-phisher',
    repoUrl: 'https://raw.githubusercontent.com/phisher98/cloudstream-extensions-phisher/refs/heads/builds/repo.json',
    accent: '#8b5cf6',
  },
  {
    key: 'mega',
    name: 'Mega Repository',
    description: 'One plugin that pulls in every repository at once — add them all in a single step.',
    siteUrl: 'https://github.com/self-similarity/MegaRepo',
    repoUrl: 'https://raw.githubusercontent.com/self-similarity/MegaRepo/builds/repo.json',
    accent: '#14b8a6',
  },
];

const LANG_LABELS = {
  en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', kn: 'Kannada',
  bn: 'Bengali', mr: 'Marathi', ur: 'Urdu', pa: 'Punjabi', zh: 'Chinese', ja: 'Japanese',
  ko: 'Korean', fr: 'French', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese',
  ru: 'Russian', ar: 'Arabic', tr: 'Turkish', id: 'Indonesian', ms: 'Malay', th: 'Thai',
  vi: 'Vietnamese', tl: 'Tagalog', mx: 'Mexican', sw: 'Swahili', nl: 'Dutch', pl: 'Polish',
  sv: 'Swedish', no: 'Norwegian', da: 'Danish', fi: 'Finnish', el: 'Greek', he: 'Hebrew',
  fa: 'Persian', hu: 'Hungarian', cs: 'Czech', ro: 'Romanian', uk: 'Ukrainian',
};

const TYPE_LABELS = {
  movie: 'Movie', tvseries: 'TV Series', anime: 'Anime', animemovie: 'Anime Movie',
  cartoon: 'Cartoon', asiadrama: 'Asian Drama', ova: 'OVA', live: 'Live', others: 'Other',
  torrent: 'Torrent', all: 'All types', music: 'Music', documentary: 'Documentary',
};

const STATUS_LABELS = { 0: 'Unknown', 1: 'Online', 2: 'Update available', 3: 'Broken' };

function httpUrl(value) {
  const s = String(value || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function langLabel(code) {
  const key = String(code || '').toLowerCase();
  return LANG_LABELS[key] || (key ? key.toUpperCase() : 'Any');
}

function typeLabel(type) {
  const key = String(type || '').toLowerCase();
  return TYPE_LABELS[key] || String(type || 'Other');
}

function statusLabel(code) {
  return STATUS_LABELS[Number(code)] || 'Unknown';
}

function normalizeTvTypes(raw) {
  const out = [];
  const push = (value) => {
    const s = String(value || '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  if (Array.isArray(raw)) raw.forEach(push);
  else if (typeof raw === 'string') raw.split(',').forEach(push);
  return out;
}

function normalizeAuthors(raw) {
  const out = [];
  const push = (value) => {
    const s = String(value || '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  if (Array.isArray(raw)) raw.forEach(push);
  else if (typeof raw === 'string') raw.split(',').forEach(push);
  return out;
}

function normalizeProvider(repoKey, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const internalName = String(raw.internalName || raw.name || '').trim();
  if (!internalName) return null;
  const language = String(raw.language || 'en').trim().toLowerCase() || 'en';
  const tvTypes = normalizeTvTypes(raw.tvTypes);
  const status = Number.isFinite(Number(raw.status)) ? Number(raw.status) : 0;
  return {
    id: `${repoKey}:${internalName}`,
    repo: repoKey,
    internalName,
    name: String(raw.name || internalName).trim(),
    description: String(raw.description || '').trim(),
    language,
    languageLabel: langLabel(language),
    tvTypes,
    typeLabels: tvTypes.map(typeLabel),
    status,
    statusLabel: statusLabel(status),
    version: Number(raw.version) || 0,
    apiVersion: Number(raw.apiVersion) || 1,
    authors: normalizeAuthors(raw.authors),
    iconUrl: httpUrl(raw.iconUrl),
    repositoryUrl: httpUrl(raw.repositoryUrl),
    url: httpUrl(raw.url),
    fileSize: Number(raw.fileSize) || 0,
  };
}

function iconSvg(provider) {
  const seed = [...String(provider.id)].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261);
  const hue = Math.abs(seed) % 360;
  const initials = String(provider.name || provider.internalName || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 192 192">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue} 55% 30%)"/>
      <stop offset="1" stop-color="hsl(${(hue + 40) % 360} 60% 14%)"/>
    </linearGradient>
  </defs>
  <rect width="192" height="192" rx="42" fill="url(#g)"/>
  <text x="96" y="122" text-anchor="middle" font-family="Arial, sans-serif" font-size="72" font-weight="800" fill="#ffffff">${esc(initials || '?')}</text>
</svg>`;
}

export function createRepos(options = {}) {
  const {
    fetchImpl = fetch,
    now = () => Date.now(),
    ttlMs = REPO_TTL_MS,
    timeoutMs = REPO_TIMEOUT_MS,
  } = options;

  let current = { repos: [], providers: new Map(), fetchedAt: 0, error: null };
  let loading = null;

  async function fetchJson(url) {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/json, text/plain;q=0.9',
        'User-Agent': 'XstreamOne/1.0 (+source repository integration)',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'no response'} for ${url}`);
    const text = await res.text();
    if (text.length > REPO_MAX_BYTES) throw new Error(`Repository feed too large: ${url}`);
    return JSON.parse(text);
  }

  async function loadRepo(def) {
    const manifest = await fetchJson(def.repoUrl);
    if (!manifest || typeof manifest !== 'object') throw new Error(`Invalid repository manifest: ${def.repoUrl}`);
    const lists = (Array.isArray(manifest.pluginLists) ? manifest.pluginLists : []).map(httpUrl).filter(Boolean);
    const seen = new Set();
    const providers = [];
    for (const listUrl of lists) {
      const items = await fetchJson(listUrl);
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const provider = normalizeProvider(def.key, item);
        if (!provider || seen.has(provider.id)) continue;
        seen.add(provider.id);
        providers.push(provider);
      }
    }
    providers.sort((a, b) => a.name.localeCompare(b.name));
    return {
      key: def.key,
      name: String(manifest.name || def.name).trim() || def.name,
      description: String(manifest.description || def.description).trim() || def.description,
      accent: def.accent,
      siteUrl: def.siteUrl,
      repoUrl: def.repoUrl,
      pluginLists: lists,
      manifestVersion: Number(manifest.manifestVersion) || 1,
      providers,
      providerCount: providers.length,
      languages: [...new Set(providers.map((p) => p.language))].sort(),
      types: [...new Set(providers.flatMap((p) => p.tvTypes))].sort(),
      fetchedAt: now(),
      stale: false,
      error: null,
    };
  }

  function emptyRepo(def) {
    return {
      key: def.key,
      name: def.name,
      description: def.description,
      accent: def.accent,
      siteUrl: def.siteUrl,
      repoUrl: def.repoUrl,
      pluginLists: [],
      manifestVersion: 1,
      providers: [],
      providerCount: 0,
      languages: [],
      types: [],
      fetchedAt: 0,
      stale: true,
      error: 'Repository feed has not loaded yet',
    };
  }

  async function refresh({ force = false } = {}) {
    const fresh = current.fetchedAt > 0 && now() - current.fetchedAt < ttlMs;
    if (!force && fresh && current.repos.length) return current;
    if (loading) return loading;
    loading = (async () => {
      try {
        const repos = await Promise.all(
          REPO_DEFS.map(async (def) => {
            try {
              return await loadRepo(def);
            } catch (err) {
              const previous = current.repos.find((r) => r.key === def.key);
              if (previous) return { ...previous, stale: true, error: String(err && err.message) || String(err) };
              return { ...emptyRepo(def), error: String(err && err.message) || String(err) };
            }
          }),
        );
        const providers = new Map();
        for (const repo of repos) for (const p of repo.providers) providers.set(p.id, p);
        current = {
          repos,
          providers,
          fetchedAt: now(),
          error: repos.every((r) => r.error) ? repos[0].error : null,
        };
        return current;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  function ensure() {
    const fresh = current.fetchedAt > 0 && now() - current.fetchedAt < ttlMs;
    if (fresh && current.repos.length) return Promise.resolve(current);
    return refresh().catch(() => current);
  }

  function warm() {
    ensure().catch(() => {});
  }

  function summary() {
    return {
      repos: current.repos.map((r) => ({
        key: r.key,
        name: r.name,
        description: r.description,
        accent: r.accent,
        siteUrl: r.siteUrl,
        repoUrl: r.repoUrl,
        providerCount: r.providerCount,
        languages: r.languages.map((code) => ({ code, label: langLabel(code) })),
        types: r.types,
        stale: Boolean(r.stale),
        error: r.error || null,
        fetchedAt: r.fetchedAt || null,
      })),
      providers: current.providers.size,
      fetchedAt: current.fetchedAt || null,
      error: current.error,
    };
  }

  async function list(query = {}) {
    await ensure();
    const q = String(query.q || query.search || '').trim().toLowerCase();
    const repoKey = String(query.repo || '').trim().toLowerCase();
    const lang = String(query.lang || query.language || '').trim().toLowerCase();
    const type = String(query.type || '').trim().toLowerCase();
    const statusRaw = String(query.status || '').trim();
    const status = statusRaw === '' ? null : Number(statusRaw);

    let items = [...current.providers.values()];
    if (repoKey) items = items.filter((p) => p.repo === repoKey);
    if (lang) items = items.filter((p) => p.language === lang);
    if (type) items = items.filter((p) => p.tvTypes.some((t) => t.toLowerCase() === type));
    if (status != null && Number.isFinite(status)) items = items.filter((p) => p.status === status);
    if (q) {
      items = items.filter((p) =>
        [p.name, p.internalName, p.description, p.languageLabel].join(' ').toLowerCase().includes(q),
      );
    }
    items.sort((a, b) => a.name.localeCompare(b.name));

    const limitRaw = Number.parseInt(query.limit, 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 60;
    const pageRaw = Number.parseInt(query.page, 10);
    const page = Number.isFinite(pageRaw) ? Math.max(1, pageRaw) : 1;
    const total = items.length;
    const slice = items.slice((page - 1) * limit, page * limit);
    return {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasMore: page * limit < total,
      applied: { q: q || null, repo: repoKey || null, lang: lang || null, type: type || null, status: Number.isFinite(status) ? status : null },
      items: slice,
    };
  }

  async function get(key) {
    await ensure();
    const k = String(key || '').trim().toLowerCase();
    const repo = current.repos.find((r) => r.key === k);
    if (!repo) return null;
    return { ...summary().repos.find((r) => r.key === k), providers: repo.providers };
  }

  async function provider(id) {
    await ensure();
    return current.providers.get(String(id || '')) || null;
  }

  return {
    ensure,
    warm,
    summary,
    list,
    get,
    provider,
    iconSvg,
    defs: REPO_DEFS,
  };
}