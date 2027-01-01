import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../server/app.mjs';
import { srtToVtt } from '../server/catalog.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const PUBLIC_DIR = join(ROOT, 'public');

/* --------------------------------------------------------------------------
   Local mock "Internet Archive" upstream
   -------------------------------------------------------------------------- */

const VIDEO = Buffer.alloc(300_000);
for (let i = 0; i < VIDEO.length; i++) VIDEO[i] = i % 251;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7)]);
const SRT = [
  '1',
  '00:00:01,95 --> 00:00:04,20',
  'Hello there.',
  '',
  '2',
  '00:00:05,000 --> 00:00:07,500',
  'General Kenobi.',
  '',
  '3',
  '00:01:02,345 --> 00:01:05,6',
  'Multi-line',
  'cue text.',
  '',
].join('\r\n');

const upstreamState = { range: null, hits: { video: 0, subtitle: 0, poster: 0, fail: 0 } };

function startMockUpstream() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;

    if (path === '/bad-poster') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('nope');
      return;
    }
    if (path === '/poster.jpg') {
      upstreamState.hits.poster++;
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': JPEG.length });
      res.end(JPEG);
      return;
    }
    if (path === '/subtitle.srt') {
      upstreamState.hits.subtitle++;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(SRT);
      return;
    }
    if (path === '/subtitle-fail.srt') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('boom');
      return;
    }
    if (path === '/fail.mp4') {
      upstreamState.hits.fail++;
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('upstream exploded');
      return;
    }
    if (path === '/redir.mp4') {
      res.writeHead(302, { Location: '/video.mp4' });
      res.end();
      return;
    }
    if (path === '/video.mp4') {
      upstreamState.hits.video++;
      upstreamState.range = req.headers.range || null;
      const range = req.headers.range;
      if (!range) {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': VIDEO.length,
          'Accept-Ranges': 'bytes',
        });
        res.end(req.method === 'HEAD' ? undefined : VIDEO);
        return;
      }
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (m[1] === '' && m[2] === '')) {
        res.writeHead(416, { 'Content-Range': `bytes */${VIDEO.length}` });
        res.end();
        return;
      }
      let start;
      let end;
      if (m[1] === '') {
        const suffix = Number(m[2]);
        start = Math.max(0, VIDEO.length - suffix);
        end = VIDEO.length - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? VIDEO.length - 1 : Math.min(VIDEO.length - 1, Number(m[2]));
      }
      if (!Number.isFinite(start) || start > end || start >= VIDEO.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${VIDEO.length}` });
        res.end();
        return;
      }
      const chunk = VIDEO.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Length': chunk.length,
        'Content-Range': `bytes ${start}-${end}/${VIDEO.length}`,
        'Accept-Ranges': 'bytes',
      });
      res.end(req.method === 'HEAD' ? undefined : chunk);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => resolvePromise(server));
  });
}

function buildCatalog(upstreamBase) {
  const poster = `${upstreamBase}/poster.jpg`;
  return {
    meta: { name: 'XstreamOne Test Fixture', builtAt: '2026-01-01T00:00:00.000Z', count: 7 },
    movies: [
      {
        id: 'Alpha_Adventure.1940',
        title: 'Alpha Adventure',
        year: 1940,
        genres: ['Adventure', 'Comedy'],
        synopsis: 'A daring reporter chases a runaway train across three states.',
        director: 'Jane Doe',
        runtime: 5400,
        rating: 4.6,
        downloads: 5000,
        poster,
        sources: [
          { label: '480p', height: 480, width: 640, size: 300000, url: `${upstreamBase}/video.mp4`, fileName: 'alpha.mp4' },
          { label: '240p', height: 240, width: 320, size: 120000, url: `${upstreamBase}/redir.mp4`, fileName: 'alpha-low.mp4' },
        ],
        subtitles: [{ fileName: 'alpha.srt', language: 'English', format: 'srt', url: `${upstreamBase}/subtitle.srt` }],
        license: { name: 'Public Domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
        sourceUrl: 'https://archive.org/details/alpha',
        added: '2026-01-02T03:04:05.000Z',
      },
      {
        id: 'beta-noir',
        title: 'Beta Noir',
        year: 1952,
        genres: ['Film Noir', 'Crime'],
        synopsis: 'A detective and a double cross in the rain.',
        director: 'John Roe',
        runtime: 4200,
        rating: 4.1,
        downloads: 9000,
        poster: `${upstreamBase}/bad-poster`,
        sources: [{ label: '720p', height: 720, width: 1280, size: 300000, url: `${upstreamBase}/video.mp4`, fileName: 'beta.mp4' }],
        subtitles: [],
        license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
        sourceUrl: 'https://archive.org/details/beta',
        added: '2025-11-20T00:00:00.000Z',
      },
      {
        id: 'Gamma_Short',
        title: 'Gamma Short',
        year: 1952,
        genres: ['Film Noir', 'Drama'],
        synopsis: 'A short noir about a missing key.',
        director: 'Jane Doe',
        runtime: 600,
        rating: 3.5,
        downloads: 100,
        poster,
        sources: [{ label: '480p', height: 480, width: 640, size: 300000, url: `${upstreamBase}/video.mp4`, fileName: 'gamma.mp4' }],
        subtitles: [],
        license: { name: 'Public Domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
        sourceUrl: 'https://archive.org/details/gamma',
        added: '2025-12-01T00:00:00.000Z',
      },
      {
        id: 'Delta Cartoon',
        title: 'Delta Cartoon',
        year: 2008,
        genres: ['Animation'],
        synopsis: 'A cartoon about a clever fox.',
        director: 'Sam Lee',
        runtime: 300,
        rating: 4.8,
        downloads: 2000,
        poster,
        sources: [{ label: '1080p', height: 1080, width: 1920, size: 300000, url: `${upstreamBase}/video.mp4`, fileName: 'delta.mp4' }],
        subtitles: [],
        license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
        sourceUrl: 'https://archive.org/details/delta',
        added: '2025-10-05T00:00:00.000Z',
      },
      {
        id: 'Epsilon Silent',
        title: 'Epsilon Silent',
        year: 1920,
        genres: ['Silent Film', 'Comedy'],
        synopsis: 'A silent comedy about a runaway pram.',
        director: 'Ada Poe',
        runtime: 4800,
        rating: 4.2,
        downloads: 300,
        poster,
        sources: [{ label: '360p', height: 360, width: 640, size: 300000, url: `${upstreamBase}/video.mp4`, fileName: 'epsilon.mp4' }],
        subtitles: [],
        license: { name: 'Public Domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
        sourceUrl: 'https://archive.org/details/epsilon',
        added: '2025-09-01T00:00:00.000Z',
      },
      {
        id: 'zeta-broken',
        title: 'Zeta Broken',
        year: 1930,
        genres: ['Western'],
        synopsis: 'A western whose first source is offline.',
        director: 'Tex Ranger',
        runtime: 5000,
        rating: 3.0,
        downloads: 50,
        poster,
        sources: [
          { label: '480p', height: 480, width: 640, size: 300000, url: `${upstreamBase}/fail.mp4`, fileName: 'zeta.mp4' },
          { label: '240p', height: 240, width: 320, size: 300000, url: `${upstreamBase}/video.mp4`, fileName: 'zeta-low.mp4' },
        ],
        subtitles: [],
        license: { name: 'Public Domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
        sourceUrl: 'https://archive.org/details/zeta',
        added: '2025-08-01T00:00:00.000Z',
      },
      {
        id: 'eta-no-source',
        title: 'Eta No Source',
        year: 1960,
        genres: ['Drama'],
        synopsis: 'Should be dropped because it has no stream sources.',
        director: 'Nobody',
        runtime: 4000,
        rating: 4.0,
        downloads: 10,
        poster,
        sources: [],
        subtitles: [],
        license: { name: 'Public Domain', url: '' },
        sourceUrl: '',
        added: '2025-01-01T00:00:00.000Z',
      },
    ],
  };
}

/* --------------------------------------------------------------------------
   Test harness
   -------------------------------------------------------------------------- */

let upstream;
let server;
let base;
let tempDir;
let appCatalog;
let catalogFixturePath;
let sessionCookie = '';
let pageToken = '';

function cookieFrom(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const raw = list.find((c) => c.startsWith('xso_session=')) || '';
  return raw.split(';')[0];
}

async function openSession(origin = base) {
  const res = await fetch(`${origin}/`);
  await res.arrayBuffer();
  return cookieFrom(res);
}

async function openPage(origin = base) {
  const res = await fetch(`${origin}/`);
  const html = await res.text();
  const m = /<meta name="xso-token" content="([^"]+)">/.exec(html);
  return { cookie: cookieFrom(res), token: m ? m[1] : '', html };
}

function apiFetch(pathOrUrl, init = {}, origin = base, cookie = sessionCookie) {
  const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : `${origin}${pathOrUrl}`;
  const headers = new Headers(init.headers || {});
  if (cookie && !headers.has('Cookie')) headers.set('Cookie', cookie);
  return fetch(url, { ...init, headers });
}

before(async () => {
  upstream = await startMockUpstream();
  const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  tempDir = await mkdtemp(join(tmpdir(), 'xstreamone-test-'));
  catalogFixturePath = join(tempDir, 'catalog.json');
  await writeFile(catalogFixturePath, JSON.stringify(buildCatalog(upstreamBase)));
  const created = createApp({ catalogPath: catalogFixturePath, publicDir: PUBLIC_DIR, reposFetchImpl: reposMockFetch });
  appCatalog = created.catalog;
  server = created.server;
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  base = `http://127.0.0.1:${server.address().port}`;
  const shell = await openPage();
  sessionCookie = shell.cookie;
  pageToken = shell.token;
});

after(async () => {
  await new Promise((resolvePromise) => server.close(resolvePromise));
  await new Promise((resolvePromise) => upstream.close(resolvePromise));
  await rm(tempDir, { recursive: true, force: true });
});

async function getJson(path, init) {
  const res = await apiFetch(path, init);
  const body = await res.json();
  return { res, body };
}

/* --------------------------------------------------------------------------
   srtToVtt unit tests
   -------------------------------------------------------------------------- */

describe('srtToVtt', () => {
  test('converts commas to dots and pads short fractions', () => {
    const out = srtToVtt(SRT);
    assert.match(out, /^WEBVTT\n\n/);
    assert.match(out, /00:00:01\.950 --> 00:00:04\.200/);
    assert.match(out, /00:00:05\.000 --> 00:00:07\.500/);
    assert.match(out, /00:01:02\.345 --> 00:01:05\.600/);
    assert.ok(!out.includes(','), 'no commas left in timestamps');
    assert.match(out, /Hello there\./);
    assert.match(out, /Multi-line\ncue text\./);
  });

  test('handles timestamps without hours', () => {
    const out = srtToVtt('1\n00:01,500 --> 00:04,25\nShort form\n');
    assert.match(out, /00:00:01\.500 --> 00:00:04\.250/);
  });

  test('strips BOM and normalises CRLF, passes through existing VTT', () => {
    const srt = '\uFEFF1\r\n00:00:00,000 --> 00:00:01,000\r\nHi\r\n';
    assert.match(srtToVtt(srt), /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:01\.000\nHi/);
    const vtt = 'WEBVTT\n\n00:00.000 --> 00:01.000\nAlready VTT\n';
    assert.equal(srtToVtt(vtt), vtt.trimStart());
  });
});

/* --------------------------------------------------------------------------
   Catalogue API
   -------------------------------------------------------------------------- */

