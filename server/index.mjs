#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const port = Number(process.env.PORT || 4321);
const host = process.env.HOST || '0.0.0.0';

const { server } = createApp({
  // ORVESSA_CATALOG is canonical; earlier brand names are honoured for older deployments.
  catalogPath:
    process.env.ORVESSA_CATALOG ||
    process.env.KUVIO_CATALOG ||
    process.env.REELHAVEN_CATALOG ||
    process.env.BESTO_CATALOG ||
    resolve(ROOT, 'data/catalog.json'),
  publicDir: resolve(ROOT, 'public'),
});

server.listen(port, host, () => {
  console.log(`Orvessa is live → http://localhost:${port}`);
  console.log(`  Web app : http://localhost:${port}/`);
  console.log(`  REST API: http://localhost:${port}/api/v1`);
  console.log(`  Docs    : http://localhost:${port}/docs`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
