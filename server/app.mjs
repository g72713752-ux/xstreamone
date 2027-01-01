import { createServer as createHttpServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { loadCatalogFile, createCatalog, srtToVtt } from './catalog.mjs';
import { createRepos } from './repos.mjs';
import { createSources } from './sources.mjs';
import { createPhisherSources, createMegaSources } from './sources-phisher.mjs';
import { createYoMoviesSources } from './sources-yomovies.mjs';
import { createUnifiedCatalog } from './unified.mjs';

const VERSION = '1.0.0';
const UA = 'XstreamOne/1.0 (+public-domain catalogue demo)';
const SESSION_COOKIE = 'xso_session';
// Signed, page-scoped token embedded in the HTML shell. It lets the site's own
// JavaScript and media tags authenticate even when cookies or fetch-metadata
// headers are unavailable (third-party iframes, cookie-blocking previews, or
// reverse proxies that strip Sec-Fetch-* / rewrite Host).
const API_TOKEN_HEADER = 'x-xso-token';
const API_TOKEN_PARAM = 'xso_token';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const YOMOVIES_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CSP =
  "default-src 'self'; img-src 'self' data: blob:; " +
  "media-src 'self' blob: https://archive.org https://*.archive.org https://*.moviesdl.site; " +
  "style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:; " +
  "font-src 'self'; connect-src 'self' blob: https://tv.imgcdn.kim; frame-src 'self' https://vidsrc.si; frame-ancestors 'none'; base-uri 'self'; " +
  "form-action 'self'; object-src 'none'";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
// The HTML shell and baked catalogue live under server/data so they ship with
// the Vercel Function bundle (see vercel.json: includeFiles "server/data/**")
// and are never served directly by the CDN without token injection.
const DEFAULT_CATALOG_PATH = join(SERVER_DIR, 'data', 'catalog.json');
const DEFAULT_TEMPLATE_PATH = join(SERVER_DIR, 'data', 'index.html');
const DEFAULT_PUBLIC_DIR = join(SERVER_DIR, '..', 'public');

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function createApp(options = {}) {
  const {
    catalogPath = DEFAULT_CATALOG_PATH,
    publicDir = DEFAULT_PUBLIC_DIR,
    templatePath = DEFAULT_TEMPLATE_PATH,
    fetchImpl = fetch,
    now = () => Date.now(),
    rateLimits = {},
    securityHeaders = true,
    // On Vercel the Function cannot proxy a whole film for 90+ minutes, so
    // stream routes answer with a 302 to the archive.org CDN instead; locally
    // (and on any long-running Node host) streams are proxied same-origin.
    streamMode = process.env.XSTREAMONE_STREAM_MODE || (process.env.VERCEL ? 'redirect' : 'proxy'),
    sessionSecret: configuredSecret,
    // Source-repository integration (NetMirror, Phisher Repo, Mega Repository).
    // Upstream feeds are fetched server-side and cached in memory; the browser
    // only ever talks to this origin.
    reposFetchImpl = fetchImpl,
    reposTtlMs,
    // NetMirror content adapter: fetches real movies/shows server-side.
    sourcesFetchImpl = fetchImpl,
    // Phisher Repo content adapters (AniPm, YTS): fetched server-side.
    phisherFetchImpl = fetchImpl,
    // YoMovies content adapter (yomovies2.lat + ymdl.store): fetched server-side.
    yomoviesFetchImpl = fetchImpl,
  } = options;
  if (!catalogPath) throw new Error('createApp requires catalogPath');
  if (!publicDir) throw new Error('createApp requires publicDir');

  const catalog = createCatalog(loadCatalogFile(catalogPath));
  const repos = createRepos({
    fetchImpl: reposFetchImpl,
    now,
    ttlMs: Number.isFinite(reposTtlMs) ? reposTtlMs : undefined,
  });
  repos.warm();
  const sources = createSources({ fetchImpl: sourcesFetchImpl, now });
  const phisher = createPhisherSources({ fetchImpl: phisherFetchImpl, now });
  const yomovies = createYoMoviesSources({ fetchImpl: yomoviesFetchImpl, now });
  const mega = createMegaSources({ netmirror: sources, phisher, yomovies, now });
  const unified = createUnifiedCatalog({ catalog, sources, phisher, yomovies, now });
  const publicRoot = resolve(publicDir);
  const shellPath = resolve(templatePath);
  const redirectStreams = streamMode === 'redirect';
  const posterCache = new Map();
  const vttCache = new Map();
  const iconCache = new Map();
  const sourceImageCache = new Map();
  const startedAt = now();
  // Every serverless instance must validate the same page tokens and cookies,
  // so on Vercel (or wherever SESSION_SECRET is set) the signing key is stable
  // for the deployment instead of random per process. The token is handed to
  // any visitor in the HTML shell, so it is a same-origin gate rather than a
  // secret; cross-site metadata checks and rate limits remain the real walls.
  const vercelKey = process.env.VERCEL
    ? `xstreamone-vercel:${process.env.VERCEL_URL || ''}|${process.env.VERCEL_GIT_COMMIT_SHA || ''}|${process.env.VERCEL_ENV || ''}`
    : '';
  const sessionSecret = configuredSecret || process.env.SESSION_SECRET || vercelKey || randomBytes(32);
  const apiRateLimit = Number.isFinite(rateLimits.api) ? rateLimits.api : 900;
  const mediaRateLimit = Number.isFinite(rateLimits.media) ? rateLimits.media : 2400;
  const rateBuckets = new Map();

  /* ---------- same-origin session & request checks ---------- */

  function isSecureRequest(req) {
    if (req.socket && req.socket.encrypted) return true;
    return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  }

  function signValue(kind, issuedAt) {
    return createHmac('sha256', sessionSecret).update(`xso-${kind}:${issuedAt}`).digest('base64url');
  }

  function signSession(issuedAt) {
    return signValue('session', issuedAt);
  }

  function signApiToken(issuedAt) {
    return signValue('api', issuedAt);
  }

  function mintToken(sign) {
    const issuedAt = now();
    return `${issuedAt}.${sign(issuedAt)}`;
  }

  function isValidSignedToken(value, sign) {
    if (!value) return false;
    const dot = value.indexOf('.');
    if (dot <= 0) return false;
    const issuedAt = Number(value.slice(0, dot));
    const signature = value.slice(dot + 1);
    if (!Number.isFinite(issuedAt) || issuedAt > now() + 60_000 || now() - issuedAt > SESSION_TTL_MS) return false;
    const expected = Buffer.from(sign(issuedAt));
    const actual = Buffer.from(signature);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  function isEmbeddedDocumentRequest(req) {
    const dest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    return ['iframe', 'frame', 'embed', 'object'].includes(dest) && (site === 'cross-site' || site === 'same-site');
  }

  function sessionCookie(req) {
    const token = mintToken(signSession);
    // A page embedded in a cross-site iframe (for example a cloud IDE preview)
    // is a third-party context where SameSite=Strict cookies are never sent.
    // Use SameSite=None + Secure there (the page token also covers this case).
    const embedded = isEmbeddedDocumentRequest(req);
    const sameSite = embedded ? 'None' : 'Strict';
    const secure = embedded || isSecureRequest(req) ? '; Secure' : '';
    const maxAge = Math.floor(SESSION_TTL_MS / 1000);
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure}`;
  }

  function readCookie(req, name) {
    const raw = req.headers.cookie;
    if (!raw) return null;
    for (const part of String(raw).split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
    }
    return null;
  }

  function hasValidSession(req) {
    return isValidSignedToken(readCookie(req, SESSION_COOKIE), signSession);
  }

  function readApiToken(req, url) {
    const header = req.headers[API_TOKEN_HEADER];
    if (header) return String(Array.isArray(header) ? header[0] : header).trim();
    return url.searchParams.get(API_TOKEN_PARAM) || '';
  }

  function hasValidApiToken(req, url) {
    return isValidSignedToken(readApiToken(req, url), signApiToken);
  }

  // The API exists only for this website's own pages. Reject anything a browser
  // marks as cross-site / same-site (another origin or subdomain). When the
  // browser supplies Sec-Fetch-Site it is authoritative and unlike Host/Referer
  // is never rewritten by reverse proxies. For non-browser clients (no
  // Sec-Fetch-Site) fall back to matching Origin/Referer against the host,
  // X-Forwarded-Host or PUBLIC_ORIGIN.
  function isSameOriginRequest(req) {
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site) return site === 'same-origin' || site === 'none';

    const allowedHosts = new Set();
    if (req.headers.host) allowedHosts.add(String(req.headers.host).toLowerCase());
    for (const h of String(req.headers['x-forwarded-host'] || '').split(',')) {
      const value = h.trim().toLowerCase();
      if (value) allowedHosts.add(value);
    }
    if (process.env.PUBLIC_ORIGIN) {
      try {
        allowedHosts.add(new URL(process.env.PUBLIC_ORIGIN).host.toLowerCase());
      } catch {
        // Ignore malformed configuration and keep the request-derived hosts.
      }
    }

    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (origin === 'null') return false;
      try {
        if (!allowedHosts.has(new URL(String(origin)).host.toLowerCase())) return false;
      } catch {
        return false;
      }
    }
    const referer = req.headers.referer;
    if (referer !== undefined) {
      try {
        if (!allowedHosts.has(new URL(String(referer)).host.toLowerCase())) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function takeRateLimit(req, kind, limit) {
    if (!limit || limit <= 0) return { ok: true };
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
    const key = `${kind}:${ip}`;
    const t = now();
    let bucket = rateBuckets.get(key);
    if (!bucket || t - bucket.start >= RATE_WINDOW_MS) {
      bucket = { start: t, count: 0 };
      rateBuckets.set(key, bucket);
      if (rateBuckets.size > 5000) rateBuckets.delete(rateBuckets.keys().next().value);
    }
    bucket.count += 1;
    if (bucket.count > limit) {
      const retryAfter = Math.max(1, Math.ceil((bucket.start + RATE_WINDOW_MS - t) / 1000));
      return { ok: false, retryAfter };
    }
    return { ok: true };
  }

  function baseHeaders(res, req) {
    if (!securityHeaders) return;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-XSS-Protection', '0');
    if (req && isSecureRequest(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  }

  function sendJson(req, res, status, data, extra = {}, cache = 'private, max-age=30') {
    let body = Buffer.from(JSON.stringify(data));
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cache,
      ...extra,
    };
    if (req.method !== 'HEAD' && body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      body = gzipSync(body);
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(status, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function sendError(req, res, status, message, code, extraHeaders = {}) {
    sendJson(req, res, status, { error: message, code }, extraHeaders, 'no-store');
  }

  // Upstream failures carry a short reason in the JSON so a deployment can be
  // diagnosed from the response itself (Vercel logs are not always at hand).
  function upstreamError(req, res, message, err) {
    const detail = String((err && err.message) || err || '').slice(0, 300);
    if (detail) console.warn(`[xstreamone] ${message}: ${detail}`);
    return sendJson(req, res, 502, { error: message, code: 'SOURCE_UNAVAILABLE', detail }, {}, 'no-store');
  }

  function sendBuffer(req, res, status, buf, type, cache) {
    res.writeHead(status, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': cache,
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }

  async function handlePoster(req, res, id) {
    let movie = catalog.rawMovie(id);
    let posterUrl = movie ? String(movie.poster || '') : '';
    let posterReferer = '';
    let posterTitle = '';
    if (!movie && id.startsWith('netmirror:')) {
      const parts = id.split(':');
      const ott = ['nf', 'pv', 'hs'].includes(parts[1]) ? parts[1] : 'nf';
      const rawId = parts.slice(2).join(':');
      const remembered = sources.posterFor(rawId, ott);
      if (remembered) {
        posterUrl = String(remembered.poster || '');
        posterReferer = String(remembered.referer || '');
        posterTitle = String(remembered.title || '');
      } else {
        try {
          const item = await sources.detail(rawId, ott);
          posterUrl = String(item.poster || '');
          posterReferer = String(item.posterReferer || '');
          posterTitle = String(item.title || '');
        } catch {
          // Serve the generated placeholder poster below.
        }
      }
    }
    if (!movie && id.startsWith('phisher:')) {
      try {
        const item = await phisher.movieById(id);
        posterUrl = String(item.poster || '');
        posterReferer = String(item.posterReferer || '');
        posterTitle = String(item.title || '');
      } catch {
        // Serve the generated placeholder poster below.
      }
    }
    if (!movie && id.startsWith('yomovies:')) {
      try {
        const item = await yomovies.movieById(id);
        posterUrl = String(item.poster || '');
        posterTitle = String(item.title || '');
      } catch {
        // Serve the generated placeholder poster below.
      }
    }
    if (!movie && !posterUrl) return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');

    let cached = posterCache.get(id);
    // A placeholder generated before the upstream poster was known is retried
    // after a short pause instead of sticking for the life of the process.
    if (cached && cached.fallback && now() - cached.at > 60_000) cached = null;
    if (!cached) {
      if (posterUrl && /^https?:\/\//i.test(posterUrl)) {
        try {
          const headers = { 'User-Agent': UA, Accept: 'image/*' };
          if (posterReferer) headers.Referer = posterReferer;
          const upstream = await fetchImpl(posterUrl, {
            headers,
            redirect: 'follow',
            signal: AbortSignal.timeout(12000),
          });
          const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (upstream.ok && type.startsWith('image/') && buf.length > 100 && buf.length < 5_000_000) {
            cached = { buf, type, fallback: false };
          }
        } catch {
          // Fall through to generated poster art.
        }
      }
      if (!cached) {
        const svgSource = movie || {
          id,
          title: posterTitle || String(id).split(':').filter(Boolean).pop() || 'NetMirror',
          year: null,
          genres: [],
        };
        cached = {
          buf: Buffer.from(catalog.posterSvg(svgSource)),
          type: 'image/svg+xml; charset=utf-8',
          fallback: true,
        };
      }
      cached.at = now();
      posterCache.set(id, cached);
      if (posterCache.size > 500) posterCache.delete(posterCache.keys().next().value);
    }
    const cache = cached.fallback ? 'private, max-age=300' : 'private, max-age=86400';
    sendBuffer(req, res, 200, cached.buf, cached.type, cache);
  }

  async function handleStream(req, res, id, searchParams) {
    const movie = catalog.rawMovie(id);
    if (!movie) return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');
    const sourceRaw = searchParams.get('source');
    const sourceIndex = sourceRaw == null || sourceRaw === '' ? 0 : Number(sourceRaw);
    if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= movie.sources.length) {
      return sendError(req, res, 404, 'Stream source not found', 'SOURCE_NOT_FOUND');
    }
    const source = movie.sources[sourceIndex];
    if (!source || !/^https?:\/\//i.test(source.url)) {
      return sendError(req, res, 404, 'Stream source not found', 'SOURCE_NOT_FOUND');
    }

    if (redirectStreams) {
      // Vercel/short-lived functions: let the browser stream from the archive
      // CDN directly (Range requests, seeking and long playback keep working).
      res.writeHead(302, {
        Location: source.url,
        'Cache-Control': 'no-store',
        'Content-Length': '0',
      });
      return res.end();
    }

    const controller = new AbortController();
    const headers = { 'User-Agent': UA, Accept: '*/*' };
    if (req.headers.range) headers.Range = req.headers.range;

    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    let upstream;
    try {
      upstream = await fetchImpl(source.url, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });
    } catch (err) {
      if (res.headersSent) return res.destroy();
      return sendError(req, res, 502, 'Upstream stream unavailable', 'UPSTREAM_UNAVAILABLE');
    }

    if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
      return sendError(req, res, 502, `Upstream stream returned HTTP ${upstream.status}`, 'UPSTREAM_UNAVAILABLE');
    }

    const out = {
      'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
    };
    for (const name of ['content-length', 'content-range', 'last-modified', 'etag']) {
      const value = upstream.headers.get(name);
      if (value) out[name.replace(/(^|-)([a-z])/g, (_, p, c) => p + c.toUpperCase())] = value;
    }
    res.writeHead(upstream.status === 206 ? 206 : upstream.status === 416 ? 416 : 200, out);
    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }
    try {
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch {
      if (!res.destroyed) res.destroy();
    }
  }

  async function handleSubtitles(req, res, id, indexRaw) {
    const movie = catalog.rawMovie(id);
    if (!movie) return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');
    const index = Number.parseInt(indexRaw, 10);
    const sub = movie.subtitles[index];
    if (!sub) return sendError(req, res, 404, 'Subtitle not found', 'SUBTITLE_NOT_FOUND');
    const key = `${id}:${index}`;
    let text = vttCache.get(key);
    if (text == null) {
      try {
        const upstream = await fetchImpl(sub.url, {
          headers: { 'User-Agent': UA, Accept: '*/*' },
          redirect: 'follow',
          signal: AbortSignal.timeout(20000),
        });
        if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
        const raw = await upstream.text();
        text = /\.vtt$/i.test(sub.url) || sub.format === 'vtt' ? raw : srtToVtt(raw);
        vttCache.set(key, text);
        if (vttCache.size > 300) vttCache.delete(vttCache.keys().next().value);
      } catch {
        return sendError(req, res, 502, 'Subtitle source unavailable', 'UPSTREAM_UNAVAILABLE');
      }
    }
    const buf = Buffer.from(text, 'utf8');
    sendBuffer(req, res, 200, buf, 'text/vtt; charset=utf-8', 'private, max-age=86400');
  }

  async function handleRepoIcon(req, res, id) {
    const provider = await repos.provider(id);
    if (!provider) return sendError(req, res, 404, 'Provider not found', 'PROVIDER_NOT_FOUND');

    let cached = iconCache.get(provider.id);
    if (!cached) {
      if (provider.iconUrl) {
        try {
          const upstream = await fetchImpl(provider.iconUrl, {
            headers: { 'User-Agent': UA, Accept: 'image/*' },
            redirect: 'follow',
            signal: AbortSignal.timeout(12000),
          });
          const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (upstream.ok && type.startsWith('image/') && buf.length > 64 && buf.length < 3_000_000) {
            cached = { buf, type, fallback: false };
          }
        } catch {
          // Fall through to the generated icon.
        }
      }
      if (!cached) {
        cached = {
          buf: Buffer.from(repos.iconSvg(provider)),
          type: 'image/svg+xml; charset=utf-8',
          fallback: true,
        };
      }
      iconCache.set(provider.id, cached);
      if (iconCache.size > 400) iconCache.delete(iconCache.keys().next().value);
    }
    const cache = cached.fallback ? 'private, max-age=300' : 'private, max-age=86400';
    sendBuffer(req, res, 200, cached.buf, cached.type, cache);
  }

  async function handleSourceImage(req, res, searchParams) {
    const target = String(searchParams.get('u') || '').trim();
    if (!/^https?:\/\//i.test(target)) {
      return sendError(req, res, 400, 'Invalid image URL', 'BAD_REQUEST');
    }
    let cached = sourceImageCache.get(target);
    if (!cached) {
      try {
        const upstream = await fetchImpl(target, {
          headers: { 'User-Agent': UA, Accept: 'image/*' },
          redirect: 'follow',
          signal: AbortSignal.timeout(12000),
        });
        const type = String(upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const buf = Buffer.from(await upstream.arrayBuffer());
        if (upstream.ok && type.startsWith('image/') && buf.length > 64 && buf.length < 3_000_000) {
          cached = { buf, type };
        }
      } catch {
        // Fall through to the placeholder.
      }
      if (!cached) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="338" viewBox="0 0 600 338"><rect width="600" height="338" fill="#16161d"/><circle cx="300" cy="150" r="46" fill="none" stroke="#ff453a" stroke-width="3" opacity="0.7"/><path d="M285 128 L325 150 L285 172 Z" fill="#ff453a" opacity="0.8"/><text x="300" y="250" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" font-weight="700" fill="#a8a8b4">Artwork unavailable</text></svg>`;
        cached = { buf: Buffer.from(svg), type: 'image/svg+xml; charset=utf-8' };
      }
      sourceImageCache.set(target, cached);
      if (sourceImageCache.size > 400) sourceImageCache.delete(sourceImageCache.keys().next().value);
    }
    sendBuffer(req, res, 200, cached.buf, cached.type, 'private, max-age=86400');
  }

  // Series expose one selectable source per episode; films expose their HLS
  // stream. Every stream URL lands on the same-origin playlist proxy.
  function shapeNetmirrorSources(item, ott) {
    const base = '/api/v1/sources/netmirror/stream/';
    const suffix = `?ott=${encodeURIComponent(ott)}`;
    if (item.kind === 'series' && Array.isArray(item.episodes) && item.episodes.length) {
      return item.episodes.map((ep) => {
        const season = ep.season || 1;
        const number = ep.episode || 1;
        return {
          label: `S${season} E${number} · ${ep.title || 'Episode'}`,
          height: 0,
          width: 0,
          size: 0,
          streamUrl: `${base}${encodeURIComponent(ep.id)}${suffix}`,
        };
      });
    }
    return [
      {
        label: 'HLS',
        height: 0,
        width: 0,
        size: 0,
        streamUrl: `${base}${encodeURIComponent(item.rawId)}${suffix}`,
      },
    ];
  }

  async function shapeNetmirrorMovie(id) {
    const parts = String(id).split(':');
    const ott = ['nf', 'pv', 'hs'].includes(parts[1]) ? parts[1] : 'nf';
    const rawId = parts.slice(2).join(':');
    const item = await sources.detail(rawId, ott);
    const posterSrc = item.poster ? `/api/v1/sources/image?u=${encodeURIComponent(item.poster)}` : '';
    const sourcesList = shapeNetmirrorSources(item, ott);
    return {
      id,
      title: item.title,
      year: item.year,
      genres: item.genres,
      runtime: item.runtime,
      rating: item.rating,
      downloads: 0,
      poster: posterSrc,
      backdrop: posterSrc,
      sourceCount: sourcesList.length,
      hasSubtitles: false,
      license: item.license,
      synopsis: item.synopsis,
      director: item.director,
      sourceUrl: item.sourceUrl,
      added: null,
      kind: item.kind,
      episodes: item.episodes,
      seasons: item.seasons,
      sources: sourcesList,
      subtitles: [],
      related: [],
    };
  }

  async function shapePhisherMovie(id) {
    const item = await phisher.movieById(id);
    const posterSrc = item.poster ? `/api/v1/sources/image?u=${encodeURIComponent(item.poster)}` : '';
    const backdropSrc = item.banner
      ? `/api/v1/sources/image?u=${encodeURIComponent(item.banner)}`
      : posterSrc;
    const list = phisher.sourcesFor(item);
    return {
      id,
      title: item.title,
      year: item.year,
      genres: item.genres || [],
      runtime: item.runtime,
      rating: item.rating,
      downloads: 0,
      poster: posterSrc,
      backdrop: backdropSrc,
      sourceCount: list.length,
      hasSubtitles: false,
      license: item.license,
      synopsis: item.synopsis,
      director: item.director,
      sourceUrl: item.sourceUrl,
      added: null,
      kind: item.kind,
      episodes: item.episodes || [],
      seasons: item.seasons || [],
      sources: list,
      subtitles: [],
      related: [],
      provider: item.provider,
      providerLabel: item.providerLabel,
      playMode: item.provider === 'anipm' ? 'embed' : 'external',
    };
  }

  // YoMovies rows resolve to direct MP4 files through ymdl.store/moviesdl.site,
  // so the sources have no playMode and the in-app <video> element plays them.
  async function shapeYomoviesMovie(id) {
    const item = await yomovies.movieById(id);
    const list = yomovies.sourcesFor(item);
    const fallback = await yomovies.fallbackSource(item).catch(() => null);
    if (fallback) list.push(fallback);
    const posterSrc = item.poster ? `/api/v1/sources/image?u=${encodeURIComponent(item.poster)}` : '';
    return {
      id,
      title: item.title,
      year: item.year,
      genres: item.genres || [],
      runtime: item.runtime,
      rating: item.rating,
      downloads: 0,
      poster: posterSrc,
      backdrop: posterSrc,
      sourceCount: list.length,
      hasSubtitles: false,
      license: item.license,
      synopsis: item.synopsis,
      director: item.director,
      sourceUrl: item.sourceUrl,
      added: null,
      kind: 'movie',
      episodes: [],
      seasons: [],
      sources: list,
      subtitles: [],
      related: [],
      provider: 'yomovies',
      providerLabel: 'YoMovies',
    };
  }

  // Proxies (local/long-running hosts) forward Range headers so seeking works;
  // on Vercel the function answers 302 to the freshly signed moviesdl CDN URL.
  async function handleYomoviesStream(req, res, slug, vRaw) {
    const variant = clampInt(vRaw, 0, 50, 0);
    let resolved;
    try {
      resolved = await yomovies.resolveStream(slug, variant);
    } catch (err) {
      return upstreamError(req, res, 'YoMovies stream unavailable', err);
    }
    if (redirectStreams) {
      res.writeHead(302, {
        Location: resolved.url,
        'Cache-Control': 'no-store',
        'Content-Length': '0',
      });
      return res.end();
    }

    const controller = new AbortController();
    const headers = { 'User-Agent': YOMOVIES_UA, Accept: '*/*', Referer: 'https://ymdl.store/' };
    if (req.headers.range) headers.Range = req.headers.range;
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    let upstream;
    try {
      upstream = await fetchImpl(resolved.url, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });
    } catch {
      if (res.headersSent) return res.destroy();
      return sendError(req, res, 502, 'Upstream stream unavailable', 'UPSTREAM_UNAVAILABLE');
    }
    if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
      return sendError(req, res, 502, `Upstream stream returned HTTP ${upstream.status}`, 'UPSTREAM_UNAVAILABLE');
    }
    const out = {
      'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
    };
    for (const name of ['content-length', 'content-range', 'last-modified', 'etag']) {
      const value = upstream.headers.get(name);
      if (value) out[name.replace(/(^|-)([a-z])/g, (_, p, c) => p + c.toUpperCase())] = value;
    }
    res.writeHead(upstream.status === 206 ? 206 : upstream.status === 416 ? 416 : 200, out);
    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }
    try {
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch {
      if (!res.destroyed) res.destroy();
    }
  }

  async function handleApi(req, res, url) {
    baseHeaders(res, req);
    const method = req.method || 'GET';
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const sp = url.searchParams;

    // The API is private to the website: it is not a public API service.
    // A request needs either the signed page token embedded in the HTML shell
    // (sent as X-Xso-Token or ?xso_token=, which works in iframes, cookie-less
    // previews and header-rewriting proxies) or the server-signed, HttpOnly,
    // SameSite=Strict session cookie from the same origin.
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (site && site !== 'same-origin' && site !== 'none') {
      console.warn('[xstreamone] blocked cross-site API request:', pathname, `(sec-fetch-site=${site})`);
      return sendError(req, res, 403, 'Cross-origin requests are not allowed', 'CROSS_ORIGIN_BLOCKED');
    }
    const pageTokenOk = hasValidApiToken(req, url);
    const cookieOk = hasValidSession(req);
    if (!pageTokenOk) {
      if (!isSameOriginRequest(req)) {
        if (cookieOk) console.warn('[xstreamone] blocked cross-origin API request:', pathname);
        return sendError(req, res, 403, 'Cross-origin requests are not allowed', 'CROSS_ORIGIN_BLOCKED');
      }
      if (!cookieOk) {
        console.warn('[xstreamone] unauthorized API request:', pathname);
        return sendError(req, res, 401, 'Open the XstreamOne website to use its API', 'SESSION_REQUIRED');
      }
    }
    if (method !== 'GET' && method !== 'HEAD') {
      return sendError(req, res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED', { Allow: 'GET, HEAD' });
    }

    const isMedia =
      /^\/api\/v1\/movies\/[^/]+\/(stream|poster|subtitles\/\d+\.vtt)$/.test(pathname) ||
      /^\/api\/v1\/repos\/icons\/[^/]+$/.test(pathname) ||
      /^\/api\/v1\/sources\/(netmirror\/(stream|hls|hls-seg|hls-url|seg-url)\/[^/]+|image|phisher\/stream\/[^/]+\/[^/]+|yomovies\/stream\/[^/]+)$/.test(pathname);
    const rate = takeRateLimit(req, isMedia ? 'media' : 'api', isMedia ? mediaRateLimit : apiRateLimit);
    if (!rate.ok) {
      return sendError(req, res, 429, 'Too many requests', 'RATE_LIMITED', { 'Retry-After': String(rate.retryAfter) });
    }

    if (pathname === '/api') {
      return sendJson(req, res, 200, {
        name: 'XstreamOne API',
        version: VERSION,
        private: true,
      }, {}, 'no-store');
    }
    if (!pathname.startsWith('/api/')) {
      return sendError(req, res, 404, 'Not found', 'NOT_FOUND');
    }

    // ---- Playback routes (specific suffixes first) ----
    let m = pathname.match(/^\/api\/v1\/movies\/([^/]+)\/stream$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid movie id', 'BAD_REQUEST');
      return handleStream(req, res, id, sp);
    }
    m = pathname.match(/^\/api\/v1\/movies\/([^/]+)\/poster$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid movie id', 'BAD_REQUEST');
      return handlePoster(req, res, id);
    }
    m = pathname.match(/^\/api\/v1\/movies\/([^/]+)\/subtitles\/(\d+)\.vtt$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid movie id', 'BAD_REQUEST');
      return handleSubtitles(req, res, id, m[2]);
    }
    m = pathname.match(/^\/api\/v1\/movies\/([^/]+)\/related$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid movie id', 'BAD_REQUEST');
      if (!catalog.rawMovie(id)) return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');
      const limit = clampInt(sp.get('limit'), 1, 24, 8);
      return sendJson(req, res, 200, { id, related: catalog.related(id, limit), items: catalog.related(id, limit) });
    }
    m = pathname.match(/^\/api\/v1\/movies\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid movie id', 'BAD_REQUEST');
      const movie = catalog.get(id);
      if (movie) return sendJson(req, res, 200, movie);
      // NetMirror content ids (netmirror:<ott>:<id>) resolve through the
      // sources adapter and are shaped like catalogue movies.
      if (id.startsWith('netmirror:')) {
        try {
          return sendJson(req, res, 200, await shapeNetmirrorMovie(id));
        } catch (err) {
          return upstreamError(req, res, 'NetMirror details unavailable', err);
        }
      }
      // Phisher Repo content ids (phisher:<provider>:<rawId>).
      if (/^phisher:[a-z0-9]+:.+$/i.test(id)) {
        try {
          return sendJson(req, res, 200, await shapePhisherMovie(id));
        } catch (err) {
          return upstreamError(req, res, 'Phisher Repo details unavailable', err);
        }
      }
      // YoMovies content ids (yomovies:<slug>).
      if (id.startsWith('yomovies:')) {
        try {
          return sendJson(req, res, 200, await shapeYomoviesMovie(id));
        } catch (err) {
          return upstreamError(req, res, 'YoMovies details unavailable', err);
        }
      }
      return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');
    }

    // ---- Catalogue routes ----
    if (pathname === '/api/v1/catalog') {
      try {
        return sendJson(req, res, 200, await unified.list(Object.fromEntries(sp.entries())));
      } catch (err) {
        return upstreamError(req, res, 'Unified catalogue unavailable', err);
      }
    }
    if (pathname === '/api/v1/catalog/meta') {
      try {
        return sendJson(req, res, 200, await unified.meta());
      } catch (err) {
        return upstreamError(req, res, 'Unified catalogue metadata unavailable', err);
      }
    }
    if (pathname === '/api/v1/catalog/random') {
      try {
        const item = await unified.random();
        if (!item) return sendError(req, res, 404, 'Catalogue is empty', 'EMPTY_CATALOGUE');
        return sendJson(req, res, 200, item, {}, 'no-store');
      } catch (err) {
        return upstreamError(req, res, 'Unified catalogue unavailable', err);
      }
    }
    if (pathname === '/api/v1/health') {
      return sendJson(req, res, 200, {
        ok: true,
        name: 'XstreamOne API',
        version: VERSION,
        movies: catalog.movies.length,
        uptimeSec: Math.floor((now() - startedAt) / 1000),
      }, {}, 'no-store');
    }
    if (pathname === '/api/v1/movies') {
      const query = Object.fromEntries(sp.entries());
      return sendJson(req, res, 200, catalog.list(query));
    }
    if (pathname === '/api/v1/search') {
      const q = String(sp.get('q') || '').trim();
      if (!q) return sendError(req, res, 400, 'Missing required query parameter: q', 'MISSING_QUERY');
      const query = Object.fromEntries(sp.entries());
      return sendJson(req, res, 200, { query: q, ...catalog.list({ ...query, q, sort: query.sort || 'relevance' }) });
    }
    if (pathname === '/api/v1/genres') {
      const genres = catalog.genres();
      return sendJson(req, res, 200, { genres, count: genres.length });
    }
    if (pathname === '/api/v1/years') {
      const years = catalog.years();
      return sendJson(req, res, 200, { years, count: years.length });
    }
    if (pathname === '/api/v1/collections') {
      const collections = catalog.collections();
      return sendJson(req, res, 200, { collections });
    }
    if (pathname === '/api/v1/home') {
      await repos.ensure();
      return sendJson(req, res, 200, { ...catalog.home(), repos: repos.summary().repos });
    }
    if (pathname === '/api/v1/random') {
      const id = catalog.randomId();
      if (!id) return sendError(req, res, 404, 'Catalogue is empty', 'EMPTY_CATALOGUE');
      return sendJson(req, res, 200, catalog.get(id), {}, 'no-store');
    }
    if (pathname === '/api/v1/stats') {
      return sendJson(req, res, 200, catalog.stats());
    }

    // ---- Source-repository routes (NetMirror, Phisher Repo, Mega Repository) ----
    m = pathname.match(/^\/api\/v1\/repos\/icons\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid provider id', 'BAD_REQUEST');
      return handleRepoIcon(req, res, id);
    }
    if (pathname === '/api/v1/repos') {
      await repos.ensure();
      return sendJson(req, res, 200, repos.summary());
    }
    if (pathname === '/api/v1/repos/providers') {
      return sendJson(req, res, 200, await repos.list(Object.fromEntries(sp.entries())));
    }
    m = pathname.match(/^\/api\/v1\/repos\/([^/]+)$/);
    if (m) {
      const key = safeDecode(m[1]);
      if (!key) return sendError(req, res, 400, 'Invalid repository key', 'BAD_REQUEST');
      const repo = await repos.get(key);
      if (!repo) return sendError(req, res, 404, 'Repository not found', 'REPO_NOT_FOUND');
      return sendJson(req, res, 200, repo);
    }

    // ---- NetMirror content routes (real movies/shows fetched server-side) ----
    const sourceOtt = ['nf', 'pv', 'hs'].includes(sp.get('ott')) ? sp.get('ott') : 'nf';
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/home$/);
    if (m) {
      try {
        return sendJson(
          req,
          res,
          200,
          await sources.home({ ott: sourceOtt, limit: clampInt(sp.get('limit'), 1, 60, 24) }),
        );
      } catch (err) {
        return upstreamError(req, res, 'NetMirror feed unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/search$/);
    if (m) {
      const q = String(sp.get('q') || '').trim();
      if (!q) return sendError(req, res, 400, 'Missing required query parameter: q', 'MISSING_QUERY');
      try {
        return sendJson(
          req,
          res,
          200,
          await sources.search({ q, ott: sourceOtt, limit: clampInt(sp.get('limit'), 1, 48, 24) }),
        );
      } catch (err) {
        return upstreamError(req, res, 'NetMirror search unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/movie\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      try {
        const item = await sources.detail(id, sourceOtt);
        return sendJson(req, res, 200, {
          ...item,
          sources: shapeNetmirrorSources(item, sourceOtt),
        });
      } catch (err) {
        return upstreamError(req, res, 'NetMirror details unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/stream\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      try {
        await sources.stream(id, sourceOtt);
        const pageToken = hasValidApiToken(req, url) ? readApiToken(req, url) : '';
        const playlist = `/api/v1/sources/netmirror/hls/${encodeURIComponent(id)}?ott=${encodeURIComponent(sourceOtt)}${pageToken ? `&xso_token=${encodeURIComponent(pageToken)}` : ''}`;
        res.writeHead(302, { Location: playlist, 'Cache-Control': 'no-store', 'Content-Length': '0' });
        return res.end();
      } catch (err) {
        return upstreamError(req, res, 'NetMirror stream unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/bootstrap\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      try {
        const stream = await sources.stream(id, sourceOtt);
        return sendJson(req, res, 200, { url: stream.url, type: stream.type }, {}, 'private, max-age=300');
      } catch (err) {
        return upstreamError(req, res, 'NetMirror stream unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/hls\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      try {
        const pageToken = hasValidApiToken(req, url) ? readApiToken(req, url) : '';
        const text = sp.has('u')
          ? await sources.hlsVariant(id, sourceOtt, clampInt(sp.get('u'), 0, 64, 0), pageToken)
          : await sources.hlsMaster(id, sourceOtt, pageToken);
        return sendBuffer(req, res, 200, Buffer.from(text, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8', 'private, max-age=60');
      } catch (err) {
        return upstreamError(req, res, 'NetMirror playlist unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/hls-seg\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      try {
        const { buf, type } = await sources.hlsSegment(
          id,
          sourceOtt,
          clampInt(sp.get('u'), 0, 64, 0),
          clampInt(sp.get('s'), 0, 8192, 0),
        );
        return sendBuffer(req, res, 200, buf, type, 'private, max-age=3600');
      } catch (err) {
        return upstreamError(req, res, 'NetMirror segment unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/hls-url\/([^/]+)$/);
    if (m) {
      const encoded = safeDecode(m[1]);
      if (!encoded || !/^[A-Za-z0-9_-]{1,2048}$/.test(encoded)) {
        return sendError(req, res, 400, 'Invalid playlist reference', 'BAD_REQUEST');
      }
      try {
        const pageToken = hasValidApiToken(req, url) ? readApiToken(req, url) : '';
        const text = await sources.hlsRemotePlaylist(encoded, pageToken);
        return sendBuffer(req, res, 200, Buffer.from(text, 'utf8'), 'application/vnd.apple.mpegurl; charset=utf-8', 'private, max-age=60');
      } catch (err) {
        return upstreamError(req, res, 'NetMirror playlist unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/netmirror\/seg-url\/([^/]+)$/);
    if (m) {
      const encoded = safeDecode(m[1]);
      if (!encoded || !/^[A-Za-z0-9_-]{1,2048}$/.test(encoded)) {
        return sendError(req, res, 400, 'Invalid segment reference', 'BAD_REQUEST');
      }
      try {
        const { buf, type } = await sources.hlsRemoteSegment(encoded);
        return sendBuffer(req, res, 200, buf, type, 'private, max-age=3600');
      } catch (err) {
        return upstreamError(req, res, 'NetMirror segment unavailable', err);
      }
    }
    if (pathname === '/api/v1/sources/image') {
      return handleSourceImage(req, res, sp);
    }

    // ---- Phisher Repo content routes (AniPm, YTS — fetched server-side) ----
    if (pathname === '/api/v1/sources/phisher/providers') {
      return sendJson(req, res, 200, { providers: phisher.providers() });
    }
    if (pathname === '/api/v1/sources/phisher/home') {
      const provider = String(sp.get('provider') || 'all').toLowerCase();
      if (provider !== 'all' && !['anipm', 'yts'].includes(provider)) {
        return sendError(req, res, 400, 'Unknown Phisher provider', 'BAD_REQUEST');
      }
      try {
        return sendJson(
          req,
          res,
          200,
          await phisher.home({ provider, limit: clampInt(sp.get('limit'), 1, 48, 24) }),
        );
      } catch (err) {
        return upstreamError(req, res, 'Phisher Repo feed unavailable', err);
      }
    }
    if (pathname === '/api/v1/sources/phisher/search') {
      const q = String(sp.get('q') || '').trim();
      if (!q) return sendError(req, res, 400, 'Missing required query parameter: q', 'MISSING_QUERY');
      const provider = String(sp.get('provider') || 'all').toLowerCase();
      if (provider !== 'all' && !['anipm', 'yts'].includes(provider)) {
        return sendError(req, res, 400, 'Unknown Phisher provider', 'BAD_REQUEST');
      }
      try {
        return sendJson(
          req,
          res,
          200,
          await phisher.search({ q, provider, limit: clampInt(sp.get('limit'), 1, 48, 24) }),
        );
      } catch (err) {
        return upstreamError(req, res, 'Phisher Repo search unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/phisher\/movie\/([^/]+)\/([^/]+)$/);
    if (m) {
      const provider = safeDecode(m[1]);
      const id = safeDecode(m[2]);
      if (!provider || !id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      if (!['anipm', 'yts'].includes(provider)) {
        return sendError(req, res, 400, 'Unknown Phisher provider', 'BAD_REQUEST');
      }
      try {
        const item = await phisher.movie(provider, id);
        return sendJson(req, res, 200, { ...item, sources: phisher.sourcesFor(item) });
      } catch (err) {
        return upstreamError(req, res, 'Phisher Repo details unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/phisher\/stream\/([^/]+)\/([^/]+)$/);
    if (m) {
      const provider = safeDecode(m[1]);
      const id = safeDecode(m[2]);
      if (!provider || !id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      if (!['anipm', 'yts'].includes(provider)) {
        return sendError(req, res, 400, 'Unknown Phisher provider', 'BAD_REQUEST');
      }
      try {
        const out = await phisher.stream(provider, id, {
          ep: sp.get('ep'),
          lang: sp.get('lang'),
          hash: sp.get('hash'),
        });
        return sendJson(req, res, 200, { ok: true, ...out }, {}, 'no-store');
      } catch (err) {
        return upstreamError(req, res, 'Phisher Repo stream unavailable', err);
      }
    }

    // ---- YoMovies content routes (yomovies2.lat + ymdl.store, server-side) ----
    if (pathname === '/api/v1/sources/yomovies/home') {
      try {
        return sendJson(
          req,
          res,
          200,
          await yomovies.home({
            limit: clampInt(sp.get('limit'), 1, 60, 24),
            page: clampInt(sp.get('page'), 1, 500, 1),
          }),
        );
      } catch (err) {
        return upstreamError(req, res, 'YoMovies feed unavailable', err);
      }
    }
    if (pathname === '/api/v1/sources/yomovies/search') {
      const q = String(sp.get('q') || '').trim();
      if (!q) return sendError(req, res, 400, 'Missing required query parameter: q', 'MISSING_QUERY');
      try {
        return sendJson(
          req,
          res,
          200,
          await yomovies.search({ q, limit: clampInt(sp.get('limit'), 1, 48, 24) }),
        );
      } catch (err) {
        return upstreamError(req, res, 'YoMovies search unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/yomovies\/movie\/([^/]+)$/);
    if (m) {
      const slug = safeDecode(m[1]);
      if (!slug || !/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
        return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      }
      try {
        const item = await yomovies.movie(slug);
        const sourcesList = yomovies.sourcesFor(item);
        const fallback = await yomovies.fallbackSource(item).catch(() => null);
        if (fallback) sourcesList.push(fallback);
        return sendJson(req, res, 200, { ...item, sources: sourcesList });
      } catch (err) {
        return upstreamError(req, res, 'YoMovies details unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/yomovies\/stream\/([^/]+)$/);
    if (m) {
      const slug = safeDecode(m[1]);
      if (!slug) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      return handleYomoviesStream(req, res, slug, sp.get('v'));
    }

    // ---- Mega Repository content routes (aggregates the backends above) ----
    if (pathname === '/api/v1/sources/mega/home') {
      try {
        return sendJson(req, res, 200, await mega.home({ limit: clampInt(sp.get('limit'), 1, 48, 24) }));
      } catch (err) {
        return upstreamError(req, res, 'Mega Repository feed unavailable', err);
      }
    }
    if (pathname === '/api/v1/sources/mega/search') {
      const q = String(sp.get('q') || '').trim();
      if (!q) return sendError(req, res, 400, 'Missing required query parameter: q', 'MISSING_QUERY');
      try {
        return sendJson(req, res, 200, await mega.search({ q, limit: clampInt(sp.get('limit'), 1, 48, 24) }));
      } catch (err) {
        return upstreamError(req, res, 'Mega Repository search unavailable', err);
      }
    }
    m = pathname.match(/^\/api\/v1\/sources\/mega\/movie\/([^/]+)$/);
    if (m) {
      const id = safeDecode(m[1]);
      if (!id) return sendError(req, res, 400, 'Invalid source id', 'BAD_REQUEST');
      if (id.startsWith('netmirror:')) {
        try {
          return sendJson(req, res, 200, await shapeNetmirrorMovie(id));
        } catch (err) {
          return upstreamError(req, res, 'Mega Repository details unavailable', err);
        }
      }
      if (/^phisher:[a-z0-9]+:.+$/i.test(id)) {
        try {
          return sendJson(req, res, 200, await shapePhisherMovie(id));
        } catch (err) {
          return upstreamError(req, res, 'Mega Repository details unavailable', err);
        }
      }
      if (id.startsWith('yomovies:')) {
        try {
          return sendJson(req, res, 200, await shapeYomoviesMovie(id));
        } catch (err) {
          return upstreamError(req, res, 'Mega Repository details unavailable', err);
        }
      }
      return sendError(req, res, 404, 'Source item not found', 'SOURCE_NOT_FOUND');
    }
    return sendError(req, res, 404, `Unknown API route: ${pathname}`, 'NOT_FOUND');
  }

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      return res.end('Method not allowed');
    }
    const decoded = safeDecode(url.pathname);
    if (decoded == null) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Bad request');
    }
    const hasExt = Boolean(extname(decoded));
    // Film ids may contain dots (Night.Of.The.Living.Dead_1080p), so the
    // detail/watch routes count as SPA routes even though extname() sees a suffix.
    const isSpaIdRoute = /^\/(?:movie|watch)\/[^/]+$/.test(decoded);
    // The app shell is the only HTML document: "/", direct /index.html and
    // every SPA route render it (with a fresh page token).
    const wantsDocument = decoded === '/' || decoded === '/index.html' || !hasExt || isSpaIdRoute;
    let body;
    let servedPath;
    if (wantsDocument) {
      servedPath = shellPath;
      try {
        body = await readFile(shellPath);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Missing index.html');
      }
    } else {
      const relative = decoded.replace(/^\/+/, '');
      const filePath = resolve(publicRoot, relative);
      if (filePath !== publicRoot && !filePath.startsWith(publicRoot + sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Forbidden');
      }
      servedPath = filePath;
      try {
        body = await readFile(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
    }

    const ext = extname(servedPath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const isHtml = ext === '.html';
    const cache = isHtml
      ? 'no-cache'
      : ext === '.woff2' || ext === '.woff' || ext === '.ttf'
        ? 'public, max-age=31536000, immutable'
        : ext === '.js' || ext === '.mjs' || ext === '.css'
          ? 'no-cache'
          : 'public, max-age=300';

    baseHeaders(res, req);
    if (securityHeaders) res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', cache);
    if (isHtml) {
      res.setHeader('Set-Cookie', sessionCookie(req));
      if (req.method !== 'HEAD') {
        // Embed a fresh signed page token in the shell for this response.
        const token = mintToken(signApiToken);
        const meta = `<meta name="xso-token" content="${token}">`;
        const html = body.toString('utf8');
        const withToken = html.includes('</head>')
          ? html.replace('</head>', `  ${meta}\n</head>`)
          : `${html}\n${meta}\n`;
        body = Buffer.from(withToken, 'utf8');
      }
    }

    const compressible = isHtml || ext === '.css' || ext === '.js' || ext === '.svg' || ext === '.json';
    if (compressible && /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && body.length > 512) {
      const zipped = gzipSync(body);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', zipped.length);
      res.writeHead(200);
      return res.end(req.method === 'HEAD' ? undefined : zipped);
    }
    res.setHeader('Content-Length', body.length);
    res.writeHead(200);
    return res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        return await handleApi(req, res, url);
      }
      return await serveStatic(req, res, url);
    } catch (err) {
      console.error('[xstreamone] request failed:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Internal server error', code: 'INTERNAL_ERROR' }));
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }

  const server = createHttpServer((req, res) => {
    handler(req, res);
  });

  return { server, handler, catalog };
}