describe('catalogue API', () => {
  test('GET /api/v1/health reports service state and movie count', async () => {
    const { res, body } = await getJson('/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.name, 'XstreamOne API');
    assert.equal(body.movies, 6, 'source-less movie is dropped from the catalogue');
    assert.equal(typeof body.uptimeSec, 'number');
    assert.equal(res.headers.get('access-control-allow-origin'), null, 'no CORS wildcard');
    assert.match(res.headers.get('cache-control'), /^(private|no-store)/);
  });

  test('GET /api/v1/movies returns popular page with summary shape', async () => {
    const { res, body } = await getJson('/api/v1/movies');
    assert.equal(res.status, 200);
    assert.equal(body.page, 1);
    assert.equal(body.limit, 24);
    assert.equal(body.total, 6);
    assert.equal(body.totalPages, 1);
    assert.equal(body.hasMore, false);
    assert.equal(body.sort, 'popular');
    assert.deepEqual(body.items.map((m) => m.id), ['beta-noir', 'Alpha_Adventure.1940', 'Delta Cartoon', 'Epsilon Silent', 'Gamma_Short', 'zeta-broken']);
    const first = body.items[0];
    assert.equal(first.poster, '/api/v1/movies/beta-noir/poster');
    assert.equal(first.sourceCount, 1);
    assert.equal(first.hasSubtitles, false);
    assert.equal(first.license, 'CC BY 4.0');
    assert.equal(first.sources, undefined, 'summaries never include raw archive URLs');
    assert.equal(first.synopsis, undefined);
  });

  test('pagination and limit clamping', async () => {
    const p1 = await getJson('/api/v1/movies?limit=2&page=1');
    assert.equal(p1.body.items.length, 2);
    assert.equal(p1.body.totalPages, 3);
    assert.equal(p1.body.hasMore, true);
    assert.deepEqual(p1.body.items.map((m) => m.id), ['beta-noir', 'Alpha_Adventure.1940']);

    const p3 = await getJson('/api/v1/movies?limit=2&page=3');
    assert.equal(p3.body.items.length, 2);
    assert.equal(p3.body.hasMore, false);
    assert.deepEqual(p3.body.items.map((m) => m.id), ['Gamma_Short', 'zeta-broken']);

    const clamp = await getJson('/api/v1/movies?limit=9999');
    assert.equal(clamp.body.limit, 60);
    const floor = await getJson('/api/v1/movies?limit=0&page=-4');
    assert.equal(floor.body.limit, 1);
    assert.equal(floor.body.page, 1);
  });

  test('genre filter is case-insensitive and combines with sort', async () => {
    const { body } = await getJson('/api/v1/movies?genre=film%20noir&sort=rating');
    assert.equal(body.total, 2);
    assert.deepEqual(body.items.map((m) => m.id), ['beta-noir', 'Gamma_Short']);
    assert.equal(body.applied.genre, 'Film Noir');
  });

  test('decade, year, minRating and maxRuntime filters', async () => {
    const fifties = await getJson('/api/v1/movies?decade=1950s&sort=title');
    assert.deepEqual(fifties.body.items.map((m) => m.id), ['beta-noir', 'Gamma_Short']);

    const y1952 = await getJson('/api/v1/movies?year=1952&sort=rating');
    assert.equal(y1952.body.total, 2);

    const rated = await getJson('/api/v1/movies?minRating=4.2&sort=rating');
    assert.deepEqual(rated.body.items.map((m) => m.id), ['Delta Cartoon', 'Alpha_Adventure.1940', 'Epsilon Silent']);

    const short = await getJson('/api/v1/movies?maxRuntime=600&sort=runtime');
    assert.deepEqual(short.body.items.map((m) => m.id), ['Delta Cartoon', 'Gamma_Short']);

    const none = await getJson('/api/v1/movies?genre=Documentary');
    assert.equal(none.body.total, 0);
    assert.deepEqual(none.body.items, []);
  });

  test('text search covers title, director, genre and synopsis with relevance sort', async () => {
    const byDirector = await getJson('/api/v1/movies?q=jane%20doe');
    assert.equal(byDirector.body.sort, 'relevance');
    assert.deepEqual(new Set(byDirector.body.items.map((m) => m.id)), new Set(['Alpha_Adventure.1940', 'Gamma_Short']));

    const bySynopsis = await getJson('/api/v1/movies?q=runaway');
    assert.deepEqual(new Set(bySynopsis.body.items.map((m) => m.id)), new Set(['Alpha_Adventure.1940', 'Epsilon Silent']));

    const byTitle = await getJson('/api/v1/movies?q=beta');
    assert.equal(byTitle.body.items[0].id, 'beta-noir');

    const byGenre = await getJson('/api/v1/movies?q=western');
    assert.deepEqual(byGenre.body.items.map((m) => m.id), ['zeta-broken']);

    const nothing = await getJson('/api/v1/movies?q=zzzznotfound');
    assert.equal(nothing.body.total, 0);
  });

  test('sort variants behave as documented', async () => {
    const newest = await getJson('/api/v1/movies?sort=newest');
    assert.deepEqual(newest.body.items.map((m) => m.year), [2008, 1952, 1952, 1940, 1930, 1920]);
    const oldest = await getJson('/api/v1/movies?sort=oldest');
    assert.deepEqual(oldest.body.items.map((m) => m.year), [1920, 1930, 1940, 1952, 1952, 2008]);
    const title = await getJson('/api/v1/movies?sort=title');
    assert.deepEqual(title.body.items.map((m) => m.title), ['Alpha Adventure', 'Beta Noir', 'Delta Cartoon', 'Epsilon Silent', 'Gamma Short', 'Zeta Broken']);
    const runtime = await getJson('/api/v1/movies?sort=runtime');
    assert.deepEqual(runtime.body.items.map((m) => m.runtime), [300, 600, 4200, 4800, 5000, 5400]);
    const rating = await getJson('/api/v1/movies?sort=rating');
    assert.deepEqual(rating.body.items.map((m) => m.id), ['Delta Cartoon', 'Alpha_Adventure.1940', 'Epsilon Silent', 'beta-noir', 'Gamma_Short', 'zeta-broken']);
    const random = await getJson('/api/v1/movies?sort=random&limit=3');
    assert.equal(random.body.items.length, 3);
    assert.equal(random.body.sort, 'random');
  });

  test('GET /api/v1/search validates q and returns results', async () => {
    const missing = await getJson('/api/v1/search');
    assert.equal(missing.res.status, 400);
    assert.equal(missing.body.code, 'MISSING_QUERY');

    const ok = await getJson('/api/v1/search?q=noir&limit=1');
    assert.equal(ok.res.status, 200);
    assert.equal(ok.body.query, 'noir');
    assert.equal(ok.body.items.length, 1);
    assert.ok(ok.body.total >= 2);
  });

  test('GET /api/v1/movies/:id returns detail with stream and subtitle URLs', async () => {
    const { res, body } = await getJson('/api/v1/movies/Alpha_Adventure.1940');
    assert.equal(res.status, 200);
    assert.equal(body.title, 'Alpha Adventure');
    assert.equal(body.synopsis, 'A daring reporter chases a runaway train across three states.');
    assert.equal(body.director, 'Jane Doe');
    assert.deepEqual(body.license, { name: 'Public Domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' });
    assert.equal(body.sources.length, 2);
    assert.equal(body.sources[0].streamUrl, '/api/v1/movies/Alpha_Adventure.1940/stream?source=0');
    assert.equal(body.sources[0].url, undefined, 'raw archive URL is not exposed');
    assert.deepEqual(body.subtitles, [{ language: 'English', format: 'vtt', url: '/api/v1/movies/Alpha_Adventure.1940/subtitles/0.vtt' }]);
    assert.ok(body.related.length > 0);
    assert.ok(body.related.every((r) => r.id !== body.id));
    assert.equal(body.related[0].id, 'Epsilon Silent', 'shared Comedy genre ranks first');

    const encoded = await getJson(`/api/v1/movies/${encodeURIComponent('Delta Cartoon')}`);
    assert.equal(encoded.body.title, 'Delta Cartoon');

    const missing = await getJson('/api/v1/movies/does-not-exist');
    assert.equal(missing.res.status, 404);
    assert.equal(missing.body.code, 'MOVIE_NOT_FOUND');

    const dropped = await getJson('/api/v1/movies/eta-no-source');
    assert.equal(dropped.res.status, 404);
  });

  test('GET /api/v1/movies/:id/related respects limit and 404s', async () => {
    const { res, body } = await getJson('/api/v1/movies/beta-noir/related?limit=2');
    assert.equal(res.status, 200);
    assert.equal(body.id, 'beta-noir');
    assert.equal(body.related.length, 2);
    assert.deepEqual(body.items, body.related);
    assert.equal(body.related[0].id, 'Gamma_Short', 'noir + era match ranks first');
    const missing = await getJson('/api/v1/movies/unknown/related');
    assert.equal(missing.res.status, 404);
  });

  test('genres, years, collections, home, random and stats', async () => {
    const genres = await getJson('/api/v1/genres');
    assert.equal(genres.res.status, 200);
    assert.deepEqual(genres.body.genres, [
      { name: 'Comedy', count: 2 },
      { name: 'Film Noir', count: 2 },
      { name: 'Adventure', count: 1 },
      { name: 'Animation', count: 1 },
      { name: 'Crime', count: 1 },
      { name: 'Drama', count: 1 },
      { name: 'Silent Film', count: 1 },
      { name: 'Western', count: 1 },
    ]);
    assert.equal(genres.body.count, 8);

    const years = await getJson('/api/v1/years');
    assert.deepEqual(years.body.years.slice(0, 3), [{ year: 2008, count: 1 }, { year: 1952, count: 2 }, { year: 1940, count: 1 }]);
    assert.equal(years.body.years.at(-1).year, 1920);

    const collections = await getJson('/api/v1/collections');
    assert.ok(collections.body.collections.length >= 3);
    for (const c of collections.body.collections) {
      assert.ok(c.slug && c.title && c.href);
      assert.ok(c.items.length >= 3, `${c.slug} has at least 3 items`);
    }
  });

  test('collections hides shelves with fewer than three films', async () => {
    const { body } = await getJson('/api/v1/collections');
    const slugs = body.collections.map((c) => c.slug);
    assert.ok(!slugs.includes('film-noir'), 'film-noir has only 2 fixture titles');
    assert.ok(slugs.includes('trending'));
    assert.ok(body.collections.every((c) => c.items.length >= 3));
  });

  test('home feed bundles featured, collections, genres and stats', async () => {
    const { res, body } = await getJson('/api/v1/home');
    assert.equal(res.status, 200);
    assert.equal(body.featured.length, 6);
    assert.ok(body.featured[0].sources.length > 0);
    assert.ok(Array.isArray(body.collections));
    assert.ok(Array.isArray(body.genres), 'genres is always an array (fixture genres are too sparse for the home shelf)');
    assert.equal(body.stats.genres, 8);
    assert.equal(body.stats.movies, 6);
    assert.equal(body.stats.sources, 8);
    assert.equal(body.stats.subtitled, 1);
    assert.equal(body.stats.yearsSpanned, '1920–2008');
  });

  test('random returns an existing random movie', async () => {
    const { res, body } = await getJson('/api/v1/random');
    assert.equal(res.status, 200);
    assert.ok(appCatalog.byId.has(body.id));
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('stats breaks down licenses', async () => {
    const { res, body } = await getJson('/api/v1/stats');
    assert.equal(res.status, 200);
    assert.equal(body.movies, 6);
    assert.deepEqual(body.licenses, { publicDomain: 4, creativeCommons: 2 });
    assert.equal(body.source, 'Internet Archive');
    assert.equal(body.totalRuntimeMinutes, Math.round((5400 + 4200 + 600 + 300 + 4800 + 5000) / 60));
  });
});

/* --------------------------------------------------------------------------
   Playback endpoints
   -------------------------------------------------------------------------- */

describe('playback endpoints', () => {
  test('stream proxies full file and forwards Range requests', async () => {
    upstreamState.range = null;
    const full = await apiFetch(`/api/v1/movies/Alpha_Adventure.1940/stream?source=0`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(full.headers.get('access-control-allow-origin'), null);
    assert.match(full.headers.get('cache-control'), /^private/);
    const fullBuf = Buffer.from(await full.arrayBuffer());
    assert.equal(fullBuf.length, VIDEO.length);
    assert.ok(fullBuf.equals(VIDEO));

    const part = await apiFetch(`/api/v1/movies/Alpha_Adventure.1940/stream?source=0`, {
      headers: { Range: 'bytes=1000-1999' },
    });
    assert.equal(part.status, 206);
    assert.equal(upstreamState.range, 'bytes=1000-1999');
    assert.equal(part.headers.get('content-range'), `bytes 1000-1999/${VIDEO.length}`);
    assert.equal(part.headers.get('content-length'), '1000');
    assert.equal(part.headers.get('accept-ranges'), 'bytes');
    const partBuf = Buffer.from(await part.arrayBuffer());
    assert.ok(partBuf.equals(VIDEO.subarray(1000, 2000)));
  });

  test('stream follows upstream redirects and supports suffix ranges and HEAD', async () => {
    const viaRedirect = await apiFetch(`/api/v1/movies/Alpha_Adventure.1940/stream?source=1`, {
      headers: { Range: 'bytes=299990-' },
    });
    assert.equal(viaRedirect.status, 206);
    const tail = Buffer.from(await viaRedirect.arrayBuffer());
    assert.equal(tail.length, 10);
    assert.ok(tail.equals(VIDEO.subarray(299990)));

    const suffix = await apiFetch(`/api/v1/movies/beta-noir/stream`, {
      headers: { Range: 'bytes=-100' },
    });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), `bytes ${VIDEO.length - 100}-${VIDEO.length - 1}/${VIDEO.length}`);
    assert.equal(Buffer.from(await suffix.arrayBuffer()).length, 100);

    const head = await apiFetch(`/api/v1/movies/beta-noir/stream`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(VIDEO.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  });

  test('stream returns clean errors for bad ids, sources and upstream failures', async () => {
    const missing = await getJson('/api/v1/movies/nope/stream');
    assert.equal(missing.res.status, 404);
    assert.equal(missing.body.code, 'MOVIE_NOT_FOUND');

    const badSource = await getJson('/api/v1/movies/beta-noir/stream?source=3');
    assert.equal(badSource.res.status, 404);
    assert.equal(badSource.body.code, 'SOURCE_NOT_FOUND');

    const negative = await getJson('/api/v1/movies/beta-noir/stream?source=-1');
    assert.equal(negative.res.status, 404);

    const broken = await getJson('/api/v1/movies/zeta-broken/stream?source=0');
    assert.equal(broken.res.status, 502);
    assert.equal(broken.body.code, 'UPSTREAM_UNAVAILABLE');
    assert.ok(upstreamState.hits.fail >= 1);

    const fallback = await apiFetch(`/api/v1/movies/zeta-broken/stream?source=1`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(fallback.status, 206);
    assert.equal(Buffer.from(await fallback.arrayBuffer()).length, 10);
  });

  test('poster returns upstream image, falls back to generated SVG art, and 404s', async () => {
    const img = await apiFetch(`/api/v1/movies/Alpha_Adventure.1940/poster`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    assert.ok(Buffer.from(await img.arrayBuffer()).equals(JPEG));

    const fallback = await apiFetch(`/api/v1/movies/beta-noir/poster`);
    assert.equal(fallback.status, 200);
    assert.match(fallback.headers.get('content-type'), /^image\/svg\+xml/);
    const svg = await fallback.text();
    assert.match(svg, /^<svg /);
    assert.match(svg, /XSTREAMONE/);
    assert.match(svg, /Beta Noir/);
    assert.match(svg, /1952/);

    // Cached fallback is served again without hitting the broken upstream URL.
    const again = await apiFetch(`/api/v1/movies/beta-noir/poster`);
    assert.equal(again.status, 200);
    assert.match(await again.text(), /Beta Noir/);

    const missing = await getJson('/api/v1/movies/nope/poster');
    assert.equal(missing.res.status, 404);
  });

  test('subtitles convert SRT to WebVTT and are cached', async () => {
    const before = upstreamState.hits.subtitle;
    const res = await apiFetch(`/api/v1/movies/Alpha_Adventure.1940/subtitles/0.vtt`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/vtt; charset=utf-8');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    const vtt = await res.text();
    assert.match(vtt, /^WEBVTT\n\n/);
    assert.match(vtt, /00:00:01\.950 --> 00:00:04\.200/);
    assert.match(vtt, /00:01:02\.345 --> 00:01:05\.600/);
    assert.equal(upstreamState.hits.subtitle, before + 1);

    const cached = await apiFetch(`/api/v1/movies/Alpha_Adventure.1940/subtitles/0.vtt`);
    assert.equal(cached.status, 200);
    assert.equal(await cached.text(), vtt);
    assert.equal(upstreamState.hits.subtitle, before + 1, 'second request served from cache');

    const missing = await getJson('/api/v1/movies/Alpha_Adventure.1940/subtitles/5.vtt');
    assert.equal(missing.res.status, 404);
    assert.equal(missing.body.code, 'SUBTITLE_NOT_FOUND');

    const noSubs = await getJson('/api/v1/movies/beta-noir/subtitles/0.vtt');
    assert.equal(noSubs.res.status, 404);

    const unknownMovie = await getJson('/api/v1/movies/nope/subtitles/0.vtt');
    assert.equal(unknownMovie.res.status, 404);
    assert.equal(unknownMovie.body.code, 'MOVIE_NOT_FOUND');
  });

  test('redirect stream mode answers 302 to the archive source without proxying', async () => {
    const redirectApp = createApp({ catalogPath: catalogFixturePath, publicDir: PUBLIC_DIR, streamMode: 'redirect' });
    await new Promise((resolvePromise) => redirectApp.server.listen(0, '127.0.0.1', resolvePromise));
    const origin = `http://127.0.0.1:${redirectApp.server.address().port}`;
    try {
      const cookie = await openSession(origin);
      const res = await apiFetch('/api/v1/movies/Alpha_Adventure.1940/stream?source=0', { redirect: 'manual' }, origin, cookie);
      assert.equal(res.status, 302);
      assert.match(res.headers.get('location'), /^http:\/\/127\.0\.0\.1:\d+\//);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      await res.arrayBuffer();

      const head = await apiFetch('/api/v1/movies/Alpha_Adventure.1940/stream?source=0', { method: 'HEAD', redirect: 'manual' }, origin, cookie);
      assert.equal(head.status, 302);
    } finally {
      await new Promise((resolvePromise) => redirectApp.server.close(resolvePromise));
    }
  });

  test('subtitle upstream failure returns 502', async () => {
    // Build a tiny throwaway app whose only movie has a failing subtitle URL.
    const badCatalogPath = join(tempDir, 'bad-sub.json');
    const baseCatalog = buildCatalog(`http://127.0.0.1:${upstream.address().port}`);
    const movie = baseCatalog.movies[0];
    movie.subtitles = [{ fileName: 'x.srt', language: 'English', format: 'srt', url: `http://127.0.0.1:${upstream.address().port}/subtitle-fail.srt` }];
    baseCatalog.movies = [movie];
    await writeFile(badCatalogPath, JSON.stringify(baseCatalog));
    const throwaway = createApp({ catalogPath: badCatalogPath, publicDir: PUBLIC_DIR });
    await new Promise((resolvePromise) => throwaway.server.listen(0, '127.0.0.1', resolvePromise));
    const origin = `http://127.0.0.1:${throwaway.server.address().port}`;
    try {
      const cookie = await openSession(origin);
      const res = await apiFetch('/api/v1/movies/Alpha_Adventure.1940/subtitles/0.vtt', {}, origin, cookie);
      const body = await res.json();
      assert.equal(res.status, 502);
      assert.equal(body.code, 'UPSTREAM_UNAVAILABLE');
    } finally {
      await new Promise((resolvePromise) => throwaway.server.close(resolvePromise));
    }
  });
});

/* --------------------------------------------------------------------------
   API surface, docs and errors
   -------------------------------------------------------------------------- */

describe('API protection', () => {
  test('HTML shell issues an HttpOnly SameSite=Strict session cookie (Secure behind HTTPS)', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const raw = cookies.find((c) => c.startsWith('xso_session=')) || '';
    assert.ok(raw, 'session cookie issued');
    assert.match(raw, /; HttpOnly/);
    assert.match(raw, /; SameSite=Strict/);
    assert.match(raw, /; Path=\//);
    assert.ok(!/; Secure/.test(raw), 'no Secure flag on plain HTTP');
    assert.equal(cookies.length, 1, 'only the session cookie is set');
    await res.arrayBuffer();

    const https = await rawRequest('/', { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.match(String(https.headers['set-cookie']), /; Secure/);
    assert.equal(https.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
  });

  test('API refuses requests without the website session cookie', async () => {
    for (const path of ['/api', '/api/v1/health', '/api/v1/home', '/api/v1/movies', '/api/v1/movies/Alpha_Adventure.1940/stream?source=0', '/api/v1/movies/Alpha_Adventure.1940/poster']) {
      const res = await fetch(`${base}${path}`);
      const body = await res.json();
      assert.equal(res.status, 401, path);
      assert.equal(body.code, 'SESSION_REQUIRED', path);
      assert.equal(res.headers.get('access-control-allow-origin'), null, path);
      assert.equal(res.headers.get('cache-control'), 'no-store', path);
    }
  });

  test('API accepts the signed page token from the HTML shell without cookies', async () => {
    assert.ok(pageToken && pageToken.includes('.'), 'page token embedded in shell');
    const viaHeader = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': pageToken } });
    assert.equal(viaHeader.status, 200);
    assert.equal((await viaHeader.json()).name, 'XstreamOne API');
    const media = await fetch(`${base}/api/v1/movies/Alpha_Adventure.1940/poster?xso_token=${encodeURIComponent(pageToken)}`);
    assert.equal(media.status, 200);
    await media.arrayBuffer();
    const bad = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': `${pageToken}x` } });
    assert.equal(bad.status, 401);
    const cookieAsToken = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': sessionCookie.split('=')[1] } });
    assert.equal(cookieAsToken.status, 401, 'session cookie is not accepted as an API token');
  });

  test('page token works through header-stripping, host-rewriting proxies', async () => {
    // No Sec-Fetch-Site and a foreign Origin/Referer: a valid page token is
    // enough, because the proxy may have stripped or rewritten those headers.
    const res = await rawRequest('/api/v1/home', {
      headers: {
        Host: 'internal:4321',
        Referer: 'https://preview.example/',
        Origin: 'https://preview.example',
        'X-Xso-Token': pageToken,
      },
    });
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body.toString('utf8'));
    assert.ok(Array.isArray(body.featured));
  });

  test('page token does not bypass explicit cross-site fetch metadata', async () => {
    const res = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': pageToken, 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'CROSS_ORIGIN_BLOCKED');
  });

  test('serverless instances sharing SESSION_SECRET accept each other’s tokens and cookies', async () => {
    const a = createApp({ catalogPath: catalogFixturePath, publicDir: PUBLIC_DIR, sessionSecret: 'shared-test-secret' });
    const b = createApp({ catalogPath: catalogFixturePath, publicDir: PUBLIC_DIR, sessionSecret: 'shared-test-secret' });
    const c = createApp({ catalogPath: catalogFixturePath, publicDir: PUBLIC_DIR, sessionSecret: 'different-secret' });
    await Promise.all([a, b, c].map((x) => new Promise((r) => x.server.listen(0, '127.0.0.1', r))));
    const urls = [a, b, c].map((x) => `http://127.0.0.1:${x.server.address().port}`);
    try {
      const shell = await openPage(urls[0]);
      const viaToken = await fetch(`${urls[1]}/api/v1/health`, { headers: { 'X-Xso-Token': shell.token } });
      assert.equal(viaToken.status, 200);
      const viaCookie = await fetch(`${urls[1]}/api/v1/health`, { headers: { Cookie: shell.cookie } });
      assert.equal(viaCookie.status, 200);
      const foreign = await fetch(`${urls[2]}/api/v1/health`, { headers: { 'X-Xso-Token': shell.token, Cookie: shell.cookie } });
      assert.equal(foreign.status, 401);
    } finally {
      await Promise.all([a, b, c].map((x) => new Promise((r) => x.server.close(r))));
    }
  });

  test('forged or tampered session cookies are rejected', async () => {
    for (const cookie of ['xso_session=1.bad', 'xso_session=not-a-token', 'xso_session=.', `xso_session=${sessionCookie.split('=')[1]}x`]) {
      const res = await apiFetch('/api/v1/health', { headers: { Cookie: cookie } });
      assert.equal(res.status, 401, cookie);
      assert.equal((await res.json()).code, 'SESSION_REQUIRED', cookie);
    }
  });

  test('cross-site requests and foreign origins are blocked even with a valid session', async () => {
    const blocked = [
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { Origin: 'https://evil.example' },
      { Origin: 'null' },
      { Referer: 'https://evil.example/page' },
    ];
    for (const headers of blocked) {
      const res = await apiFetch('/api/v1/health', { headers });
      assert.equal(res.status, 403, JSON.stringify(headers));
      assert.equal((await res.json()).code, 'CROSS_ORIGIN_BLOCKED', JSON.stringify(headers));
    }
    const same = await apiFetch('/api/v1/health', { headers: { 'Sec-Fetch-Site': 'same-origin', Origin: base, Referer: `${base}/movies` } });
    assert.equal(same.status, 200);
    assert.equal((await same.json()).ok, true);
  });

  test('same-origin fetch metadata is trusted behind host-rewriting reverse proxies', async () => {
    // A preview proxy may forward Host: internal while the browser's Referer
    // and Origin carry the public hostname. Sec-Fetch-Site is authoritative.
    const res = await rawRequest('/api/v1/health', {
      headers: {
        Cookie: sessionCookie,
        Host: 'internal:4321',
        'Sec-Fetch-Site': 'same-origin',
        Origin: 'https://preview.example',
        Referer: 'https://preview.example/movies',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body.toString('utf8')).ok, true);
  });

  test('pages embedded in a cross-site iframe receive a SameSite=None; Secure session cookie', async () => {
    const res = await rawRequest('/', {
      headers: { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site', 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(res.status, 200);
    const cookie = String(res.headers['set-cookie']);
    assert.match(cookie, /^xso_session=/);
    assert.match(cookie, /; SameSite=None/);
    assert.match(cookie, /; Secure/);
    assert.match(cookie, /; HttpOnly/);
  });

  test('API exposes no CORS headers, supports only GET/HEAD and has no public spec', async () => {
    const health = await apiFetch('/api/v1/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('access-control-allow-origin'), null);
    assert.equal(health.headers.get('access-control-allow-methods'), null);
    assert.equal(health.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');

    const post = await apiFetch(`/api/v1/movies`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    assert.equal((await post.json()).code, 'METHOD_NOT_ALLOWED');

    const options = await apiFetch(`/api/v1/movies`, { method: 'OPTIONS' });
    assert.equal(options.status, 405);
    assert.equal(options.headers.get('access-control-allow-origin'), null);
    assert.equal((await options.json()).code, 'METHOD_NOT_ALLOWED');

    const spec = await getJson('/api/v1/openapi.json');
    assert.equal(spec.res.status, 404);
    assert.equal(spec.body.code, 'NOT_FOUND');
  });

  test('per-IP rate limiting returns 429 with Retry-After', async () => {
    const limited = createApp({ catalogPath: catalogFixturePath, publicDir: PUBLIC_DIR, rateLimits: { api: 2, media: 2 } });
    await new Promise((resolvePromise) => limited.server.listen(0, '127.0.0.1', resolvePromise));
    const origin = `http://127.0.0.1:${limited.server.address().port}`;
    try {
      const cookie = await openSession(origin);
      assert.equal((await apiFetch('/api/v1/health', {}, origin, cookie)).status, 200);
      assert.equal((await apiFetch('/api/v1/health', {}, origin, cookie)).status, 200);
      const third = await apiFetch('/api/v1/health', {}, origin, cookie);
      assert.equal(third.status, 429);
      assert.equal((await third.json()).code, 'RATE_LIMITED');
      assert.match(third.headers.get('retry-after'), /^\d+$/);
      // Media requests use a separate bucket, so they still work.
      assert.equal((await apiFetch('/api/v1/movies/Alpha_Adventure.1940/poster', {}, origin, cookie)).status, 200);
    } finally {
      await new Promise((resolvePromise) => limited.server.close(resolvePromise));
    }
  });
});

describe('API surface', () => {
  test('GET /api returns a private, minimal index', async () => {
    const { res, body } = await getJson('/api');
    assert.equal(res.status, 200);
    assert.deepEqual(body, { name: 'XstreamOne API', version: '1.0.0', private: true });
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('unknown API routes return JSON 404 and malformed ids return clean 400', async () => {
    const unknown = await getJson('/api/v1/nope');
    assert.equal(unknown.res.status, 404);
    assert.equal(unknown.body.code, 'NOT_FOUND');

    const res = await apiFetch(`/api/v1/movies/%E0%A4%A`);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'BAD_REQUEST');
  });

  test('JSON responses are gzip-compressed when accepted', async () => {
    const res = await new Promise((resolvePromise, reject) => {
      import('node:http').then(({ get }) => {
        const req = get(`${base}/api/v1/home`, { headers: { 'Accept-Encoding': 'gzip', Cookie: sessionCookie } }, (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => resolvePromise({ headers: r.headers, body: Buffer.concat(chunks) }));
        });
        req.on('error', reject);
      });
    });
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers.vary, 'Accept-Encoding');
    const decoded = JSON.parse(gunzipSync(res.body).toString('utf8'));
    assert.ok(Array.isArray(decoded.featured));
  });
});

/* --------------------------------------------------------------------------
   Static site & SPA fallback
   -------------------------------------------------------------------------- */

function rawRequest(path, extra = {}) {
  return new Promise((resolvePromise, reject) => {
    import('node:http').then(({ request }) => {
      const u = new URL(base);
      const req = request(
        { hostname: u.hostname, port: u.port, path, method: extra.method || 'GET', headers: extra.headers || {} },
        (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => resolvePromise({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }));
        },
      );
      req.on('error', reject);
      req.end();
    });
  });
}

describe('web app & static files', () => {
  test('serves index.html with security headers', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /frame-src 'self' https:\/\/vidsrc\.si/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('strict-transport-security'), null, 'no HSTS on plain HTTP');
    assert.match(String(res.headers.get('set-cookie')), /^xso_session=/);
    const html = await res.text();
    assert.match(html, /<title>XstreamOne/);
    assert.match(html, /<meta name="xso-token" content="\d+\.[A-Za-z0-9_-]+">/, 'page token embedded');
    assert.ok(!/\/docs|\/api\//.test(html), 'the public shell does not advertise the internal API');
    assert.match(html, /<title>XstreamOne/);
    assert.match(html, /id="app"/);
    assert.match(html, /src="\/app\.js"/);
    assert.ok(!/https?:\/\/(?!archive\.org)/.test(html.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '')), 'no unexpected third-party origins in the shell');
  });

  test('serves JS modules, CSS and fonts with correct MIME types', async () => {
    const checks = [
      ['/styles.css', /^text\/css/],
      ['/app.js', /^text\/javascript/],
      ['/core.js', /^text\/javascript/],
      ['/player.js', /^text\/javascript/],
      ['/favicon.svg', /^image\/svg\+xml/],
      ['/fonts/Anton-400.woff2', /^font\/woff2/],
      ['/fonts/Inter-var.woff2', /^font\/woff2/],
    ];
    for (const [path, type] of checks) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), type, path);
      assert.ok((await res.arrayBuffer()).byteLength > 100, `${path} is not empty`);
    }
  });

  test('SPA routes fall back to index.html while missing assets 404', async () => {
    for (const path of ['/movies', '/movies?genre=Film%20Noir', '/movie/his_girl_friday', '/watch/his_girl_friday', '/watchlist', '/movie/unknown-id', '/movie/Night.Of.The.Living.Dead_1080p', '/watch/Night.Of.The.Living.Dead_1080p']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /^text\/html/, path);
      assert.match(await res.text(), /id="app"/, path);
    }
    const missingAsset = await fetch(`${base}/nope.js`);
    assert.equal(missingAsset.status, 404);
    const missingCss = await fetch(`${base}/styles/nope.css`);
    assert.equal(missingCss.status, 404);
  });

  test('blocks path traversal outside the public directory', async () => {
    for (const path of ['/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/..%2fserver%2fapp.mjs']) {
      const res = await rawRequest(path);
      assert.ok([403, 404].includes(res.status), `${path} → ${res.status}`);
      assert.ok(!res.body.toString('utf8').includes('"xstreamone"'), 'package.json is not leaked');
      assert.ok(!res.body.toString('utf8').includes('createApp'), 'server source is not leaked');
    }
  });

  test('HTML and JS are gzip-compressed in transit', async () => {
    const res = await rawRequest('/', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    const html = gunzipSync(res.body).toString('utf8');
    assert.match(html, /XstreamOne/);

    const js = await rawRequest('/app.js', { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(js.headers['content-encoding'], 'gzip');
    assert.match(gunzipSync(js.body).toString('utf8'), /renderHome/);
  });

  test('HEAD requests return headers without a body', async () => {
    const res = await fetch(`${base}/`, { method: 'HEAD' });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    assert.equal((await res.arrayBuffer()).byteLength, 0);
  });
});

/* --------------------------------------------------------------------------
   Vercel Function entrypoint
   -------------------------------------------------------------------------- */

describe('Vercel Function entrypoint', () => {
  test('serves the tokenised shell, gated API and redirect-mode streams', async () => {
    const { default: vercelHandler } = await import('../api/index.mjs');
    const srv = createServer((req, res) => {
      vercelHandler(req, res).catch(() => {
        res.statusCode = 500;
        res.end('error');
      });
    });
    await new Promise((resolvePromise) => srv.listen(0, '127.0.0.1', resolvePromise));
    const origin = `http://127.0.0.1:${srv.address().port}`;
    try {
      const root = await fetch(`${origin}/`);
      const html = await root.text();
      assert.equal(root.status, 200);
      assert.match(root.headers.get('content-type'), /^text\/html/);
      assert.match(html, /id="app"/);
      const tokenMatch = /<meta name="xso-token" content="([^"]+)">/.exec(html);
      assert.ok(tokenMatch, 'page token embedded in the Vercel shell');
      assert.equal(root.headers.get('content-security-policy'), null, 'vercel.json supplies security headers in production');
      assert.match(String(root.headers.get('set-cookie')), /^xso_session=/);

      const noAuth = await fetch(`${origin}/api/v1/health`);
      assert.equal(noAuth.status, 401);
      const health = await fetch(`${origin}/api/v1/health`, { headers: { 'X-Xso-Token': tokenMatch[1] } });
      assert.equal(health.status, 200);
      assert.equal((await health.json()).name, 'XstreamOne API');

      for (const path of ['/movies', '/movie/his_girl_friday', '/watch/his_girl_friday', '/docs']) {
        const page = await fetch(`${origin}${path}`);
        assert.equal(page.status, 200, path);
        assert.match(await page.text(), /<meta name="xso-token"/, path);
      }

      const stream = await fetch(`${origin}/api/v1/movies/his_girl_friday/stream?source=0&xso_token=${encodeURIComponent(tokenMatch[1])}`, { redirect: 'manual' });
      assert.equal(stream.status, 302);
      assert.match(stream.headers.get('location'), /^https:\/\/archive\.org\/download\//);
      assert.equal((await stream.arrayBuffer()).byteLength, 0);

      // Rewrite-destination fallback: /api/index.mjs behaves like /api (gated).
      const rewritten = await fetch(`${origin}/api/index.mjs?probe=1`);
      assert.equal(rewritten.status, 401);
    } finally {
      await new Promise((resolvePromise) => srv.close(resolvePromise));
    }
  });
});

/* --------------------------------------------------------------------------
   Source repositories (NetMirror, Phisher Repo, Mega Repository)
   -------------------------------------------------------------------------- */

const REPOS_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(200, 3),
]);

const NETMIRROR_MANIFEST = {
  name: 'NetMirror',
  description: 'Netflix, Prime Video and Disney+ Hotstar content in multiple languages.',
  manifestVersion: 1,
  pluginLists: ['https://mock-repos.example/netmirror-plugins.json'],
};
const PHISHER_MANIFEST = {
  name: 'Phisher Repo',
  description: 'Phisher Repository',
  manifestVersion: 1,
  pluginLists: ['https://mock-repos.example/phisher-plugins.json'],
};
const MEGA_MANIFEST = {
  name: 'Mega repository',
  description: 'Add all repositories easily.',
  manifestVersion: 1,
  pluginLists: ['https://mock-repos.example/mega-plugins.json'],
};

const NETMIRROR_PROVIDERS = [
  {
    url: 'https://mock-repos.example/Netmirror.cs3',
    status: 1,
    version: 47,
    name: 'Netmirror',
    internalName: 'Netmirror',
    authors: ['Sushan64'],
    description: 'Netflix, PrimeVideo, Disney+ Hotstar Contents in Multiple Languages',
    language: 'hi',
    tvTypes: ['Movie', 'TvSeries'],
    iconUrl: 'https://mock-repos.example/icon.png',
    repositoryUrl: 'https://github.com/Sushan64/NetMirror-Extension',
    apiVersion: 1,
    fileSize: 55746,
  },
  {
    url: 'https://mock-repos.example/PrimeMirror.cs3',
    status: 1,
    version: 12,
    name: 'PrimeMirror',
    internalName: 'PrimeMirror',
    authors: [],
    description: 'Prime Video titles in English',
    language: 'en',
    tvTypes: ['Movie', 'TvSeries'],
    repositoryUrl: 'https://github.com/Sushan64/NetMirror-Extension',
    apiVersion: 1,
    fileSize: 20480,
  },
];

const PHISHER_PROVIDERS = [
  {
    url: 'https://mock-repos.example/AnimePahe.cs3',
    status: 1,
    version: 31,
    name: 'AnimePahe',
    internalName: 'AnimePahe',
    authors: ['Phisher98'],
    description: 'Anime streams from AnimePahe',
    language: 'en',
    tvTypes: ['Movie', 'Anime', 'TvSeries'],
    iconUrl: 'https://mock-repos.example/icon.png',
    repositoryUrl: 'https://github.com/phisher98/cloudstream-extensions-phisher',
    apiVersion: 1,
    fileSize: 90000,
  },
  {
    url: 'https://mock-repos.example/Goojara.cs3',
    status: 1,
    version: 18,
    name: 'Goojara',
    internalName: 'Goojara',
    authors: ['Phisher98'],
    description: 'Movies and TV series',
    language: 'en',
    tvTypes: ['Movie', 'TvSeries'],
    repositoryUrl: 'https://github.com/phisher98/cloudstream-extensions-phisher',
    apiVersion: 1,
    fileSize: 40000,
  },
  {
    url: 'https://mock-repos.example/Cinefreak.cs3',
    status: 2,
    version: 9,
    name: 'Cinefreak',
    internalName: 'Cinefreak',
    authors: ['Hexated', 'Phisher98'],
    description: 'Hindi movies',
    language: 'hi',
    tvTypes: ['Movie'],
    repositoryUrl: 'https://github.com/phisher98/cloudstream-extensions-phisher',
    apiVersion: 1,
    fileSize: 30000,
  },
];

const MEGA_PROVIDERS = [
  {
    url: 'https://mock-repos.example/MegaProvider.cs3',
    status: 1,
    version: 2,
    name: 'MegaProvider',
    internalName: 'MegaProvider',
    authors: [],
    description: 'This plugin adds all repositories each time the app is opened.',
    language: 'en',
    tvTypes: ['All'],
    repositoryUrl: 'https://github.com/self-similarity/MegaRepo',
    apiVersion: 1,
    fileSize: 6929,
  },
];

function reposJson(body) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function reposMockFetch(input) {
  const url = String(input && input.url ? input.url : input);
  if (url === 'https://raw.githubusercontent.com/Sushan64/NetMirror-Extension/refs/heads/builds/Netflix.json') return Promise.resolve(reposJson(NETMIRROR_MANIFEST));
  if (url === 'https://raw.githubusercontent.com/phisher98/cloudstream-extensions-phisher/refs/heads/builds/repo.json') return Promise.resolve(reposJson(PHISHER_MANIFEST));
  if (url === 'https://raw.githubusercontent.com/self-similarity/MegaRepo/builds/repo.json') return Promise.resolve(reposJson(MEGA_MANIFEST));
  if (url === 'https://mock-repos.example/netmirror-plugins.json') return Promise.resolve(reposJson(NETMIRROR_PROVIDERS));
  if (url === 'https://mock-repos.example/phisher-plugins.json') return Promise.resolve(reposJson(PHISHER_PROVIDERS));
  if (url === 'https://mock-repos.example/mega-plugins.json') return Promise.resolve(reposJson(MEGA_PROVIDERS));
  if (url === 'https://mock-repos.example/icon.png') {
    return Promise.resolve(new Response(REPOS_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } }));
  }
  return Promise.resolve(new Response('not found', { status: 404 }));
}

describe('source repositories API', () => {
  let reposServer;
  let reposBase;
  let reposCookie;

  function reposGet(path, init = {}, cookie = reposCookie) {
    return apiFetch(path, init, reposBase, cookie);
  }

  before(async () => {
    const created = createApp({
      catalogPath: catalogFixturePath,
      publicDir: PUBLIC_DIR,
      fetchImpl: reposMockFetch,
      reposFetchImpl: reposMockFetch,
      reposTtlMs: 60 * 60 * 1000,
    });
    reposServer = created.server;
    await new Promise((resolvePromise) => reposServer.listen(0, '127.0.0.1', resolvePromise));
    reposBase = `http://127.0.0.1:${reposServer.address().port}`;
    const shell = await openPage(reposBase);
    reposCookie = shell.cookie;
  });

  after(async () => {
    await new Promise((resolvePromise) => reposServer.close(resolvePromise));
  });

  test('GET /api/v1/repos lists the three integrated repositories', async () => {
    const res = await reposGet('/api/v1/repos');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.repos.length, 3);
    assert.deepEqual(body.repos.map((r) => r.key).sort(), ['mega', 'netmirror', 'phisher']);
    assert.equal(body.providers, 6);
    const phisher = body.repos.find((r) => r.key === 'phisher');
    assert.equal(phisher.name, 'Phisher Repo');
    assert.equal(phisher.providerCount, 3);
    assert.ok(phisher.languages.some((l) => l.code === 'en' && l.label === 'English'));
    assert.ok(phisher.types.includes('Anime'));
  });

  test('GET /api/v1/repos/providers filters by query, repo, language, type and status', async () => {
    const all = await (await reposGet('/api/v1/repos/providers')).json();
    assert.equal(all.total, 6);
    assert.equal(all.items.length, 6);

    const anime = await (await reposGet('/api/v1/repos/providers?q=anime')).json();
    assert.equal(anime.total, 1);
    assert.equal(anime.items[0].internalName, 'AnimePahe');

    const byRepo = await (await reposGet('/api/v1/repos/providers?repo=phisher')).json();
    assert.equal(byRepo.total, 3);

    const hindi = await (await reposGet('/api/v1/repos/providers?lang=hi')).json();
    assert.equal(hindi.total, 2);

    const byType = await (await reposGet('/api/v1/repos/providers?type=anime')).json();
    assert.equal(byType.total, 1);

    const byStatus = await (await reposGet('/api/v1/repos/providers?status=2')).json();
    assert.equal(byStatus.total, 1);
    assert.equal(byStatus.items[0].internalName, 'Cinefreak');

    const paged = await (await reposGet('/api/v1/repos/providers?limit=2')).json();
    assert.equal(paged.items.length, 2);
    assert.equal(paged.totalPages, 3);
    assert.equal(paged.hasMore, true);
  });

  test('GET /api/v1/repos/:key returns one repository, unknown keys 404', async () => {
    const res = await reposGet('/api/v1/repos/phisher');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.key, 'phisher');
    assert.equal(body.providers.length, 3);
    assert.ok(body.providers.every((p) => p.repo === 'phisher'));
    assert.ok(body.providers[0].statusLabel);
    assert.ok(body.providers[0].languageLabel);

    const missing = await reposGet('/api/v1/repos/nope');
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'REPO_NOT_FOUND');
  });

  test('GET /api/v1/home includes the repository summary', async () => {
    const { body } = await getJsonOn(reposBase, '/api/v1/home', reposCookie);
    assert.ok(Array.isArray(body.repos));
    assert.equal(body.repos.length, 3);
    assert.ok(body.featured.length > 0);
  });

  test('provider icons are proxied same-origin with an SVG fallback', async () => {
    const png = await reposGet('/api/v1/repos/icons/netmirror%3ANetmirror');
    assert.equal(png.status, 200);
    assert.match(png.headers.get('content-type'), /^image\/png/);
    assert.deepEqual(Buffer.from(await png.arrayBuffer()), REPOS_PNG);

    const svg = await reposGet('/api/v1/repos/icons/mega%3AMegaProvider');
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(Buffer.from(await svg.arrayBuffer()).toString('utf8'), /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);

    const missing = await reposGet('/api/v1/repos/icons/phisher%3ANope');
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'PROVIDER_NOT_FOUND');
  });

  test('repository routes stay behind the same-origin session gate', async () => {
    const res = await reposGet('/api/v1/repos', {}, '');
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, 'SESSION_REQUIRED');
  });
});

async function getJsonOn(origin, path, cookie) {
  const res = await apiFetch(path, {}, origin, cookie);
  const body = await res.json();
  return { res, body };
}

/* --------------------------------------------------------------------------
   NetMirror content API (real movies fetched server-side)
   -------------------------------------------------------------------------- */

const NM_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);
const NM_TS = Buffer.from([0x47, 0x40, 0x11, 0x11, 0x00, 0x42, 0xf0, 0x25, 0x00, 0x01, 0xc1, 0x00]);

const NM_MASTER_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080',
  '1080.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1280x720',
  'https://mock-cdn.example/hls/720.m3u8',
  '',
].join('\n');

