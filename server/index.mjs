#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function envNumber(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const port = envNumber('PORT', 4321);
const host = process.env.HOST || '0.0.0.0';

const { server } = createApp({
  // XSTREAMONE_CATALOG is canonical; earlier brand names are honoured for older deployments.
  catalogPath:
    process.env.XSTREAMONE_CATALOG ||
    process.env.ORVESSA_CATALOG ||
    process.env.KUVIO_CATALOG ||
    process.env.REELHAVEN_CATALOG ||
    process.env.BESTO_CATALOG ||
    resolve(ROOT, 'server/data/catalog.json'),
  publicDir: resolve(ROOT, 'public'),
  rateLimits: {
    api: envNumber('API_RATE_LIMIT', 900),
    media: envNumber('MEDIA_RATE_LIMIT', 2400),
  },
});

server.listen(port, host, () => {
  console.log(`XstreamOne is live → http://localhost:${port}`);
  console.log(`  Web app : http://localhost:${port}/`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
