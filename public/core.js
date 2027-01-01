// Shared helpers for the XstreamOne front-end (no dependencies).

export const API = '/api/v1';

export const K = {
  watchlist: 'xstreamone:watchlist:v1',
  progress: 'xstreamone:progress:v1',
  prefs: 'xstreamone:prefs:v1',
};

// Keys used before this rebrand. Data from every earlier brand is migrated
// transparently so existing watchlists, progress and preferences survive.
const LEGACY_KEYS = {
  [K.watchlist]: ['orvessa:watchlist:v1', 'kuvio:watchlist:v1', 'reelhaven:watchlist:v1', 'bestone:watchlist:v1'],
  [K.progress]: ['orvessa:progress:v1', 'kuvio:progress:v1', 'reelhaven:progress:v1', 'bestone:progress:v1'],
  [K.prefs]: ['orvessa:prefs:v1', 'kuvio:prefs:v1', 'reelhaven:prefs:v1', 'bestone:prefs:v1'],
};

/* ---------- text & formatting ---------- */

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

export function icon(name, cls = '') {
  return `<svg class="icon${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
}

export function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function fmtClock(seconds) {
  let sec = Math.floor(Number(seconds) || 0);
  if (sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtRuntime(seconds) {
  const total = Math.round((Number(seconds) || 0) / 60);
  if (total < 1) return '<1m';
  if (total < 60) return `${total}m`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

export function fmtCount(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
  return v.toLocaleString('en-US');
}

export function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/* ---------- localStorage (all best-effort) ---------- */

// Move any data stored under pre-rebrand keys to the XstreamOne keys, preferring
// the most recent previous brand. Called once at boot; safe to call repeatedly.
export function migrateLegacyStorage() {
  for (const [key, legacyKeys] of Object.entries(LEGACY_KEYS)) {
    try {
      if (localStorage.getItem(key) == null) {
        for (const legacyKey of legacyKeys) {
          const legacy = localStorage.getItem(legacyKey);
          if (legacy != null) {
            localStorage.setItem(key, legacy);
            break;
          }
        }
      }
      for (const legacyKey of legacyKeys) localStorage.removeItem(legacyKey);
    } catch {
      // Storage may be unavailable; nothing to migrate.
    }
  }
}

export function readJSON(key, fallback) {
  try {
    let raw = localStorage.getItem(key);
    const legacyKeys = LEGACY_KEYS[key] || [];
    if (raw == null) {
      for (const legacyKey of legacyKeys) {
        const legacy = localStorage.getItem(legacyKey);
        if (legacy != null) {
          localStorage.setItem(key, legacy);
          localStorage.removeItem(legacyKey);
          raw = legacy;
          break;
        }
      }
    }
    if (!raw) return fallback;
    const value = JSON.parse(raw);
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be full or disabled — the app still works without persistence.
  }
}

export function getWatchlist() {
  const list = readJSON(K.watchlist, []);
  return Array.isArray(list) ? list.filter((m) => m && typeof m.id === 'string') : [];
}

export function setWatchlist(list) {
  writeJSON(K.watchlist, list);
}

export function isSavedId(id) {
  return getWatchlist().some((m) => m.id === id);
}

export function getProgressMap() {
  const map = readJSON(K.progress, {});
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
}

export function getProgress(id) {
  return getProgressMap()[id] || null;
}

export function saveProgressEntry(movie, currentTime, duration) {
  const map = getProgressMap();
  map[movie.id] = {
    summary: pickSummary(movie),
    currentTime,
    duration,
    updatedAt: Date.now(),
  };
  const pruned = Object.entries(map)
    .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
    .slice(0, 40);
  writeJSON(K.progress, Object.fromEntries(pruned));
}

export function clearProgressEntry(id) {
  const map = getProgressMap();
  if (map[id]) {
    delete map[id];
    writeJSON(K.progress, map);
  }
}

export function progressPct(id) {
  const p = getProgress(id);
  if (!p || !p.duration) return 0;
  return Math.min(100, Math.max(0, Math.round((p.currentTime / p.duration) * 100)));
}

export function loadPrefs() {
  const raw = readJSON(K.prefs, {}) || {};
  const volume = Number(raw.volume);
  const rate = Number(raw.rate);
  return {
    volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1,
    muted: Boolean(raw.muted),
    rate: [0.5, 0.75, 1, 1.25, 1.5, 2].includes(rate) ? rate : 1,
  };
}

export function savePrefs(patch) {
  writeJSON(K.prefs, { ...loadPrefs(), ...patch });
}

/* ---------- catalogue helpers & page token ---------- */

let apiToken = readMetaToken();

function readMetaToken() {
  try {
    return document.querySelector('meta[name="xso-token"]')?.content || '';
  } catch {
    return '';
  }
}

function storePageToken(html) {
  const match = /<meta name="xso-token" content="([^"]+)"/.exec(html || '');
  if (!match) return '';
  apiToken = match[1];
  try {
    let el = document.querySelector('meta[name="xso-token"]');
    if (!el) {
      el = document.createElement('meta');
      el.name = 'xso-token';
      document.head.appendChild(el);
    }
    el.content = apiToken;
  } catch {
    // Keep the in-memory token even if the meta tag cannot be updated.
  }
  return apiToken;
}

// Append the signed page token to a same-origin API/media URL. Media tags
// (<img>, <video>, <track>) cannot send custom headers, so they use the query
// parameter; JSON fetches send X-Xso-Token instead.
export function withToken(url) {
  if (!url) return url;
  try {
    const u = new URL(url, location.href);
    if (u.origin !== location.origin || !apiToken) return url;
    u.searchParams.set('xso_token', apiToken);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return url;
  }
}

export function posterUrl(id) {
  return withToken(`/api/v1/movies/${encodeURIComponent(id)}/poster`);
}

export function pickSummary(movie) {
  if (!movie || !movie.id) return null;
  const license = typeof movie.license === 'string' ? movie.license : movie.license?.name || 'Streaming source';
  return {
    id: String(movie.id),
    title: movie.title || 'Untitled',
    year: movie.year ?? null,
    genres: Array.isArray(movie.genres) ? movie.genres.filter(Boolean) : [],
    runtime: Number(movie.runtime) || 0,
    rating: movie.rating != null && Number.isFinite(Number(movie.rating)) ? Number(movie.rating) : null,
    downloads: Number(movie.downloads) || 0,
    poster: posterUrl(movie.id),
    sourceCount: Number(movie.sourceCount ?? movie.sources?.length) || 0,
    hasSubtitles: Boolean(movie.hasSubtitles ?? (movie.subtitles?.length > 0)),
    license,
    ...(movie.source ? { source: String(movie.source) } : {}),
    ...(movie.sourceLabel ? { sourceLabel: String(movie.sourceLabel) } : {}),
    ...(movie.kind ? { kind: String(movie.kind) } : {}),
    ...(movie.synopsis ? { synopsis: String(movie.synopsis).slice(0, 400) } : {}),
  };
}

let sessionRefresh = null;

// Re-open the site shell to get a fresh page token (and cookie). Used when the
// server restarted, the token expired, or the page came from a cached shell.
function refreshSiteSession() {
  if (!sessionRefresh) {
    sessionRefresh = fetch('/', { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'text/html' } })
      .then((res) => (res.ok ? res.text() : ''))
      .then((html) => storePageToken(html))
      .catch(() => '')
      .finally(() => {
        sessionRefresh = null;
      });
  }
  return sessionRefresh;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Poster/key-art images are plain <img> requests, so a stale token would leave
// broken thumbnails. Refresh the token once and reload the failed image.
if (typeof document !== 'undefined') {
  document.addEventListener('error', (event) => {
    const el = event.target;
    if (!(el instanceof HTMLImageElement)) return;
    const src = el.currentSrc || el.getAttribute('src') || '';
    if (!src.includes('/api/v1/') || el.dataset.sessionRetry === '1') return;
    el.dataset.sessionRetry = '1';
    refreshSiteSession().then(() => {
      const next = withToken(src);
      if (next && next !== el.src) el.src = next;
    });
  }, true);
}

export async function apiGet(path, options = {}) {
  const url = path.startsWith('http') ? path : `${API}${path}`;
  let res;
  let networkRetried = false;
  let authRetried = false;
  if (!apiToken) await refreshSiteSession();
  for (;;) {
    try {
      const headers = { Accept: 'application/json' };
      if (apiToken) headers['X-Xso-Token'] = apiToken;
      // The token is sent both as a header and a query parameter so the call
      // survives proxies that strip custom headers or cookies.
      res = await fetch(withToken(url), {
        headers,
        credentials: 'same-origin',
        signal: options.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || networkRetried) throw err;
      // One quick retry covers a server that is restarting or waking up.
      networkRetried = true;
      await delay(350);
      continue;
    }
    if (!authRetried && (res.status === 401 || res.status === 403)) {
      let code = '';
      try {
        code = (await res.clone().json())?.code || '';
      } catch {
        // Non-JSON body; fall through and report the HTTP error.
      }
      if (code === 'SESSION_REQUIRED' || code === 'CROSS_ORIGIN_BLOCKED') {
        authRetried = true;
        await refreshSiteSession();
        continue;
      }
    }
    break;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON response (proxy error page, etc.)
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed with HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

/* ---------- tiny UI helpers ---------- */

export function toast(message, type = '', iconName = '') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast${type ? ` ${type}` : ''}`;
  el.innerHTML = `${iconName ? icon(iconName) : ''}<span>${esc(message)}</span>`;
  root.appendChild(el);
  while (root.children.length > 3) root.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

export async function copyText(text, okMessage = 'Copied to clipboard') {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
  }
  if (ok) toast(okMessage, 'gold', 'check');
  else toast('Copy failed — select and copy manually', 'error', 'info');
}