// fMP4 variant: URI attribute on EXT-X-MAP comes before plain segment lines.
const NM_FMP4_VARIANT = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:10',
  '#EXT-X-MAP:URI="init.mp4"',
  '#EXTINF:10.0,',
  'seg1.m4s',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const NM_VARIANT_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:10',
  '#EXTINF:10.0,',
  'seg1.ts',
  '#EXTINF:10.0,',
  'seg2.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const NM_SUBTITLE_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:10',
  '#EXTINF:10.0,',
  'en.vtt',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const NM_FMP4_INIT = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(20, 1)]);
const NM_FMP4_SEG = Buffer.concat([Buffer.from([0, 0, 0, 0x10]), Buffer.from('moof'), Buffer.alloc(32, 2)]);
const NM_VTT = Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nHello\n', 'utf8');
let nmVariantFetches = 0;

function nmPost(id) {
  if (id === '70000001') {
    return {
      title: 'Mock Hero',
      year: '2024',
      genre: 'Action, Drama',
      desc: 'A mocked movie.',
      runtime: '1h 52m',
      match: 'IMDb 8.1',
      type: 'm',
      cast: 'A Hero, B Villain',
      main_poster: 'https://mock-cdn.example/poster/h/------------------.jpg',
    };
  }
  if (id === '70000002') {
    return {
      title: 'Mock Series',
      year: '2025',
      genre: 'Drama',
      desc: 'A mocked series.',
      runtime: '45m',
      type: 't',
      main_poster: 'https://mock-cdn.example/poster/h/------------------.jpg',
      episodes: [{ id: '70000002e1', ep: 'E1', s: 'S1', t: 'Pilot', time: '45m' }],
      season: [{ id: '70000002s1', s: 'S1', selected: true }],
    };
  }
  return {
    title: `Mock Title ${id}`,
    year: '2024',
    genre: 'Action, Drama',
    desc: 'A mocked movie.',
    runtime: '1h 52m',
    match: 'IMDb 8.1',
    type: 'm',
    cast: 'A Hero, B Villain',
    main_poster: 'https://mock-cdn.example/poster/h/------------------.jpg',
  };
}

