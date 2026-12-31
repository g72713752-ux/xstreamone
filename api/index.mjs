// Vercel Function entrypoint.
//
// vercel.json rewrites /api, /api/* and every extension-less page route to
// this function; public/ assets are served straight from Vercel's CDN. The
// HTML shell and baked catalogue ship inside server/data (includeFiles in
// vercel.json) so pages always pass through the Function, receive a fresh
// page token and never leak the shell without one.

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function envNumber(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const app = createApp({
  catalogPath:
    process.env.XSTREAMONE_CATALOG ||
    process.env.ORVESSA_CATALOG ||
    process.env.KUVIO_CATALOG ||
    process.env.REELHAVEN_CATALOG ||
    process.env.BESTO_CATALOG ||
    resolve(ROOT, 'server/data/catalog.json'),
  publicDir: resolve(ROOT, 'public'),
  templatePath: resolve(ROOT, 'server/data/index.html'),
  // Security headers are applied by vercel.json to both the CDN files and the
  // Function, so the handler does not duplicate them.
  securityHeaders: false,
  // A Function cannot proxy a whole film reliably; redirect streams to the
  // archive.org CDN (Range requests and seeking work there natively).
  streamMode: process.env.XSTREAMONE_STREAM_MODE || 'redirect',
  rateLimits: {
    api: envNumber('API_RATE_LIMIT', 900),
    media: envNumber('MEDIA_RATE_LIMIT', 2400),
  },
});

/** Some routing layers report the rewrite destination instead of the public path. */
function normalizeUrl(req) {
  const original = req.url || '/';
  if (/^\/api\/index(?:\.mjs)?(?:[/?]|$)/.test(original)) {
    let rest = original.replace(/^\/api\/index(?:\.mjs)?/, '');
    if (!rest || rest === '?') rest = '/api';
    else if (rest.startsWith('?')) rest = `/api${rest}`;
    else if (rest.startsWith('/')) rest = `/api${rest}`;
    else rest = `/api/${rest}`;
    req.url = rest;
  }
}

export default async function handler(req, res) {
  normalizeUrl(req);
  try {
    await app.handler(req, res);
  } catch (err) {
    console.error('[xstreamone-vercel] request failed:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Internal server error', code: 'INTERNAL_ERROR' }));
    } else if (!res.destroyed) {
      res.destroy();
    }
  }
}
