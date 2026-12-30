import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, resolve, extname, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { loadCatalogFile, createCatalog, srtToVtt } from './catalog.mjs';
import { buildOpenApi } from './openapi.mjs';

const VERSION = '1.0.0';
const UA = 'Reelhaven/1.0 (+public-domain catalogue demo)';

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

const CSP =
  "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; " +
  "style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; " +
  "connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";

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
    catalogPath,
    publicDir,
    fetchImpl = fetch,
    now = () => Date.now(),
  } = options;
  if (!catalogPath) throw new Error('createApp requires catalogPath');
  if (!publicDir) throw new Error('createApp requires publicDir');

  const catalog = createCatalog(loadCatalogFile(catalogPath));
  const publicRoot = resolve(publicDir);
  const posterCache = new Map();
  const vttCache = new Map();
  const startedAt = now();

  function baseHeaders(res, api = false) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (api) res.setHeader('Access-Control-Allow-Origin', '*');
  }

  function sendJson(req, res, status, data, extra = {}, cache = 'public, max-age=30') {
    let body = Buffer.from(JSON.stringify(data));
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cache,
      'Access-Control-Allow-Origin': '*',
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

  function sendBuffer(req, res, status, buf, type, cache, extra = {}) {
    res.writeHead(status, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': cache,
      'Access-Control-Allow-Origin': '*',
      ...extra,
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  }

  async function handlePoster(req, res, id) {
    const movie = catalog.rawMovie(id);
    if (!movie) return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');

    let cached = posterCache.get(id);
    if (!cached) {
      const posterUrl = movie.poster;
      if (posterUrl && /^https?:\/\//i.test(posterUrl)) {
        try {
          const upstream = await fetchImpl(posterUrl, {
            headers: { 'User-Agent': UA, Accept: 'image/*' },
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
        cached = {
          buf: Buffer.from(catalog.posterSvg(movie)),
          type: 'image/svg+xml; charset=utf-8',
          fallback: true,
        };
      }
      posterCache.set(id, cached);
      if (posterCache.size > 500) posterCache.delete(posterCache.keys().next().value);
    }
    const cache = cached.fallback ? 'public, max-age=300' : 'public, max-age=86400';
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
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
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
    sendBuffer(req, res, 200, buf, 'text/vtt; charset=utf-8', 'public, max-age=86400');
  }

  async function handleApi(req, res, url) {
    baseHeaders(res, true);
    const method = req.method || 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }
    if (method !== 'GET' && method !== 'HEAD') {
      return sendError(req, res, 405, 'Method not allowed', 'METHOD_NOT_ALLOWED', { Allow: 'GET, HEAD, OPTIONS' });
    }

    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const sp = url.searchParams;

    if (pathname === '/api') {
      const origin = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host || 'localhost'}`;
      return sendJson(req, res, 200, {
        name: 'Reelhaven API',
        version: VERSION,
        docs: '/docs',
        openapi: `${origin}/api/v1/openapi.json`,
        endpoints: ['/api/v1/health', '/api/v1/home', '/api/v1/movies', '/api/v1/movies/:id', '/api/v1/genres', '/api/v1/years', '/api/v1/collections', '/api/v1/stats'],
      });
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
      if (!movie) return sendError(req, res, 404, 'Movie not found', 'MOVIE_NOT_FOUND');
      return sendJson(req, res, 200, movie);
    }

    // ---- Catalogue routes ----
    if (pathname === '/api/v1/health') {
      return sendJson(req, res, 200, {
        ok: true,
        name: 'Reelhaven API',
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
      return sendJson(req, res, 200, catalog.home());
    }
    if (pathname === '/api/v1/random') {
      const id = catalog.randomId();
      if (!id) return sendError(req, res, 404, 'Catalogue is empty', 'EMPTY_CATALOGUE');
      return sendJson(req, res, 200, catalog.get(id), {}, 'no-store');
    }
    if (pathname === '/api/v1/stats') {
      return sendJson(req, res, 200, catalog.stats());
    }
    if (pathname === '/api/v1/openapi.json') {
      const origin = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host || 'localhost'}`;
      const doc = buildOpenApi(origin);
      return sendJson(req, res, 200, doc, {}, 'public, max-age=300');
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
    const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    let filePath = resolve(publicRoot, relative);
    if (filePath !== publicRoot && !filePath.startsWith(publicRoot + sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    let body;
    let servedPath = filePath;
    try {
      body = await readFile(filePath);
    } catch {
      if (hasExt) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
      // SPA fallback for client-side routes (/movies, /movie/:id, /watch/:id, /docs…)
      servedPath = join(publicRoot, 'index.html');
      try {
        body = await readFile(servedPath);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Missing index.html');
      }
    }

    const ext = extname(servedPath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const isHtml = ext === '.html';
    const cache = isHtml
      ? 'no-cache'
      : ext === '.woff2' || ext === '.woff' || ext === '.ttf'
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300';

    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');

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
      console.error('[reelhaven] request failed:', err);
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