function sourcesMockFetch(input) {
  const url = String(input && input.url ? input.url : input);
  if (url.endsWith('/checknewtv.php')) {
    return Promise.resolve(reposJson({ token_hash: Buffer.from('https://mock-newtv.example').toString('base64') }));
  }
  if (url.includes('/newtv/main.php')) {
    return Promise.resolve(
      reposJson({
        post: [{ cate: 'Top Movies', ids: '70000001,70000002,70000003,70000004,70000005', row: 'h' }],
        imgcdn_v: 'https://mock-cdn.example/poster/v/------------------.jpg',
        img_referer: 'https://mock-referer.example',
      }),
    );
  }
  const postMatch = /\/newtv\/post\.php\?id=([^&]+)/.exec(url);
  if (postMatch) return Promise.resolve(reposJson(nmPost(decodeURIComponent(postMatch[1]))));
  const searchMatch = /\/newtv\/search\.php\?s=([^&]*)/.exec(url);
  if (searchMatch) {
    const q = decodeURIComponent(searchMatch[1]).toLowerCase();
    const results = q.includes('hero') ? [{ id: '70000001', t: 'Mock Hero' }] : [];
    return Promise.resolve(reposJson({ searchResult: results, imgcdn: 'https://mock-cdn.example/poster/h/------------------.jpg', img_referer: 'https://mock-referer.example' }));
  }
  const playerMatch = /\/newtv\/player\.php\?id=([^&]+)/.exec(url);
  if (playerMatch) {
    const id = decodeURIComponent(playerMatch[1]);
    return Promise.resolve(
      reposJson({ video_link: `https://mock-cdn.example/hls/${id}.m3u8`, referer: 'https://mock-referer.example', title: `Mock Title ${id}` }),
    );
  }
  if (url === 'https://mock-cdn.example/hls/subs/en.m3u8') {
    nmVariantFetches++;
    return Promise.resolve(new Response(NM_SUBTITLE_PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
  }
  if (url === 'https://mock-cdn.example/hls/1080.m3u8') {
    nmVariantFetches++;
    return Promise.resolve(new Response(NM_FMP4_VARIANT, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
  }
  if (url === 'https://mock-cdn.example/hls/720.m3u8') {
    nmVariantFetches++;
    return Promise.resolve(new Response(NM_VARIANT_PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
  }
  if (url === 'https://mock-cdn.example/hls/70000001.m3u8' || /^https:\/\/mock-cdn\.example\/hls\/\d+\.m3u8$/.test(url)) {
    return Promise.resolve(new Response(NM_MASTER_PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
  }
  if (url === 'https://mock-cdn.example/hls/init.mp4') {
    return Promise.resolve(new Response(NM_FMP4_INIT, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }));
  }
  if (url === 'https://mock-cdn.example/hls/seg1.m4s') {
    return Promise.resolve(new Response(NM_FMP4_SEG, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }));
  }
  if (url === 'https://mock-cdn.example/hls/subs/en.vtt') {
    return Promise.resolve(new Response(NM_VTT, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }));
  }
  if (/^https:\/\/mock-cdn\.example\/hls\/seg\d+\.ts$/.test(url)) {
    return Promise.resolve(new Response(NM_TS, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
  }
  if (url.startsWith('https://mock-cdn.example/poster/')) {
    return Promise.resolve(new Response(NM_JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
  }
  return Promise.resolve(new Response('not found', { status: 404 }));
}

describe('netmirror content API', () => {
  let nmServer;
  let nmBase;
  let nmCookie;
  let nmToken;

  function nmGet(path, init = {}, cookie = nmCookie) {
    return apiFetch(path, init, nmBase, cookie);
  }

  before(async () => {
    const created = createApp({
      catalogPath: catalogFixturePath,
      publicDir: PUBLIC_DIR,
      fetchImpl: sourcesMockFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
    });
    nmServer = created.server;
    await new Promise((resolvePromise) => nmServer.listen(0, '127.0.0.1', resolvePromise));
    nmBase = `http://127.0.0.1:${nmServer.address().port}`;
    const shell = await openPage(nmBase);
    nmCookie = shell.cookie;
    nmToken = shell.token;
  });

  after(async () => {
    await new Promise((resolvePromise) => nmServer.close(resolvePromise));
  });

  test('GET /api/v1/sources/netmirror/home returns normalised movies', async () => {
    const res = await nmGet('/api/v1/sources/netmirror/home?limit=4');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ott, 'nf');
    assert.equal(body.items.length, 4);
    const first = body.items[0];
    assert.equal(first.id, 'netmirror:nf:70000001');
    assert.equal(first.kind, 'movie');
    assert.equal(first.title, 'Mock Hero');
    assert.equal(first.runtime, 6720);
    assert.equal(first.rating, 8.1);
    assert.ok(first.poster.startsWith('https://mock-cdn.example/poster/'));
  });

  test('GET /api/v1/sources/netmirror/search needs q and returns matches', async () => {
    const missing = await nmGet('/api/v1/sources/netmirror/search');
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, 'MISSING_QUERY');

    const res = await nmGet('/api/v1/sources/netmirror/search?q=hero');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].title, 'Mock Hero');
  });

  test('GET /api/v1/movies/:id resolves netmirror ids into catalogue shape', async () => {
    const res = await nmGet('/api/v1/movies/netmirror%3Anf%3A70000002');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'netmirror:nf:70000002');
    assert.equal(body.kind, 'series');
    assert.ok(body.episodes.length >= 1);
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0].label, 'S1 E1 · Pilot');
    assert.equal(body.sources[0].streamUrl, '/api/v1/sources/netmirror/stream/70000002e1?ott=nf');
  });

  test('the stream route redirects to the same-origin HLS playlist', async () => {
    const res = await nmGet('/api/v1/sources/netmirror/stream/70000001', { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/api/v1/sources/netmirror/hls/70000001?ott=nf');
  });

  test('the stream route and playlist propagate the page token for media elements', async () => {
    const tokenQuery = encodeURIComponent(nmToken);
    const redirect = await apiFetch(
      `/api/v1/sources/netmirror/stream/70000001?xso_token=${tokenQuery}`,
      { redirect: 'manual' },
      nmBase,
      '',
    );
    assert.equal(redirect.status, 302);
    const location = redirect.headers.get('location');
    assert.match(location, /^\/api\/v1\/sources\/netmirror\/hls\/70000001\?ott=nf&xso_token=/);

    const master = await apiFetch(
      `/api/v1/sources/netmirror/hls/70000001?xso_token=${tokenQuery}`,
      {},
      nmBase,
      '',
    );
    assert.equal(master.status, 200);
    const masterText = await master.text();
    assert.match(masterText, /hls\/70000001\?ott=nf&u=0&xso_token=/);

    const variant = await apiFetch(
      `/api/v1/sources/netmirror/hls/70000001?ott=nf&u=1&xso_token=${tokenQuery}`,
      {},
      nmBase,
      '',
    );
    assert.equal(variant.status, 200);
    const variantText = await variant.text();
    assert.match(variantText, /hls-seg\/70000001\?ott=nf&u=1&s=0&xso_token=/);
  });

  test('the HLS master playlist rewrites attributes and relative URIs to slots', async () => {
    const res = await nmGet('/api/v1/sources/netmirror/hls/70000001');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/vnd\.apple\.mpegurl/);
    const text = await res.text();
    assert.match(text, /^#EXTM3U/);
    assert.match(text, /URI="\/api\/v1\/sources\/netmirror\/hls\/70000001\?ott=nf&u=0"/);
    assert.match(text, /^\/api\/v1\/sources\/netmirror\/hls\/70000001\?ott=nf&u=1$/m);
    assert.match(text, /^\/api\/v1\/sources\/netmirror\/hls\/70000001\?ott=nf&u=2$/m);
    assert.ok(!text.includes('mock-cdn.example'), 'no upstream hosts leak into the playlist');
    assert.ok(!text.includes('1080.m3u8'), 'relative variant names are resolved and rewritten');
  });

  test('HLS variant playlists rewrite EXT-X-MAP attributes and segment lines', async () => {
    const fmp4 = await nmGet('/api/v1/sources/netmirror/hls/70000001?ott=nf&u=1');
    assert.equal(fmp4.status, 200);
    const fmp4Text = await fmp4.text();
    assert.match(fmp4Text, /URI="\/api\/v1\/sources\/netmirror\/hls-seg\/70000001\?ott=nf&u=1&s=0"/);
    assert.match(fmp4Text, /^\/api\/v1\/sources\/netmirror\/hls-seg\/70000001\?ott=nf&u=1&s=1$/m);
    assert.ok(!fmp4Text.includes('init.mp4'));
    assert.ok(!fmp4Text.includes('seg1.m4s'));

    const subtitle = await nmGet('/api/v1/sources/netmirror/hls/70000001?ott=nf&u=0');
    assert.equal(subtitle.status, 200);
    assert.match(await subtitle.text(), /hls-seg\/70000001\?ott=nf&u=0&s=0/);
  });

  test('HLS segments proxy through and sniff MPEG-TS content type', async () => {
    const res = await nmGet('/api/v1/sources/netmirror/hls-seg/70000001?u=2&s=0');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp2t');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.slice(0, 2)], [0x47, 0x40]);
  });

  test('HLS segments sniff fMP4 init/media and WebVTT subtitle payloads', async () => {
    const init = await nmGet('/api/v1/sources/netmirror/hls-seg/70000001?u=1&s=0');
    assert.equal(init.status, 200);
    assert.equal(init.headers.get('content-type'), 'video/mp4');
    assert.equal(Buffer.from(await init.arrayBuffer()).subarray(4, 8).toString('ascii'), 'ftyp');

    const seg = await nmGet('/api/v1/sources/netmirror/hls-seg/70000001?u=1&s=1');
    assert.equal(seg.status, 200);
    assert.equal(seg.headers.get('content-type'), 'video/mp4');

    const vtt = await nmGet('/api/v1/sources/netmirror/hls-seg/70000001?u=0&s=0');
    assert.equal(vtt.status, 200);
    assert.equal(vtt.headers.get('content-type'), 'text/vtt; charset=utf-8');
    assert.match(await vtt.text(), /^WEBVTT/);
  });

  test('HLS variant playlists are cached across segment requests', async () => {
    const before = nmVariantFetches;
    const first = await nmGet('/api/v1/sources/netmirror/hls-seg/70000003?u=2&s=0');
    assert.equal(first.status, 200);
    const afterFirst = nmVariantFetches;
    assert.equal(afterFirst, before + 1, 'first segment request loads the variant playlist once');

    const second = await nmGet('/api/v1/sources/netmirror/hls-seg/70000003?u=2&s=1');
    assert.equal(second.status, 200);
    assert.equal(nmVariantFetches, afterFirst, 'subsequent segments reuse the cached variant playlist');
  });

  test('netmirror posters proxy through the movie poster route', async () => {
    const res = await nmGet('/api/v1/movies/netmirror%3Anf%3A70000001/poster');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/jpeg/);
  });
});

/* --------------------------------------------------------------------------
   Phisher Repo (AniPm + YTS) and Mega Repository content API
   -------------------------------------------------------------------------- */

const PHISHER_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(340, 5)]);
const YTS_HASH_1080 = 'a'.repeat(40);
const YTS_HASH_2160 = 'b'.repeat(40);

const ANIPM_EPISODES = [
  {
    number: 1,
    title: 'Enter Naruto',
    thumbnail: '/api/anime/art/still/1/1',
    sub: true,
    dub: true,
    runtimeSeconds: 1380,
    aired: '2002-10-03',
    routeId: 'naruto-1',
  },
  {
    number: 2,
    title: 'The Shadow Clone',
    thumbnail: '',
    sub: true,
    dub: false,
    runtimeSeconds: 1380,
    aired: '2002-10-10',
    routeId: 'naruto-2',
  },
];

const ANIPM_ITEMS = [
  {
    id: 958,
    source: 'settlar',
    slug: 'naruto-eybxz',
    title: 'Naruto',
    native: 'ナルト',
    poster: '/api/anime/cover?key=naruto',
    banner: '/api/anime/cover?key=naruto-banner',
    year: 2002,
    score: 8.4,
    rating: 'PG-13',
    duration: 24,
    status: 'Finished',
    type: 'TV',
    genres: ['Action', 'Adventure'],
    studios: ['Pierrot'],
    episodeCount: 2,
    synopsis: 'A ninja story.',
  },
  {
    id: 42,
    source: 'settlar',
    slug: 'mock-anime-movie',
    title: 'Mock Anime Movie',
    poster: '/api/anime/cover?key=movie',
    banner: null,
    year: 2024,
    score: 7.9,
    rating: 'PG',
    duration: 98,
    status: 'Finished',
    type: 'Movie',
    genres: ['Drama'],
    studios: ['Mock Studio'],
    episodeCount: 1,
    synopsis: 'A movie.',
  },
];

const YTS_MOVIES = [
  {
    id: 59301,
    title: 'From the Ashes',
    title_long: 'From the Ashes (2027)',
    year: 2027,
    rating: 6.4,
    runtime: 110,
    genres: ['Action', 'Thriller'],
    summary: 'Ash story.',
    large_cover_image: 'https://image.mock-yts.example/ashes.jpg',
    background_image: 'https://image.mock-yts.example/ashes-bg.jpg',
    url: 'https://yts.pw/movies/from-the-ashes-2027',
    torrents: [
      { url: 'https://yts.pw/torrent/ashes-1080.torrent', hash: YTS_HASH_1080, quality: '1080p', type: 'web', size_bytes: 2_000_000_000 },
      { url: 'https://yts.pw/torrent/ashes-2160.torrent', hash: YTS_HASH_2160, quality: '2160p', type: 'bluray', size_bytes: 5_000_000_000 },
    ],
  },
  {
    id: 59302,
    title: 'Second Mock',
    title_long: 'Second Mock (2025)',
    year: 2025,
    rating: 7.1,
    runtime: 95,
    genres: ['Comedy'],
    summary: 'Second story.',
    large_cover_image: 'https://image.mock-yts.example/second.jpg',
    background_image: 'https://image.mock-yts.example/second-bg.jpg',
    url: 'https://yts.pw/movies/second-mock-2025',
    torrents: [
      { url: 'https://yts.pw/torrent/second-720.torrent', hash: 'c'.repeat(40), quality: '720p', type: 'web', size_bytes: 900_000_000 },
    ],
  },
];

function phisherJson(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

function phisherMockFetch(input) {
  const url = String(input && input.url ? input.url : input);

  // AniPm images
  if (url.startsWith('https://ani.pm/api/anime/cover') || url.startsWith('https://image.mock-yts.example/')) {
    return Promise.resolve(new Response(PHISHER_JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
  }

  // AniPm API
  if (url.startsWith('https://ani.pm/api/anime/browse')) {
    return Promise.resolve(phisherJson({ items: ANIPM_ITEMS, page: 1, lastPage: 1, total: ANIPM_ITEMS.length }));
  }
  if (url.startsWith('https://ani.pm/api/anime/search')) {
    const q = (new URL(url).searchParams.get('q') || '').toLowerCase();
    const items = ANIPM_ITEMS.filter((it) => it.title.toLowerCase().includes(q));
    return Promise.resolve(phisherJson({ items }));
  }
  const seriesMatch = /^https:\/\/ani\.pm\/api\/anime\/series\/(\d+)\?routes=e4$/.exec(url);
  if (seriesMatch) {
    const id = Number(seriesMatch[1]);
    if (id === 958) return Promise.resolve(phisherJson({ ...ANIPM_ITEMS[0], episodes: ANIPM_EPISODES }));
    if (id === 42) return Promise.resolve(phisherJson({ ...ANIPM_ITEMS[1], episodes: [] }));
    return Promise.resolve(phisherJson({ error: 'not found' }, 404));
  }
  const bootMatch = /^https:\/\/ani\.pm\/api\/anime\/playback-bootstrap\/settlar\/(\d+)\?ep=(\d+)&lang=(sub|dub)&backup=1$/.exec(url);
  if (bootMatch) {
    const id = bootMatch[1];
    if (id === '958') {
      return Promise.resolve(phisherJson({ settlarSelection: 'sel-958', core: { title: 'Naruto' } }));
    }
    if (id === '42') {
      return Promise.resolve(phisherJson({ settlarSelection: '', backupEmbed: { url: 'https://embed.settlar.io/backup?x=1' } }));
    }
    return Promise.resolve(phisherJson({ settlarSelection: '' }));
  }
  if (url.startsWith('https://ani.pm/api/anime/settlar/session')) {
    const sp = new URL(url).searchParams;
    if (sp.get('selection') === 'sel-958') {
      return Promise.resolve(
        phisherJson({ embedUrl: 'https://embed.settlar.io/embed/v1?t=abc', expiresAt: 1999999999999, provider: 'settlar' }),
      );
    }
    return Promise.resolve(phisherJson({ error: 'bad selection' }, 404));
  }

  // YTS API
  if (url.startsWith('https://yts.bz/api/v2/list_movies.json')) {
    const sp = new URL(url).searchParams;
    const q = sp.get('query_term');
    const limit = Number(sp.get('limit') || 20);
    let movies = YTS_MOVIES;
    if (q) movies = movies.filter((m) => m.title.toLowerCase().includes(q.toLowerCase()));
    return Promise.resolve(
      phisherJson({
        status: 'ok',
        data: { movie_count: movies.length, limit, page_number: 1, movies: movies.slice(0, limit) },
      }),
    );
  }
  const detailsMatch = /^https:\/\/yts\.bz\/api\/v2\/movie_details\.json\?movie_id=(\d+)&with_images=true&with_cast=true$/.exec(url);
  if (detailsMatch) {
    const movie = YTS_MOVIES.find((m) => String(m.id) === detailsMatch[1]);
    if (!movie) return Promise.resolve(phisherJson({ status: 'error', data: { movie: null } }, 404));
    return Promise.resolve(phisherJson({ status: 'ok', data: { movie } }));
  }

  return Promise.resolve(new Response('not found', { status: 404 }));
}

describe('phisher and mega content API', () => {
  let phServer;
  let phBase;
  let phCookie;

  function phGet(path, init = {}, cookie = phCookie) {
    return apiFetch(path, init, phBase, cookie);
  }

  before(async () => {
    const created = createApp({
      catalogPath: catalogFixturePath,
      publicDir: PUBLIC_DIR,
      fetchImpl: phisherMockFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
      phisherFetchImpl: phisherMockFetch,
    });
    phServer = created.server;
    await new Promise((resolvePromise) => phServer.listen(0, '127.0.0.1', resolvePromise));
    phBase = `http://127.0.0.1:${phServer.address().port}`;
    const shell = await openPage(phBase);
    phCookie = shell.cookie;
  });

  after(async () => {
    await new Promise((resolvePromise) => phServer.close(resolvePromise));
  });

  test('Phisher routes stay behind the same-origin session gate', async () => {
    const res = await phGet('/api/v1/sources/phisher/home', {}, '');
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, 'SESSION_REQUIRED');
  });

  test('GET /api/v1/sources/phisher/providers lists the wired providers', async () => {
    const res = await phGet('/api/v1/sources/phisher/providers');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.providers.map((p) => p.key), ['anipm', 'yts']);
  });

  test('GET /api/v1/sources/phisher/home returns per-provider sections', async () => {
    const res = await phGet('/api/v1/sources/phisher/home?limit=4');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.repo, 'phisher');
    assert.deepEqual(body.sections.map((s) => s.key), ['anipm', 'yts']);
    assert.equal(body.sections[0].items[0].id, 'phisher:anipm:958');
    assert.equal(body.sections[1].items[0].id, 'phisher:yts:59301');
    assert.equal(body.items.length, 4);
    assert.deepEqual(body.items.slice(0, 2).map((i) => i.provider), ['anipm', 'yts']);
    const movie = body.sections[0].items.find((i) => i.id === 'phisher:anipm:42');
    assert.equal(movie.kind, 'movie');

    const bad = await phGet('/api/v1/sources/phisher/home?provider=nope');
    assert.equal(bad.status, 400);
  });

  test('GET /api/v1/sources/phisher/search fans out across providers', async () => {
    const missing = await phGet('/api/v1/sources/phisher/search');
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, 'MISSING_QUERY');

    const anime = await phGet('/api/v1/sources/phisher/search?q=naruto');
    assert.equal(anime.status, 200);
    const animeBody = await anime.json();
    assert.equal(animeBody.items.length, 1);
    assert.equal(animeBody.items[0].id, 'phisher:anipm:958');

    const movie = await phGet('/api/v1/sources/phisher/search?q=ashes');
    assert.equal(movie.status, 200);
    const movieBody = await movie.json();
    assert.equal(movieBody.items.length, 1);
    assert.equal(movieBody.items[0].id, 'phisher:yts:59301');
    assert.equal(movieBody.items[0].runtime, 6600);
  });

  test('AniPm movie detail expands episodes into embed sources', async () => {
    const res = await phGet('/api/v1/sources/phisher/movie/anipm/958');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'phisher:anipm:958');
    assert.equal(body.kind, 'series');
    assert.equal(body.episodes.length, 2);
    assert.deepEqual(
      body.sources.map((s) => s.label),
      ['EP 1 · SUB', 'EP 1 · DUB', 'EP 2 · SUB'],
    );
    assert.equal(body.sources[0].playMode, 'embed');
    assert.equal(body.sources[0].streamUrl, '/api/v1/sources/phisher/stream/anipm/958?ep=1&lang=sub');
    assert.equal(body.sources[1].streamUrl, '/api/v1/sources/phisher/stream/anipm/958?ep=1&lang=dub');

    const movie = await phGet('/api/v1/sources/phisher/movie/anipm/42');
    assert.equal(movie.status, 200);
    const movieBody = await movie.json();
    assert.equal(movieBody.kind, 'movie');
    assert.deepEqual(movieBody.sources.map((s) => s.label), ['Movie · SUB']);
  });

  test('YTS movie detail expands torrents into external sources sorted by quality', async () => {
    const res = await phGet('/api/v1/sources/phisher/movie/yts/59301');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'phisher:yts:59301');
    assert.equal(body.kind, 'movie');
    assert.deepEqual(body.sources.map((s) => s.label), ['2160p bluray', '1080p web']);
    assert.equal(body.sources[0].playMode, 'external');
    assert.ok(body.sources[0].streamUrl.startsWith('/api/v1/sources/phisher/stream/yts/59301?hash='));
    assert.equal(body.sources[0].height, 2160);
  });

  test('AniPm stream resolves the Settlar embed session', async () => {
    const res = await phGet('/api/v1/sources/phisher/stream/anipm/958?ep=1&lang=sub');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    const body = await res.json();
    assert.deepEqual(body, {
      ok: true,
      type: 'embed',
      provider: 'anipm',
      url: 'https://embed.settlar.io/embed/v1?t=abc',
      expiresAt: 1999999999999,
      episode: 1,
      lang: 'sub',
      title: 'Naruto',
    });
  });

  test('AniPm stream falls back to backupEmbed when no selection is returned', async () => {
    const res = await phGet('/api/v1/sources/phisher/stream/anipm/42');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.type, 'embed');
    assert.equal(body.url, 'https://embed.settlar.io/backup?x=1');
    assert.equal(body.episode, 1);
    assert.equal(body.lang, 'sub');
  });

  test('AniPm stream fails closed on an unknown series id', async () => {
    const res = await phGet('/api/v1/sources/phisher/stream/anipm/999');
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, 'SOURCE_UNAVAILABLE');
  });

  test('YTS stream builds a magnet link from the torrent hash', async () => {
    const res = await phGet(`/api/v1/sources/phisher/stream/yts/59301?hash=${YTS_HASH_1080}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.type, 'magnet');
    assert.equal(body.provider, 'yts');
    assert.ok(body.url.startsWith(`magnet:?xt=urn:btih:${YTS_HASH_1080.toUpperCase()}`));
    assert.equal(body.torrentUrl, 'https://yts.pw/torrent/ashes-1080.torrent');
    assert.equal(body.quality, '1080p');
    assert.equal(body.size, 2_000_000_000);

    const badHash = await phGet('/api/v1/sources/phisher/stream/yts/59301?hash=nothex');
    assert.equal(badHash.status, 502);
    const wrongHash = await phGet(`/api/v1/sources/phisher/stream/yts/59301?hash=${'f'.repeat(40)}`);
    assert.equal(wrongHash.status, 502);
  });

  test('GET /api/v1/movies/:id resolves phisher ids into catalogue shape', async () => {
    const anime = await phGet('/api/v1/movies/phisher%3Aanipm%3A958');
    assert.equal(anime.status, 200);
    const animeBody = await anime.json();
    assert.equal(animeBody.id, 'phisher:anipm:958');
    assert.equal(animeBody.provider, 'anipm');
    assert.equal(animeBody.providerLabel, 'AniPm');
    assert.equal(animeBody.playMode, 'embed');
    assert.ok(animeBody.poster.startsWith('/api/v1/sources/image?u='));
    assert.equal(animeBody.sources.length, 3);
    assert.equal(animeBody.sources[0].playMode, 'embed');

    const yts = await phGet('/api/v1/movies/phisher%3Ayts%3A59301');
    assert.equal(yts.status, 200);
    const ytsBody = await yts.json();
    assert.equal(ytsBody.id, 'phisher:yts:59301');
    assert.equal(ytsBody.provider, 'yts');
    assert.equal(ytsBody.playMode, 'external');
    assert.equal(ytsBody.sources[0].label, '2160p bluray');
    assert.ok(ytsBody.backdrop.startsWith('/api/v1/sources/image?u='));

    const unknown = await phGet('/api/v1/movies/phisher%3Aanipm%3A999');
    assert.equal(unknown.status, 502);
  });

  test('phisher posters proxy through the movie poster route', async () => {
    const res = await phGet('/api/v1/movies/phisher%3Aanipm%3A958/poster');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/jpeg/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf[0], 0xff);
    assert.equal(buf[1], 0xd8);
  });

  test('Mega Repository aggregates every NetMirror OTT section and both Phisher providers', async () => {
    const res = await phGet('/api/v1/sources/mega/home?limit=6');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.repo, 'mega');
    assert.deepEqual(body.sections.map((s) => s.key), [
      'netmirror-nf',
      'netmirror-pv',
      'netmirror-hs',
      'phisher-anipm',
      'phisher-yts',
    ]);
    assert.equal(body.items.length, 6);
    assert.deepEqual(
      body.items.slice(0, 5).map((i) => i.repo),
      ['netmirror', 'netmirror', 'netmirror', 'phisher', 'phisher'],
    );
    assert.deepEqual(
      body.items.slice(0, 3).map((i) => i.id),
      ['netmirror:nf:70000001', 'netmirror:pv:70000001', 'netmirror:hs:70000001'],
    );
    assert.equal(body.items[3].id, 'phisher:anipm:958');
    assert.equal(body.items[4].id, 'phisher:yts:59301');
    assert.equal(body.items[5].id, 'netmirror:nf:70000002');
  });

  test('Mega Repository search merges every NetMirror OTT and Phisher matches', async () => {
    const missing = await phGet('/api/v1/sources/mega/search');
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, 'MISSING_QUERY');

    const hero = await phGet('/api/v1/sources/mega/search?q=hero');
    assert.equal(hero.status, 200);
    const heroBody = await hero.json();
    assert.deepEqual(
      heroBody.items.map((i) => i.id),
      ['netmirror:nf:70000001', 'netmirror:pv:70000001', 'netmirror:hs:70000001'],
    );

    const ashes = await phGet('/api/v1/sources/mega/search?q=ashes');
    assert.equal(ashes.status, 200);
    const ashesBody = await ashes.json();
    assert.ok(ashesBody.items.some((i) => i.id === 'phisher:yts:59301'));
  });

  test('Mega Repository movie route resolves both source families', async () => {
    const nm = await phGet('/api/v1/sources/mega/movie/netmirror%3Anf%3A70000001');
    assert.equal(nm.status, 200);
    const nmBody = await nm.json();
    assert.equal(nmBody.id, 'netmirror:nf:70000001');
    assert.equal(nmBody.sources[0].streamUrl, '/api/v1/sources/netmirror/stream/70000001?ott=nf');

    const ph = await phGet('/api/v1/sources/mega/movie/phisher%3Aanipm%3A958');
    assert.equal(ph.status, 200);
    const phBody = await ph.json();
    assert.equal(phBody.id, 'phisher:anipm:958');
    assert.equal(phBody.playMode, 'embed');

    const missing = await phGet('/api/v1/sources/mega/movie/bogus');
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, 'SOURCE_NOT_FOUND');
  });

  /* ---------------- Unified catalogue ---------------- */

  test('Unified catalogue stays behind the same-origin session gate', async () => {
    const list = await phGet('/api/v1/catalog', {}, '');
    assert.equal(list.status, 401);
    assert.equal((await list.json()).code, 'SESSION_REQUIRED');
    const meta = await phGet('/api/v1/catalog/meta', {}, '');
    assert.equal(meta.status, 401);
    const random = await phGet('/api/v1/catalog/random', {}, '');
    assert.equal(random.status, 401);
  });

  test('Unified home merges archive, every NetMirror OTT and both Phisher providers', async () => {
    const res = await phGet('/api/v1/catalog?limit=24');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 25);
    assert.equal(body.sort, 'popular');
    assert.equal(body.hasMore, true);
    assert.deepEqual(
      body.sources.map((s) => [s.key, s.count]),
      [
        ['archive', 6],
        ['netmirror-nf', 5],
        ['netmirror-pv', 5],
        ['netmirror-hs', 5],
        ['phisher-anipm', 2],
        ['phisher-yts', 2],
      ],
    );
    assert.deepEqual(
      body.items.slice(0, 6).map((i) => i.id),
      [
        'beta-noir',
        'netmirror:nf:70000001',
        'netmirror:pv:70000001',
        'netmirror:hs:70000001',
        'phisher:anipm:958',
        'phisher:yts:59301',
      ],
    );
    const netmirror = body.items.find((i) => i.id === 'netmirror:nf:70000001');
    assert.equal(netmirror.source, 'netmirror');
    assert.equal(netmirror.sourceLabel, 'NetMirror · Netflix');
    assert.equal(netmirror.kind, 'movie');
    assert.equal(netmirror.poster, '/api/v1/movies/netmirror%3Anf%3A70000001/poster');
    assert.ok(netmirror.synopsis.length > 0);
    assert.equal('_score' in netmirror, false, 'internal score never leaves the server');
    const anipm = body.items.find((i) => i.id === 'phisher:anipm:958');
    assert.equal(anipm.sourceLabel, 'AniPm');
    assert.equal(anipm.kind, 'series');
    const yts = body.items.find((i) => i.id === 'phisher:yts:59301');
    assert.equal(yts.sourceLabel, 'YTS');
    const archive = body.items.find((i) => i.source === 'archive');
    assert.equal(archive.sourceLabel, 'Internet Archive');
    assert.ok(body.items.every((i) => !('_score' in i)));
  });

  test('Unified catalogue paginates the merged pool', async () => {
    const page2 = await phGet('/api/v1/catalog?limit=10&page=2');
    assert.equal(page2.status, 200);
    const body = await page2.json();
    assert.equal(body.total, 25);
    assert.equal(body.totalPages, 3);
    assert.equal(body.items.length, 10);
    assert.equal(body.hasMore, true);

    const page3 = await phGet('/api/v1/catalog?limit=10&page=3');
    const last = await page3.json();
    assert.equal(last.items.length, 5);
    assert.equal(last.hasMore, false);

    const allIds = [...body.items, ...last.items].map((i) => i.id);
    assert.equal(new Set([...body.items.map((i) => i.id), ...last.items.map((i) => i.id)]).size, allIds.length);
  });

  test('Unified search fans out over archive, NetMirror and Phisher', async () => {
    const hero = await phGet('/api/v1/catalog?q=hero');
    assert.equal(hero.status, 200);
    const heroBody = await hero.json();
    assert.equal(heroBody.sort, 'relevance');
    assert.equal(heroBody.total, 3);
    assert.deepEqual(
      heroBody.items.map((i) => i.id),
      ['netmirror:nf:70000001', 'netmirror:pv:70000001', 'netmirror:hs:70000001'],
    );

    const ashes = await phGet('/api/v1/catalog?q=ashes');
    const ashesBody = await ashes.json();
    assert.deepEqual(ashesBody.items.map((i) => i.id), ['phisher:yts:59301']);

    const mock = await phGet('/api/v1/catalog?q=mock');
    const mockBody = await mock.json();
    assert.deepEqual(
      mockBody.items.map((i) => i.id).sort(),
      ['phisher:anipm:42', 'phisher:yts:59302'],
    );

    const anime = await phGet('/api/v1/catalog?q=naruto');
    const animeBody = await anime.json();
    assert.deepEqual(animeBody.items.map((i) => i.id), ['phisher:anipm:958']);

    const noir = await phGet('/api/v1/catalog?q=noir');
    const noirBody = await noir.json();
    assert.deepEqual(
      noirBody.items.map((i) => i.id).sort(),
      ['Gamma_Short', 'beta-noir'],
    );
    assert.ok(noirBody.items.every((i) => i.source === 'archive'));

    const none = await phGet('/api/v1/catalog?q=zzzznothing');
    const noneBody = await none.json();
    assert.equal(noneBody.total, 0);
    assert.deepEqual(noneBody.items, []);
  });

  test('Unified catalogue filters across every source', async () => {
    const genre = await phGet('/api/v1/catalog?genre=Film%20Noir&limit=60');
    assert.equal(genre.status, 200);
    const genreBody = await genre.json();
    assert.equal(genreBody.total, 2);
    assert.ok(genreBody.items.every((i) => i.genres.includes('Film Noir')));

    const year = await phGet('/api/v1/catalog?year=2024&limit=60');
    const yearBody = await year.json();
    assert.equal(yearBody.total, 13);
    assert.ok(yearBody.items.every((i) => i.year === 2024));

    const rating = await phGet('/api/v1/catalog?minRating=8&limit=60');
    const ratingBody = await rating.json();
    assert.equal(ratingBody.total, 13);
    assert.ok(ratingBody.items.every((i) => i.rating >= 8));

    const runtime = await phGet('/api/v1/catalog?maxRuntime=600&limit=60');
    const runtimeBody = await runtime.json();
    assert.deepEqual(
      runtimeBody.items.map((i) => i.id).sort(),
      ['Delta Cartoon', 'Gamma_Short'],
    );

    const combined = await phGet('/api/v1/catalog?genre=Drama&year=2025&limit=60');
    const combinedBody = await combined.json();
    assert.deepEqual(
      combinedBody.items.map((i) => i.id),
      ['netmirror:nf:70000002', 'netmirror:pv:70000002', 'netmirror:hs:70000002'],
    );
  });

  test('Unified catalogue sorts the merged pool explicitly', async () => {
    const title = await (await phGet('/api/v1/catalog?sort=title&limit=60')).json();
    assert.equal(title.sort, 'title');
    assert.equal(title.total, 25);
    assert.equal(title.items[0].id, 'Alpha_Adventure.1940');
    assert.equal(title.items[0].title, 'Alpha Adventure');
    const titles = title.items.map((i) => i.title);
    assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));

    const newest = await (await phGet('/api/v1/catalog?sort=newest&limit=60')).json();
    assert.equal(newest.items[0].id, 'phisher:yts:59301');
    assert.equal(newest.items[0].year, 2027);

    const oldest = await (await phGet('/api/v1/catalog?sort=oldest&limit=60')).json();
    assert.equal(oldest.items[0].id, 'Epsilon Silent');
    assert.equal(oldest.items[0].year, 1920);

    const rating = await (await phGet('/api/v1/catalog?sort=rating&limit=60')).json();
    assert.equal(rating.items[0].id, 'phisher:anipm:958');
    assert.ok(rating.items.every((i, idx, arr) => idx === 0 || (arr[idx - 1].rating ?? 0) >= (i.rating ?? 0)));

    const runtime = await (await phGet('/api/v1/catalog?sort=runtime&limit=60')).json();
    assert.equal(runtime.items[0].id, 'Delta Cartoon');
    assert.ok(runtime.items.every((i, idx, arr) => idx === 0 || (arr[idx - 1].runtime || 0) <= (i.runtime || 0)));

    const random = await (await phGet('/api/v1/catalog?sort=random&limit=60')).json();
    assert.equal(random.sort, 'random');
    assert.equal(random.total, 25);
    assert.equal(new Set(random.items.map((i) => i.id)).size, 25);

    const fallback = await (await phGet('/api/v1/catalog?sort=bogus&limit=5')).json();
    assert.equal(fallback.sort, 'popular');
    assert.equal(fallback.items.length, 5);
  });

  test('Unified catalogue meta spans the whole merged pool', async () => {
    const res = await phGet('/api/v1/catalog/meta');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, 25);
    assert.deepEqual(
      body.sources.map((s) => [s.key, s.live, s.count]),
      [
        ['archive', false, 6],
        ['netmirror-nf', true, 5],
        ['netmirror-pv', true, 5],
        ['netmirror-hs', true, 5],
        ['phisher-anipm', true, 2],
        ['phisher-yts', true, 2],
      ],
    );
    const genreNames = body.genres.map((g) => g.name);
    for (const name of ['Action', 'Drama', 'Film Noir', 'Animation', 'Adventure']) {
      assert.ok(genreNames.includes(name), `genre ${name} present`);
    }
    const years = body.years.map((y) => y.year);
    for (const y of [2027, 2025, 2024, 2008, 1952, 1920]) {
      assert.ok(years.includes(y), `year ${y} present`);
    }
    assert.equal(body.genres.reduce((sum, g) => sum + g.count, 0) > 0, true);
  });

  test('Unified random returns one public item from any source', async () => {
    const res = await phGet('/api/v1/catalog/random');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    const body = await res.json();
    assert.ok(typeof body.id === 'string' && body.id.length > 0);
    assert.ok(['archive', 'netmirror', 'phisher'].includes(body.source));
    assert.equal('_score' in body, false);
  });
});

/* --------------------------------------------------------------------------
   YoMovies adapter + routes (mocked yomovies2.lat / ymdl.store / moviesdl)
   -------------------------------------------------------------------------- */

const YM_POSTER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 9)]);
const YM_HOME_HTML = `<!doctype html><html><body>
<article class="y-card"><a href="/movie/download-king-2026-hindi-hd-480p-720p-1080p" class="y-poster"><img src="/img/t/kinghash.jpg?w=342&amp;v=2" alt="King poster"/><span class="y-q">WEB-DL</span></a><a href="/movie/download-king-2026-hindi-hd-480p-720p-1080p" class="y-title">Download <!-- -->King<!-- --> (<!-- -->2026<!-- -->) <!-- -->Hindi<!-- --> 480P | 720P | 1080P</a></article>
<article class="y-card"><a href="/movie/download-matrix-2021-english-hdrip-480p-720p" class="y-poster"><img src="/img/t/matrixhash.jpg" alt="Matrix poster"/><span class="y-q">HDRip</span></a><a href="/movie/download-matrix-2021-english-hdrip-480p-720p" class="y-title">Download <!-- -->The Matrix<!-- --> (<!-- -->2021<!-- -->) <!-- -->English<!-- --> 480P | 720P</a></article>
</body></html>`;

const YM_KING_HTML = `<!doctype html><html><head>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'Movie',
  name: 'King',
  image: 'https://image.tmdb.org/t/p/w500/kinghash.jpg',
  description: 'Watch & download King (2026) Hindi on YoMovies.',
  dateCreated: '2026-12-24',
  genre: ['Action', 'Thriller'],
  duration: 'PT6H15M',
  director: { '@type': 'Person', name: 'Siddharth Anand' },
  actor: [{ '@type': 'Person', name: 'Shah Rukh Khan' }],
  inLanguage: 'Hindi',
})}</script></head><body>
<h1>Download King (2026) Hindi 480P | 720P | 1080P</h1>
<ul class="y-info">
<li><b>Release Year:</b> <span>2026</span></li>
<li><b>Language:</b> <span>Hindi</span></li>
<li><b>Quality:</b> <span>480P, 720P, 1080P</span></li>
<li><b>Size:</b> <span>3.64 GB</span></li>
<li><b>Format:</b> <span>MKV</span></li>
</ul>
<div class="y-dlrow"><span class="y-dlq">HD · WEB-DL [39 MB]</span><a href="https://ymdl.store/download/download-king-2026-hindi-hd-480p-720p-1080p?v=1" class="y-dlbtn">Download</a></div>
<div class="y-dlrow"><span class="y-dlq">720P · WEB-DL [3.64 GB]</span><a href="https://ymdl.store/download/download-king-2026-hindi-hd-480p-720p-1080p?v=0" class="y-dlbtn">Download</a></div>
</body></html>`;

const YM_YMDL_HTML = `<!doctype html><html><body><a href="https://ymdl.store/go/tok-king-0" class="btn">Download</a></body></html>`;

const YM_KGF_SLUG = 'download-kgf-chapter-1-2018-hindi-dubbed-web-dl-480p-720p-1080p';
const YM_KGF_HTML = `<!doctype html><html><head>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'Movie',
  name: 'KGF Chapter 1',
  image: 'https://image.tmdb.org/t/p/w500/kgfhash.jpg',
  description: 'Download KGF Chapter 1 (2018) Hindi Dubbed full movie on YoMovies.',
  dateCreated: '2018-12-21',
  genre: ['Action', 'Crime', 'Drama'],
  duration: 'PT2H36M',
  director: { '@type': 'Person', name: 'Prashanth Neel' },
  actor: [{ '@type': 'Person', name: 'Yash' }],
  inLanguage: 'Hindi',
})}</script></head><body>
<h1>Download KGF Chapter 1 (2018) Hindi Dubbed 480P | 720P | 1080P</h1>
<ul class="y-info">
<li><b>Release Year:</b> <span>2018</span></li>
<li><b>Language:</b> <span>Hindi</span></li>
<li><b>Quality:</b> <span>480P, 720P, 1080P</span></li>
</ul>
<p class="y-empty">No download links available yet. Request this movie.</p>
</body></html>`;

const YM_IMDB_KGF_URL = 'https://v2.sg.media-imdb.com/suggestion/k/kgf%20chapter%201.json';
const YM_IMDB_KGF_JSON = JSON.stringify({
  d: [
    { id: 'tt7838252', l: 'K.G.F: Chapter 1', y: 2018, qid: 'movie' },
    { id: 'tt10698680', l: 'K.G.F: Chapter 2', y: 2022, qid: 'movie' },
  ],
});

const YM_SIGNED_URL = 'https://dl1.moviesdl.site/dl/king-2026/king-2026-720p.mp4?md5=mockmd5&expires=1893456000';

function yomoviesMockFetch(input, init = {}) {
  const url = String(input && input.url ? input.url : input);
  const method = String((init && init.method) || 'GET').toUpperCase();

  if (url === 'https://yomovies.exchange/' || url === 'https://yomovies.marketing/') {
    return Promise.resolve(new Response('origin down', { status: 521 }));
  }
  if (url === 'https://yomovies2.lat/') {
    return Promise.resolve(new Response(YM_HOME_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url.startsWith('https://yomovies2.lat/?q=')) {
    const q = (new URL(url).searchParams.get('q') || '').toLowerCase();
    const html = q.includes('king') ? YM_HOME_HTML : (q.includes('matrix') ? YM_HOME_HTML.split('<article').slice(2).map((p) => `<article${p}`).join('') : '<html><body></body></html>');
    return Promise.resolve(new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === 'https://yomovies2.lat/movie/download-king-2026-hindi-hd-480p-720p-1080p') {
    return Promise.resolve(new Response(YM_KING_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === `https://yomovies2.lat/movie/${YM_KGF_SLUG}`) {
    return Promise.resolve(new Response(YM_KGF_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === YM_IMDB_KGF_URL) {
    return Promise.resolve(new Response(YM_IMDB_KGF_JSON, { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  if (url.startsWith('https://ymdl.store/download/')) {
    return Promise.resolve(new Response(YM_YMDL_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === 'https://ymdl.store/go/tok-king-0') {
    return Promise.resolve(new Response('', { status: 302, headers: { Location: 'https://go.moviesdl.site/d/king-2026/king-2026-720p.mp4' } }));
  }
  if (url === 'https://go.moviesdl.site/d/king-2026/king-2026-720p.mp4') {
    return Promise.resolve(new Response('', { status: 302, headers: { Location: YM_SIGNED_URL } }));
  }
  if (url === YM_SIGNED_URL) {
    const range = (init && init.headers && (init.headers.Range || init.headers.range)) || '';
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    if (m) {
      const start = Number(m[1]);
      const end = Math.min(VIDEO.length - 1, Number(m[2]));
      const chunk = VIDEO.subarray(start, end + 1);
      return Promise.resolve(new Response(method === 'HEAD' ? null : chunk, {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${start}-${end}/${VIDEO.length}`,
          'Accept-Ranges': 'bytes',
        },
      }));
    }
    return Promise.resolve(new Response(VIDEO, {
      status: 200,
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(VIDEO.length) },
    }));
  }
  if (url.startsWith('https://image.tmdb.org/t/p/w500/')) {
    return Promise.resolve(new Response(YM_POSTER, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
  }
  return Promise.resolve(new Response('not found', { status: 404 }));
}

describe('yomovies content API', () => {
  let ymServer;
  let ymBase;
  let ymCookie;

  function ymGet(path, init = {}, cookie = ymCookie) {
    return apiFetch(path, init, ymBase, cookie);
  }

  before(async () => {
    const created = createApp({
      catalogPath: catalogFixturePath,
      publicDir: PUBLIC_DIR,
      fetchImpl: yomoviesMockFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
      phisherFetchImpl: phisherMockFetch,
      yomoviesFetchImpl: yomoviesMockFetch,
    });
    ymServer = created.server;
    await new Promise((resolvePromise) => ymServer.listen(0, '127.0.0.1', resolvePromise));
    ymBase = `http://127.0.0.1:${ymServer.address().port}`;
    const shell = await openPage(ymBase);
    ymCookie = shell.cookie;
  });

  after(async () => {
    await new Promise((resolvePromise) => ymServer.close(resolvePromise));
  });

  test('YoMovies routes stay behind the same-origin session gate', async () => {
    const res = await ymGet('/api/v1/sources/yomovies/home', {}, '');
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, 'SESSION_REQUIRED');
    const stream = await ymGet('/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0', {}, '');
    assert.equal(stream.status, 401);
  });

  test('GET /api/v1/sources/yomovies/home parses cards and falls back past dead aliases', async () => {
    const res = await ymGet('/api/v1/sources/yomovies/home?limit=10');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.provider, 'yomovies');
    assert.equal(body.items.length, 2);
    const first = body.items[0];
    assert.equal(first.id, 'yomovies:download-king-2026-hindi-hd-480p-720p-1080p');
    assert.equal(first.title, 'King');
    assert.equal(first.year, 2026);
    assert.equal(first.qualityLabel, 'WEB-DL');
    assert.equal(first.poster, 'https://image.tmdb.org/t/p/w500/kinghash.jpg');
    const second = body.items[1];
    assert.equal(second.title, 'The Matrix');
    assert.equal(second.year, 2021);
  });

  test('GET /api/v1/sources/yomovies/search filters the query', async () => {
    const res = await ymGet('/api/v1/sources/yomovies/search?q=matrix');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.q, 'matrix');
    assert.deepEqual(body.items.map((i) => i.title), ['The Matrix']);
    const missing = await ymGet('/api/v1/sources/yomovies/search');
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, 'MISSING_QUERY');
  });

  test('GET /api/v1/sources/yomovies/movie/:slug returns parsed detail and ranked variants', async () => {
    const res = await ymGet('/api/v1/sources/yomovies/movie/download-king-2026-hindi-hd-480p-720p-1080p');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.title, 'King');
    assert.equal(body.year, 2026);
    assert.equal(body.runtime, 22500); // PT6H15M = 375 min = 22500 s
    assert.deepEqual(body.genres, ['Action', 'Thriller']);
    assert.equal(body.director, 'Siddharth Anand');
    assert.equal(body.language, 'Hindi');
    assert.equal(body.variants.length, 2);
    assert.deepEqual(body.variants.map((v) => v.v), [0, 1]);
    assert.deepEqual(body.variants.map((v) => v.label), ['720P · WEB-DL · 3.64 GB', 'HD · WEB-DL · 39 MB']);
    assert.equal(body.variants[0].height, 720);
    assert.equal(body.variants[1].height, 0);
    assert.equal(body.sources.length, 2);
    assert.equal(body.sources[0].streamUrl, '/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0');
    const bad = await ymGet('/api/v1/sources/yomovies/movie/Bad%20Slug');
    assert.equal(bad.status, 400);
  });

  test('GET /api/v1/movies/yomovies:<slug> shapes a playable movie and poster', async () => {
    const res = await ymGet('/api/v1/movies/yomovies%3Adownload-king-2026-hindi-hd-480p-720p-1080p');
    assert.equal(res.status, 200);
    const movie = await res.json();
    assert.equal(movie.id, 'yomovies:download-king-2026-hindi-hd-480p-720p-1080p');
    assert.equal(movie.provider, 'yomovies');
    assert.equal(movie.sourceCount, 2);
    assert.equal(movie.sources[0].height, 720);
    assert.equal('playMode' in movie.sources[0], false);
    assert.match(movie.poster, /^\/api\/v1\/sources\/image\?u=/);

    const poster = await ymGet('/api/v1/movies/yomovies%3Adownload-king-2026-hindi-hd-480p-720p-1080p/poster');
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await poster.arrayBuffer()), YM_POSTER);

    const missing = await ymGet('/api/v1/movies/yomovies%3Aunknown-slug');
    assert.equal(missing.status, 502);
    assert.equal((await missing.json()).code, 'SOURCE_UNAVAILABLE');
  });

  test('Linkless YoMovies title gets a playable iframe fallback from IMDb matching', async () => {
    const res = await ymGet(`/api/v1/sources/yomovies/movie/${YM_KGF_SLUG}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.title, 'KGF Chapter 1');
    assert.equal(body.year, 2018);
    assert.equal(body.runtime, 9360); // PT2H36M = 156 min = 9360 s
    assert.equal(body.variants.length, 0);
    assert.equal(body.sources.length, 1);
    const fallback = body.sources[0];
    assert.equal(fallback.label, 'Backup player');
    assert.equal(fallback.playMode, 'iframe');
    assert.equal(fallback.provider, 'vidsrc');
    assert.equal(fallback.height, 0);
    assert.equal(fallback.streamUrl, 'https://vidsrc.si/embed/movie/tt7838252');

    const shaped = await ymGet(`/api/v1/movies/yomovies%3A${YM_KGF_SLUG}`);
    assert.equal(shaped.status, 200);
    const movie = await shaped.json();
    assert.equal(movie.runtime, 9360);
    assert.equal(movie.sourceCount, 1);
    assert.equal(movie.sources[0].playMode, 'iframe');
    assert.equal(movie.sources[0].streamUrl, 'https://vidsrc.si/embed/movie/tt7838252');
  });

  test('GET /api/v1/sources/yomovies/stream/:slug proxies Range bytes from the signed CDN URL', async () => {
    const res = await ymGet('/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0', {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.equal(res.headers.get('content-range'), `bytes 0-1023/${VIDEO.length}`);
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(body.length, 1024);
    assert.deepEqual(body, VIDEO.subarray(0, 1024));

    const head = await ymGet('/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'video/mp4');
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  });

  test('Redirect stream mode answers 302 to the signed moviesdl URL', async () => {
    const created = createApp({
      catalogPath: catalogFixturePath,
      publicDir: PUBLIC_DIR,
      fetchImpl: yomoviesMockFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
      phisherFetchImpl: phisherMockFetch,
      yomoviesFetchImpl: yomoviesMockFetch,
      streamMode: 'redirect',
    });
    const redirectServer = created.server;
    await new Promise((resolvePromise) => redirectServer.listen(0, '127.0.0.1', resolvePromise));
    const redirectBase = `http://127.0.0.1:${redirectServer.address().port}`;
    try {
      const shell = await openPage(redirectBase);
      const res = await apiFetch(
        '/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0',
        { redirect: 'manual' },
        redirectBase,
        shell.cookie,
      );
      assert.equal(res.status, 302);
      assert.equal(res.headers.get('location'), YM_SIGNED_URL);
    } finally {
      await new Promise((resolvePromise) => redirectServer.close(resolvePromise));
    }
  });

  test('YoMovies appears in the unified catalogue and Mega Repository sections', async () => {
    const catalog = await ymGet('/api/v1/catalog?limit=40');
    assert.equal(catalog.status, 200);
    const body = await catalog.json();
    const yomovies = body.items.filter((i) => i.source === 'yomovies');
    assert.equal(yomovies.length, 2);
    assert.equal(yomovies[0].sourceLabel, 'YoMovies');
    assert.equal(body.sources.some((s) => s.key === 'yomovies' && s.count === 2), true);

    const meta = await (await ymGet('/api/v1/catalog/meta')).json();
    assert.equal(meta.sources.some((s) => s.key === 'yomovies' && s.label === 'YoMovies' && s.live === true), true);

    const search = await (await ymGet('/api/v1/catalog?q=king')).json();
    assert.ok(search.items.some((i) => i.id === 'yomovies:download-king-2026-hindi-hd-480p-720p-1080p'));

    const mega = await (await ymGet('/api/v1/sources/mega/home?limit=6')).json();
    assert.equal(mega.sections.some((s) => s.key === 'yomovies' && s.items.length === 2), true);

    const detail = await ymGet('/api/v1/sources/mega/movie/yomovies%3Adownload-king-2026-hindi-hd-480p-720p-1080p');
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).sourceCount, 2);
  });
});

describe('netmirror relay fallback', () => {
  test('falls back to r.jina.ai when direct NewTV requests return 403 HTML', async () => {
    const { createSources } = await import('../server/sources.mjs');
    const calls = [];
    const relayJson = JSON.stringify({
      post: [{ cate: 'Top Movies', ids: '70000001', row: 'h' }],
      imgcdn_v: 'https://mock-cdn.example/poster/v/------------------.jpg',
      img_referer: 'https://mock-referer.example',
    });
    const mockFetch = (input) => {
      const url = String(input && input.url ? input.url : input);
      calls.push(url);
      if (url.endsWith('/checknewtv.php')) {
        return Promise.resolve(new Response(JSON.stringify({ token_hash: Buffer.from('https://mock-newtv.example').toString('base64') }), { status: 200 }));
      }
      if (url.startsWith('https://mock-newtv.example/')) {
        return Promise.resolve(new Response('<!doctype html><title>Page Not Found</title>', { status: 403, headers: { 'Content-Type': 'text/html' } }));
      }
      if (url === 'https://r.jina.ai/https://mock-newtv.example/newtv/main.php') {
        return Promise.resolve(new Response(`Title: \n\nURL Source: https://mock-newtv.example/newtv/main.php\n\nMarkdown Content:\n${relayJson}`, { status: 200 }));
      }
      if (url === 'https://r.jina.ai/https://mock-newtv.example/newtv/post.php?id=70000001') {
        const post = JSON.stringify({ title: 'Mock Hero', year: '2024', genre: 'Action, Drama', desc: 'A mocked movie.', runtime: '1h 52m', type: 'm' });
        return Promise.resolve(new Response(`Title: \n\nURL Source: https://mock-newtv.example/newtv/post.php?id=70000001\n\nMarkdown Content:\n${post}`, { status: 200 }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };
    const sources = createSources({ fetchImpl: mockFetch });
    const home = await sources.home({ ott: 'nf', limit: 8 });
    assert.equal(home.items.length, 1);
    assert.equal(home.items[0].id, 'netmirror:nf:70000001');
    assert.ok(calls.some((u) => u === 'https://r.jina.ai/https://mock-newtv.example/newtv/main.php'));
  });
});

describe('netmirror client master relay', () => {
  const enc = (url) => Buffer.from(url, 'utf8').toString('base64url');
  const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",URI="https://s88.nm-cdn30.top/files/82811466/a/0/0.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=1280x720\nhttps://s01.freecdn4.top/files/220884/720p/720p.m3u8?in=x\n';
  const VARIANT = '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\n2560_000.jpg\n';
  const VARIANT_URL = 'https://s01.freecdn4.top/files/220884/720p/720p.m3u8?in=x';
  const AUDIO_URL = 'https://s88.nm-cdn30.top/files/82811466/a/0/0.m3u8';
  const SEG_URL = 'https://s01.freecdn4.top/files/220884/720p/2560_000.jpg';
  const VTT_URL = 'https://subscdn.top/subs/82811466/en.vtt';
  const TS = Uint8Array.from([0x47, 0x40, 0x11, 0x10, 0x00, 0x42, 0xf0, 0x25]);

  function relayMock(input) {
    const url = String(input && input.url ? input.url : input);
    if (url.endsWith('/checknewtv.php')) {
      return Promise.resolve(new Response(JSON.stringify({ token_hash: Buffer.from('https://mock-newtv.example').toString('base64') }), { status: 200 }));
    }
    if (url.startsWith('https://mock-newtv.example/newtv/player.php?id=82811466')) {
      return Promise.resolve(new Response(JSON.stringify({
        video_link: 'https://tv.imgcdn.kim/newtv/hls/nf/82811466.m3u8',
        referer: 'https://net90.cc',
        title: 'Mock HLS',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    if (url === 'https://tv.imgcdn.kim/newtv/hls/nf/82811466.m3u8') {
      return Promise.resolve(new Response(MASTER, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
    }
    if (url === VARIANT_URL) {
      return Promise.resolve(new Response(VARIANT, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
    }
    if (url === AUDIO_URL) {
      return Promise.resolve(new Response('#EXTM3U\n#EXTINF:5.0,\n1376_000.js\n', { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
    }
    if (url === 'https://subscdn.top/subs/82811466/en.m3u8') {
      return Promise.resolve(new Response('#EXTM3U\n#EXTINF:99999.0,\nen.vtt\n', { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
    }
    if (url === SEG_URL) {
      return Promise.resolve(new Response(TS, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
    }
    if (url === VTT_URL) {
      return Promise.resolve(new Response('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n', { status: 200, headers: { 'Content-Type': 'text/vtt' } }));
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  }

  test('rewrites master URIs to hls-url and variant URIs to seg-url with the page token', async () => {
    const { createSources } = await import('../server/sources.mjs');
    const sources = createSources({ fetchImpl: relayMock });
    const master = await sources.hlsRemotePlaylist(enc('https://tv.imgcdn.kim/newtv/hls/nf/82811466.m3u8'), 'tok+1');
    assert.ok(master.includes(`URI="/api/v1/sources/netmirror/hls-url/${enc(AUDIO_URL)}?xso_token=tok%2B1"`));
    assert.ok(master.includes(`/api/v1/sources/netmirror/hls-url/${enc(VARIANT_URL)}?xso_token=tok%2B1`));
    assert.ok(!master.includes('freecdn4.top'));
    const variant = await sources.hlsRemotePlaylist(enc(VARIANT_URL), 'tok');
    assert.ok(variant.includes(`/api/v1/sources/netmirror/seg-url/${enc(SEG_URL)}?xso_token=tok`));
    assert.ok(!variant.includes('2560_000.jpg'));
    const audio = await sources.hlsRemotePlaylist(enc(AUDIO_URL));
    assert.ok(audio.includes(`/api/v1/sources/netmirror/seg-url/${enc('https://s88.nm-cdn30.top/files/82811466/a/0/1376_000.js')}`));
    const sub = await sources.hlsRemotePlaylist(enc('https://subscdn.top/subs/82811466/en.m3u8'));
    assert.ok(sub.includes(`/api/v1/sources/netmirror/seg-url/${enc(VTT_URL)}`));

    const seg = await sources.hlsRemoteSegment(enc(SEG_URL));
    assert.equal(seg.type, 'video/mp2t');
    assert.deepEqual([...seg.buf.subarray(0, 4)], [...TS.subarray(0, 4)]);
    const vtt = await sources.hlsRemoteSegment(enc(VTT_URL));
    assert.equal(vtt.type, 'text/vtt; charset=utf-8');

    await assert.rejects(sources.hlsRemotePlaylist(enc('https://evil.example/x.m3u8')), /not allowed/);
    await assert.rejects(sources.hlsRemotePlaylist('bad!ref'), /Invalid/);
    await assert.rejects(sources.hlsRemoteSegment(enc('http://s01.freecdn4.top/x.jpg')), /not allowed/);
  });

  test('bootstrap and url-keyed routes serve playlists and segments over HTTP', async () => {
    const created = createApp({
      catalogPath: catalogFixturePath,
      publicDir: PUBLIC_DIR,
      fetchImpl: relayMock,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: relayMock,
      phisherFetchImpl: phisherMockFetch,
      yomoviesFetchImpl: yomoviesMockFetch,
    });
    const server = created.server;
    await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const shell = await openPage(base);

      const unauth = await apiFetch('/api/v1/sources/netmirror/bootstrap/82811466?ott=nf', {}, base, '');
      assert.equal(unauth.status, 401);

      const boot = await apiFetch('/api/v1/sources/netmirror/bootstrap/82811466?ott=nf', {}, base, shell.cookie);
      assert.equal(boot.status, 200);
      assert.equal((await boot.json()).url, 'https://tv.imgcdn.kim/newtv/hls/nf/82811466.m3u8');

      const playlist = await apiFetch(`/api/v1/sources/netmirror/hls-url/${enc(VARIANT_URL)}`, {}, base, shell.cookie);
      assert.equal(playlist.status, 200);
      assert.match(playlist.headers.get('content-type'), /application\/vnd\.apple\.mpegurl/);
      const text = await playlist.text();
      assert.ok(text.includes(`/api/v1/sources/netmirror/seg-url/${enc(SEG_URL)}`));

      const seg = await apiFetch(`/api/v1/sources/netmirror/seg-url/${enc(SEG_URL)}`, {}, base, shell.cookie);
      assert.equal(seg.status, 200);
      assert.equal(seg.headers.get('content-type'), 'video/mp2t');
      assert.deepEqual([...new Uint8Array(await seg.arrayBuffer()).subarray(0, 4)], [...TS.subarray(0, 4)]);

      const blocked = await apiFetch(`/api/v1/sources/netmirror/seg-url/${enc('https://evil.example/x.jpg')}`, {}, base, shell.cookie);
      assert.equal(blocked.status, 502);
      assert.equal((await blocked.json()).code, 'SOURCE_UNAVAILABLE');

      const malformed = await apiFetch('/api/v1/sources/netmirror/hls-url/not_base64!', {}, base, shell.cookie);
      assert.equal(malformed.status, 400);
    } finally {
      await new Promise((resolvePromise) => server.close(resolvePromise));
    }
  });
});
