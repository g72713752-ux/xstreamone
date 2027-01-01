import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest, get as httpGet } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { srtToVtt } from '../server/catalog.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const PUBLIC_DIR = resolve(ROOT, 'public');

const VIDEO = Buffer.alloc(300_000);
for (let i = 0; i < VIDEO.length; i++) VIDEO[i] = i % 251;

/* --------------------------------------------------------------------------
   Shared harness
   -------------------------------------------------------------------------- */

let server;
let base;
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

function rawRequest(path, extra = {}) {
  return new Promise((resolvePromise, reject) => {
    const u = new URL(base);
    const req = httpRequest(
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
}

async function getJson(path, init) {
  const res = await apiFetch(path, init);
  const body = await res.json();
  return { res, body };
}

async function getJsonOn(origin, path, cookie) {
  const res = await apiFetch(path, {}, origin, cookie);
  const body = await res.json();
  return { res, body };
}

const REPOS_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 3)]);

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

function imdbSuggest(url, entries) {
  const m = /^https:\/\/v2\.sg\.media-imdb\.com\/suggestion\/([a-z0-9])\/(.+)\.json$/.exec(url);
  if (!m) return null;
  let q;
  try {
    q = decodeURIComponent(m[2]).toLowerCase();
  } catch {
    return null;
  }
  return new Response(JSON.stringify({ d: entries[q] || [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/* --------------------------------------------------------------------------
   srtToVtt unit tests
   -------------------------------------------------------------------------- */

describe('srtToVtt', () => {
  test('converts commas to dots and pads short fractions', () => {
    const out = srtToVtt('1\n00:00:01,95 --> 00:00:04,2\nHi\n');
    assert.match(out, /^WEBVTT\n\n1\n00:00:01\.950 --> 00:00:04\.200\nHi\n$/);
  });

  test('handles timestamps without hours', () => {
    const out = srtToVtt('1\n01:02,345 --> 01:05,6\nx\n');
    assert.match(out, /00:01:02\.345 --> 00:01:05\.600/);
  });

  test('strips BOM, normalises CRLF and passes existing WEBVTT through', () => {
    const out = srtToVtt('\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\nx\r\n');
    assert.ok(out.startsWith('WEBVTT\n'));
    assert.ok(!out.includes('\r'));
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx\n';
    assert.equal(srtToVtt(vtt), vtt);
  });
});

/* --------------------------------------------------------------------------
   Base server: shell, security, static
   -------------------------------------------------------------------------- */

before(async () => {
  const created = createApp({ publicDir: PUBLIC_DIR, reposFetchImpl: reposMockFetch });
  server = created.server;
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  base = `http://127.0.0.1:${server.address().port}`;
  const shell = await openPage();
  sessionCookie = shell.cookie;
  pageToken = shell.token;
});

after(async () => {
  await new Promise((resolvePromise) => server.close(resolvePromise));
});

describe('shell, security and static files', () => {
  test('serves index.html with security headers and no archive references', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /frame-src 'self' https:\/\/vidsrc\.si/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(!/archive\.org/.test(csp), 'archive.org is not in CSP');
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
    assert.ok(!/Internet Archive|archive\.org/i.test(html), 'no archive copy in shell');
    assert.ok(!/\/docs|\/api\//.test(html), 'the public shell does not advertise the internal API');
    assert.match(html, /id="app"/);
    assert.match(html, /src="\/app\.js"/);
    assert.ok(!/https?:\/\/(?!www\.w3\.org)/.test(html.replace(/xmlns="http:\/\/www\.w3\.org\/2000\/svg"/g, '')), 'no third-party origins in the shell');
  });

  test('frontend assets carry no archive or magnet handoff wording', async () => {
    for (const file of ['app.js', 'player.js', 'core.js', 'styles.css']) {
      const res = await fetch(`${base}/${file}`);
      assert.equal(res.status, 200, file);
      const text = await res.text();
      assert.ok(!/Internet Archive|archive\.org/i.test(text), `${file} has no archive references`);
      assert.ok(!/magnet:\?xt=|public-domain|Public Domain/i.test(text), `${file} has no public-domain/magnet wording`);
    }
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
    for (const path of ['/movies', '/movies?genre=Action', '/movie/phisher:yts:59301', '/watch/phisher:yts:59301', '/sources', '/sources/netmirror', '/watchlist']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /^text\/html/, path);
      assert.match(await res.text(), /id="app"/, path);
    }
    const missingAsset = await fetch(`${base}/nope.js`);
    assert.equal(missingAsset.status, 404);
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
    assert.match(gunzipSync(res.body).toString('utf8'), /XstreamOne/);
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

  test('HTML shell issues an HttpOnly SameSite=Strict session cookie (Secure behind HTTPS)', async () => {
    const res = await fetch(`${base}/`);
    await res.arrayBuffer();
    const cookies = res.headers.getSetCookie();
    const raw = cookies.find((c) => c.startsWith('xso_session=')) || '';
    assert.match(raw, /; HttpOnly/);
    assert.match(raw, /; SameSite=Strict/);
    assert.ok(!/; Secure/.test(raw));
    const https = await rawRequest('/', { headers: { 'X-Forwarded-Proto': 'https' } });
    assert.match(String(https.headers['set-cookie']), /; Secure/);
    assert.equal(https.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
  });

  test('API refuses requests without the website session cookie', async () => {
    for (const path of ['/api', '/api/v1/health', '/api/v1/catalog', '/api/v1/catalog/meta', '/api/v1/movies/nope/poster', '/api/v1/repos']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 401, path);
      assert.equal((await res.json()).code, 'SESSION_REQUIRED', path);
      assert.equal(res.headers.get('access-control-allow-origin'), null, path);
      assert.equal(res.headers.get('cache-control'), 'no-store', path);
    }
  });

  test('removed archive routes answer 404 and are not part of the API', async () => {
    for (const path of ['/api/v1/movies', '/api/v1/search?q=x', '/api/v1/genres', '/api/v1/years', '/api/v1/collections', '/api/v1/home', '/api/v1/random', '/api/v1/stats']) {
      const { res, body } = await getJson(path);
      assert.equal(res.status, 404, path);
      assert.equal(body.code, 'NOT_FOUND', path);
    }
  });

  test('API accepts the signed page token without cookies and rejects tampering', async () => {
    assert.ok(pageToken && pageToken.includes('.'));
    const viaHeader = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': pageToken } });
    assert.equal(viaHeader.status, 200);
    const health = await viaHeader.json();
    assert.equal(health.ok, true);
    assert.equal(health.movies, undefined, 'health no longer reports archive movie count');
    const bad = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': `${pageToken}x` } });
    assert.equal(bad.status, 401);
    const cookieAsToken = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': sessionCookie.split('=')[1] } });
    assert.equal(cookieAsToken.status, 401);
  });

  test('page token works through header-stripping proxies but not cross-site fetches', async () => {
    const res = await rawRequest('/api/v1/health', {
      headers: { Host: 'internal:4321', Referer: 'https://preview.example/', Origin: 'https://preview.example', 'X-Xso-Token': pageToken },
    });
    assert.equal(res.status, 200);
    const cross = await fetch(`${base}/api/v1/health`, { headers: { 'X-Xso-Token': pageToken, 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(cross.status, 403);
    assert.equal((await cross.json()).code, 'CROSS_ORIGIN_BLOCKED');
  });

  test('serverless instances sharing SESSION_SECRET accept each other’s tokens and cookies', async () => {
    const a = createApp({ publicDir: PUBLIC_DIR, sessionSecret: 'shared-test-secret' });
    const b = createApp({ publicDir: PUBLIC_DIR, sessionSecret: 'shared-test-secret' });
    const c = createApp({ publicDir: PUBLIC_DIR, sessionSecret: 'different-secret' });
    await Promise.all([a, b, c].map((x) => new Promise((r) => x.server.listen(0, '127.0.0.1', r))));
    const urls = [a, b, c].map((x) => `http://127.0.0.1:${x.server.address().port}`);
    try {
      const shell = await openPage(urls[0]);
      assert.equal((await fetch(`${urls[1]}/api/v1/health`, { headers: { 'X-Xso-Token': shell.token } })).status, 200);
      assert.equal((await fetch(`${urls[1]}/api/v1/health`, { headers: { Cookie: shell.cookie } })).status, 200);
      assert.equal((await fetch(`${urls[2]}/api/v1/health`, { headers: { 'X-Xso-Token': shell.token, Cookie: shell.cookie } })).status, 401);
    } finally {
      await Promise.all([a, b, c].map((x) => new Promise((r) => x.server.close(r))));
    }
  });

  test('forged cookies and cross-origin requests are rejected', async () => {
    for (const cookie of ['xso_session=1.bad', 'xso_session=not-a-token', `xso_session=${sessionCookie.split('=')[1]}x`]) {
      const res = await apiFetch('/api/v1/health', { headers: { Cookie: cookie } });
      assert.equal(res.status, 401, cookie);
    }
    for (const headers of [{ 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://evil.example' }, { Referer: 'https://evil.example/page' }]) {
      const res = await apiFetch('/api/v1/health', { headers });
      assert.equal(res.status, 403, JSON.stringify(headers));
      assert.equal((await res.json()).code, 'CROSS_ORIGIN_BLOCKED');
    }
    const same = await apiFetch('/api/v1/health', { headers: { 'Sec-Fetch-Site': 'same-origin', Origin: base, Referer: `${base}/movies` } });
    assert.equal(same.status, 200);
  });

  test('API exposes no CORS, supports only GET/HEAD and has no public spec', async () => {
    const health = await apiFetch('/api/v1/health');
    assert.equal(health.headers.get('access-control-allow-origin'), null);
    const post = await apiFetch('/api/v1/catalog', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    assert.equal((await post.json()).code, 'METHOD_NOT_ALLOWED');
    const spec = await getJson('/api/v1/openapi.json');
    assert.equal(spec.res.status, 404);
  });

  test('per-IP rate limiting returns 429 with Retry-After', async () => {
    const limited = createApp({ publicDir: PUBLIC_DIR, rateLimits: { api: 2, media: 2 } });
    await new Promise((r) => limited.server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${limited.server.address().port}`;
    try {
      const cookie = await openSession(origin);
      assert.equal((await apiFetch('/api/v1/health', {}, origin, cookie)).status, 200);
      assert.equal((await apiFetch('/api/v1/health', {}, origin, cookie)).status, 200);
      const third = await apiFetch('/api/v1/health', {}, origin, cookie);
      assert.equal(third.status, 429);
      assert.equal((await third.json()).code, 'RATE_LIMITED');
      assert.match(third.headers.get('retry-after'), /^\d+$/);
    } finally {
      await new Promise((r) => limited.server.close(r));
    }
  });

  test('GET /api returns a private, minimal index and JSON gzips', async () => {
    const { res, body } = await getJson('/api');
    assert.equal(res.status, 200);
    assert.deepEqual(body, { name: 'XstreamOne API', version: '1.0.0', private: true });
    const gz = await new Promise((resolvePromise, reject) => {
      httpGet(`${base}/api/v1/repos`, { headers: { 'Accept-Encoding': 'gzip', Cookie: sessionCookie } }, (r) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => resolvePromise({ headers: r.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(JSON.parse(gunzipSync(gz.body).toString('utf8')).repos.length, 3);
  });

  test('unknown API routes return JSON 404 and malformed ids return clean 400', async () => {
    const unknown = await getJson('/api/v1/nope');
    assert.equal(unknown.res.status, 404);
    const bad = await getJson('/api/v1/movies/%E0%A4%A');
    assert.equal(bad.res.status, 400);
    const missing = await getJson('/api/v1/movies/unknown-id');
    assert.equal(missing.res.status, 404);
    assert.equal(missing.body.code, 'MOVIE_NOT_FOUND');
  });
});

/* --------------------------------------------------------------------------
   Vercel Function entrypoint
   -------------------------------------------------------------------------- */

describe('Vercel Function entrypoint', () => {
  test('serves the tokenised shell and gates API routes', async () => {
    const { default: vercelHandler } = await import('../api/index.mjs');
    const srv = createServer((req, res) => {
      vercelHandler(req, res).catch(() => {
        res.statusCode = 500;
        res.end('error');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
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

      assert.equal((await fetch(`${origin}/api/v1/health`)).status, 401);
      const health = await fetch(`${origin}/api/v1/health`, { headers: { 'X-Xso-Token': tokenMatch[1] } });
      assert.equal(health.status, 200);
      assert.equal((await health.json()).name, 'XstreamOne API');

      for (const path of ['/movies', '/movie/phisher:yts:59301', '/watch/phisher:yts:59301', '/sources']) {
        const page = await fetch(`${origin}${path}`);
        assert.equal(page.status, 200, path);
        assert.match(await page.text(), /<meta name="xso-token"/, path);
      }
      assert.equal((await fetch(`${origin}/api/index.mjs?probe=1`)).status, 401);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});

/* --------------------------------------------------------------------------
   Source repositories API
   -------------------------------------------------------------------------- */

describe('source repositories API', () => {
  let reposServer;
  let reposBase;
  let reposCookie;

  function reposGet(path, init = {}, cookie = reposCookie) {
    return apiFetch(path, init, reposBase, cookie);
  }

  before(async () => {
    const created = createApp({
      publicDir: PUBLIC_DIR,
      fetchImpl: reposMockFetch,
      reposFetchImpl: reposMockFetch,
      reposTtlMs: 60 * 60 * 1000,
    });
    reposServer = created.server;
    await new Promise((r) => reposServer.listen(0, '127.0.0.1', r));
    reposBase = `http://127.0.0.1:${reposServer.address().port}`;
    reposCookie = await openSession(reposBase);
  });

  after(async () => {
    await new Promise((r) => reposServer.close(r));
  });

  test('GET /api/v1/repos lists the three integrated repositories', async () => {
    const body = await (await reposGet('/api/v1/repos')).json();
    assert.equal(body.repos.length, 3);
    assert.deepEqual(body.repos.map((r) => r.key).sort(), ['mega', 'netmirror', 'phisher']);
    assert.equal(body.providers, 6);
    const phisher = body.repos.find((r) => r.key === 'phisher');
    assert.equal(phisher.name, 'Phisher Repo');
    assert.equal(phisher.providerCount, 3);
  });

  test('GET /api/v1/repos/providers filters by query, repo, language, type and status', async () => {
    const all = await (await reposGet('/api/v1/repos/providers')).json();
    assert.equal(all.total, 6);
    assert.equal((await (await reposGet('/api/v1/repos/providers?q=anime')).json()).items[0].internalName, 'AnimePahe');
    assert.equal((await (await reposGet('/api/v1/repos/providers?repo=phisher')).json()).total, 3);
    assert.equal((await (await reposGet('/api/v1/repos/providers?lang=hi')).json()).total, 2);
    assert.equal((await (await reposGet('/api/v1/repos/providers?type=anime')).json()).total, 1);
    const byStatus = await (await reposGet('/api/v1/repos/providers?status=2')).json();
    assert.equal(byStatus.items[0].internalName, 'Cinefreak');
    const paged = await (await reposGet('/api/v1/repos/providers?limit=2')).json();
    assert.equal(paged.items.length, 2);
    assert.equal(paged.totalPages, 3);
  });

  test('GET /api/v1/repos/:key returns one repository, unknown keys 404', async () => {
    const res = await reposGet('/api/v1/repos/phisher');
    const body = await res.json();
    assert.equal(body.key, 'phisher');
    assert.equal(body.providers.length, 3);
    assert.ok(body.providers[0].statusLabel);
    assert.equal((await reposGet('/api/v1/repos/nope')).status, 404);
  });

  test('provider icons are proxied same-origin with an SVG fallback', async () => {
    const png = await reposGet('/api/v1/repos/icons/netmirror%3ANetmirror');
    assert.equal(png.status, 200);
    assert.match(png.headers.get('content-type'), /^image\/png/);
    assert.deepEqual(Buffer.from(await png.arrayBuffer()), REPOS_PNG);
    const svg = await reposGet('/api/v1/repos/icons/mega%3AMegaProvider');
    assert.match(svg.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(Buffer.from(await svg.arrayBuffer()).toString('utf8'), /^<svg xmlns/);
    assert.equal((await reposGet('/api/v1/repos/icons/phisher%3ANope')).status, 404);
  });

  test('repository routes stay behind the same-origin session gate', async () => {
    const res = await reposGet('/api/v1/repos', {}, '');
    assert.equal(res.status, 401);
  });
});

/* --------------------------------------------------------------------------
   NetMirror content API + IMDb-matched playback
   -------------------------------------------------------------------------- */

const NM_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);
const NM_TS = Buffer.from([0x47, 0x40, 0x11, 0x11, 0x00, 0x42, 0xf0, 0x25, 0x00, 0x01, 0xc1, 0x00]);
const NM_MASTER_PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080',
  '1080.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1280x720',
  '720.m3u8',
  '',
].join('\n');
const NM_VARIANT_PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nseg1.ts\n#EXTINF:10.0,\nseg2.ts\n#EXT-X-ENDLIST\n';

const IMDB_FIXTURES = {
  'mock hero': [{ id: 'tt1234567', l: 'Mock Hero', y: 2024, qid: 'movie' }],
  'mock series': [{ id: 'tt7654321', l: 'Mock Series', y: 2025, qid: 'tvSeries' }],
  'from the ashes': [{ id: 'tt7000001', l: 'From the Ashes', y: 2027, qid: 'movie' }],
  'second mock': [{ id: 'tt7000002', l: 'Second Mock', y: 2025, qid: 'movie' }],
  'kgf chapter 1': [{ id: 'tt7838252', l: 'K.G.F: Chapter 1', y: 2018, qid: 'movie' }],
};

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
    title: `Unknown ${id} Zzz`,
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
  const imdb = imdbSuggest(url, IMDB_FIXTURES);
  if (imdb) return Promise.resolve(imdb);
  if (url.endsWith('/checknewtv.php')) {
    return Promise.resolve(new Response(JSON.stringify({ token_hash: Buffer.from('https://mock-newtv.example').toString('base64') }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  if (url.includes('/newtv/main.php')) {
    return Promise.resolve(new Response(JSON.stringify({
      post: [{ cate: 'Top Movies', ids: '70000001,70000002,70000003,70000004,70000005', row: 'h' }],
      imgcdn_v: 'https://mock-cdn.example/poster/v/------------------.jpg',
      img_referer: 'https://mock-referer.example',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  const postMatch = /\/newtv\/post\.php\?id=([^&]+)/.exec(url);
  if (postMatch) {
    return Promise.resolve(new Response(JSON.stringify(nmPost(decodeURIComponent(postMatch[1]))), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  const searchMatch = /\/newtv\/search\.php\?s=([^&]*)/.exec(url);
  if (searchMatch) {
    const q = decodeURIComponent(searchMatch[1]).toLowerCase();
    const results = q.includes('hero') ? [{ id: '70000001', t: 'Mock Hero' }] : [];
    return Promise.resolve(new Response(JSON.stringify({ searchResult: results, imgcdn: 'https://mock-cdn.example/poster/h/------------------.jpg', img_referer: 'https://mock-referer.example' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  const playerMatch = /\/newtv\/player\.php\?id=([^&]+)/.exec(url);
  if (playerMatch) {
    const id = decodeURIComponent(playerMatch[1]);
    return Promise.resolve(new Response(JSON.stringify({
      video_link: `https://tv.imgcdn.kim/newtv/hls/nf/${id}.m3u8`,
      referer: 'https://mock-referer.example',
      title: `Mock ${id}`,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  if (url === 'https://tv.imgcdn.kim/newtv/hls/nf/70000001.m3u8') {
    return Promise.resolve(new Response(NM_MASTER_PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
  }
  if (url === 'https://tv.imgcdn.kim/newtv/hls/nf/1080.m3u8' || url === 'https://tv.imgcdn.kim/newtv/hls/nf/720.m3u8') {
    return Promise.resolve(new Response(NM_VARIANT_PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
  }
  if (url === 'https://tv.imgcdn.kim/newtv/hls/nf/seg1.ts' || url === 'https://tv.imgcdn.kim/newtv/hls/nf/seg2.ts') {
    return Promise.resolve(new Response(NM_TS, { status: 200, headers: { 'Content-Type': 'video/mp2t' } }));
  }
  if (url.startsWith('https://mock-cdn.example/hls/')) {
    if (/\.m3u8$/.test(url)) {
      return Promise.resolve(new Response(NM_MASTER_PLAYLIST, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
    }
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

  function nmGet(path, init = {}, cookie = nmCookie) {
    return apiFetch(path, init, nmBase, cookie);
  }

  before(async () => {
    const created = createApp({
      publicDir: PUBLIC_DIR,
      fetchImpl: sourcesMockFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
    });
    nmServer = created.server;
    await new Promise((r) => nmServer.listen(0, '127.0.0.1', r));
    nmBase = `http://127.0.0.1:${nmServer.address().port}`;
    nmCookie = await openSession(nmBase);
  });

  after(async () => {
    await new Promise((r) => nmServer.close(r));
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
  });

  test('GET /api/v1/sources/netmirror/search needs q and returns matches', async () => {
    assert.equal((await nmGet('/api/v1/sources/netmirror/search')).status, 400);
    const body = await (await nmGet('/api/v1/sources/netmirror/search?q=hero')).json();
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].title, 'Mock Hero');
  });

  test('NetMirror films play the real film through the IMDb-matched embed, not the promo HLS', async () => {
    const res = await nmGet('/api/v1/movies/netmirror%3Anf%3A70000001');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'netmirror:nf:70000001');
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0].label, 'HD');
    assert.equal(body.sources[0].playMode, 'iframe');
    assert.equal(body.sources[0].provider, 'vidsrc');
    assert.equal(body.sources[0].streamUrl, 'https://vidsrc.si/embed/movie/tt1234567');
  });

  test('NetMirror series episodes resolve to per-episode iframe embeds', async () => {
    const res = await nmGet('/api/v1/movies/netmirror%3Anf%3A70000002');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.kind, 'series');
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0].label, 'S1 E1 · Pilot');
    assert.equal(body.sources[0].playMode, 'iframe');
    assert.equal(body.sources[0].streamUrl, 'https://vidsrc.si/embed/tv/tt7654321/1/1');
  });

  test('NetMirror titles without an IMDb match keep the HLS fallback', async () => {
    const res = await nmGet('/api/v1/movies/netmirror%3Anf%3A70000003');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.sources[0].label, 'HLS');
    assert.equal(body.sources[0].playMode, undefined);
    assert.equal(body.sources[0].streamUrl, '/api/v1/sources/netmirror/stream/70000003?ott=nf');
  });

  test('the stream route redirects to the same-origin HLS playlist and serves segments', async () => {
    const res = await nmGet('/api/v1/sources/netmirror/stream/70000001', { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/api/v1/sources/netmirror/hls/70000001?ott=nf');
    const playlist = await nmGet('/api/v1/sources/netmirror/hls/70000001');
    assert.equal(playlist.status, 200);
    const text = await playlist.text();
    assert.match(text, /URI="\/api\/v1\/sources\/netmirror\/hls\/70000001\?ott=nf&u=0"/);
    assert.match(text, /^\/api\/v1\/sources\/netmirror\/hls\/70000001\?ott=nf&u=1$/m);
    const variant = await nmGet('/api/v1/sources/netmirror/hls/70000001?ott=nf&u=1');
    assert.match(await variant.text(), /^\/api\/v1\/sources\/netmirror\/hls-seg\/70000001\?ott=nf&u=1&s=0$/m);
    const seg = await nmGet('/api/v1/sources/netmirror/hls-seg/70000001?u=1&s=0');
    assert.equal(seg.status, 200);
    assert.deepEqual([...new Uint8Array(await seg.arrayBuffer()).subarray(0, 4)], [...NM_TS.subarray(0, 4)]);
    assert.equal((await nmGet('/api/v1/sources/netmirror/hls/70000001', {}, '')).status, 401);
  });

  test('netmirror posters proxy through the movie poster route', async () => {
    const res = await nmGet('/api/v1/movies/netmirror%3Anf%3A70000001/poster');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/jpeg/);
    assert.equal((await res.arrayBuffer()).byteLength, NM_JPEG.length);
  });
});

/* --------------------------------------------------------------------------
   Phisher Repo (AniPm + YTS) and Mega Repository content API
   -------------------------------------------------------------------------- */

const PHISHER_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(340, 5)]);

const ANIPM_EPISODES = [
  { number: 1, title: 'Enter Naruto', thumbnail: '/api/anime/art/still/1/1', sub: true, dub: true, runtimeSeconds: 1380, aired: '2002-10-03', routeId: 'naruto-1' },
  { number: 2, title: 'The Shadow Clone', thumbnail: '', sub: true, dub: false, runtimeSeconds: 1380, aired: '2002-10-10', routeId: 'naruto-2' },
];

const ANIPM_ITEMS = [
  {
    id: 958, source: 'settlar', slug: 'naruto-eybxz', title: 'Naruto', native: 'ナルト',
    poster: '/api/anime/cover?key=naruto', banner: '/api/anime/cover?key=naruto-banner', year: 2002, score: 8.4,
    rating: 'PG-13', duration: 24, status: 'Finished', type: 'TV', genres: ['Action', 'Adventure'], studios: ['Pierrot'],
    episodeCount: 2, synopsis: 'A ninja story.',
  },
  {
    id: 42, source: 'settlar', slug: 'mock-anime-movie', title: 'Mock Anime Movie', poster: '/api/anime/cover?key=movie',
    banner: null, year: 2024, score: 7.9, rating: 'PG', duration: 98, status: 'Finished', type: 'Movie',
    genres: ['Drama'], studios: ['Mock Studio'], episodeCount: 1, synopsis: 'A movie.',
  },
];

const YTS_MOVIES = [
  {
    id: 59301, title: 'From the Ashes', title_long: 'From the Ashes (2027)', year: 2027, rating: 6.4, runtime: 110,
    genres: ['Action', 'Thriller'], summary: 'Ash story.',
    large_cover_image: 'https://image.mock-yts.example/ashes.jpg', background_image: 'https://image.mock-yts.example/ashes-bg.jpg',
    url: 'https://yts.pw/movies/from-the-ashes-2027',
    torrents: [
      { url: 'https://yts.pw/torrent/ashes-1080.torrent', hash: 'a'.repeat(40), quality: '1080p', type: 'web', size_bytes: 2_000_000_000 },
      { url: 'https://yts.pw/torrent/ashes-2160.torrent', hash: 'b'.repeat(40), quality: '2160p', type: 'bluray', size_bytes: 5_000_000_000 },
    ],
  },
  {
    id: 59302, title: 'Second Mock', title_long: 'Second Mock (2025)', year: 2025, rating: 7.1, runtime: 95,
    genres: ['Comedy'], summary: 'Second story.', imdb_code: 'tt7000002',
    large_cover_image: 'https://image.mock-yts.example/second.jpg', background_image: 'https://image.mock-yts.example/second-bg.jpg',
    url: 'https://yts.pw/movies/second-mock-2025',
    torrents: [{ url: 'https://yts.pw/torrent/second-720.torrent', hash: 'c'.repeat(40), quality: '720p', type: 'web', size_bytes: 900_000_000 }],
  },
];

function phisherJson(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

function phisherMockFetch(input) {
  const url = String(input && input.url ? input.url : input);
  const imdb = imdbSuggest(url, IMDB_FIXTURES);
  if (imdb) return Promise.resolve(imdb);
  if (url.startsWith('https://ani.pm/api/anime/cover') || url.startsWith('https://image.mock-yts.example/')) {
    return Promise.resolve(new Response(PHISHER_JPEG, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
  }
  if (url.startsWith('https://ani.pm/api/anime/browse')) {
    return Promise.resolve(phisherJson({ items: ANIPM_ITEMS, page: 1, lastPage: 1, total: ANIPM_ITEMS.length }));
  }
  if (url.startsWith('https://ani.pm/api/anime/search')) {
    const q = (new URL(url).searchParams.get('q') || '').toLowerCase();
    return Promise.resolve(phisherJson({ items: ANIPM_ITEMS.filter((it) => it.title.toLowerCase().includes(q)) }));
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
    if (id === '958') return Promise.resolve(phisherJson({ settlarSelection: 'sel-958', core: { title: 'Naruto' } }));
    if (id === '42') return Promise.resolve(phisherJson({ settlarSelection: '', backupEmbed: { url: 'https://embed.settlar.io/backup?x=1' } }));
    return Promise.resolve(phisherJson({ settlarSelection: '' }));
  }
  if (url.startsWith('https://ani.pm/api/anime/settlar/session')) {
    const sp = new URL(url).searchParams;
    if (sp.get('selection') === 'sel-958') {
      return Promise.resolve(phisherJson({ embedUrl: 'https://embed.settlar.io/embed/v1?t=abc', expiresAt: 1999999999999, provider: 'settlar' }));
    }
    return Promise.resolve(phisherJson({ error: 'bad selection' }, 404));
  }
  if (url.startsWith('https://yts.bz/api/v2/list_movies.json')) {
    const sp = new URL(url).searchParams;
    const q = sp.get('query_term');
    const limit = Number(sp.get('limit') || 20);
    let movies = YTS_MOVIES;
    if (q) movies = movies.filter((m) => m.title.toLowerCase().includes(q.toLowerCase()));
    return Promise.resolve(phisherJson({ status: 'ok', data: { movie_count: movies.length, limit, page_number: 1, movies: movies.slice(0, limit) } }));
  }
  const detailsMatch = /^https:\/\/yts\.bz\/api\/v2\/movie_details\.json\?movie_id=(\d+)&with_images=true&with_cast=true$/.exec(url);
  if (detailsMatch) {
    const movie = YTS_MOVIES.find((m) => String(m.id) === detailsMatch[1]);
    if (!movie) return Promise.resolve(phisherJson({ status: 'error', data: { movie: null } }, 404));
    return Promise.resolve(phisherJson({ status: 'ok', data: { movie } }));
  }
  return Promise.resolve(new Response('not found', { status: 404 }));
}

const YM_POSTER = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 9)]);
const YM_HOME_HTML = `<!doctype html><html><body>
<article class="y-card"><a href="/movie/download-king-2026-hindi-hd-480p-720p-1080p" class="y-poster"><img src="/img/t/kinghash.jpg?w=342&amp;v=2" alt="King poster"/><span class="y-q">WEB-DL</span></a><a href="/movie/download-king-2026-hindi-hd-480p-720p-1080p" class="y-title">Download <!-- -->King<!-- --> (<!-- -->2026<!-- -->) <!-- -->Hindi<!-- --> 480P | 720P | 1080P</a></article>
<article class="y-card"><a href="/movie/download-matrix-2021-english-hdrip-480p-720p" class="y-poster"><img src="/img/t/matrixhash.jpg" alt="Matrix poster"/><span class="y-q">HDRip</span></a><a href="/movie/download-matrix-2021-english-hdrip-480p-720p" class="y-title">Download <!-- -->The Matrix<!-- --> (<!-- -->2021<!-- -->) <!-- -->English<!-- --> 480P | 720P</a></article>
</body></html>`;

const YM_KING_HTML = `<!doctype html><html><head>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Movie', name: 'King', image: 'https://image.tmdb.org/t/p/w500/kinghash.jpg',
  description: 'Watch & download King (2026) Hindi on YoMovies.', dateCreated: '2026-12-24', genre: ['Action', 'Thriller'],
  duration: 'PT6H15M', director: { '@type': 'Person', name: 'Siddharth Anand' }, actor: [{ '@type': 'Person', name: 'Shah Rukh Khan' }], inLanguage: 'Hindi',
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
const YM_INTERSTITIAL_HTML = `<!doctype html><html><body><script>fetch('/dl/generate_link.php?token=gen-tok-1', {method: 'POST'});</script></body></html>`;
const YM_PROVIDER_HTML = `<!doctype html><html><body><a class="dl-provider-btn" href="/link/prov-1" data-provider="INSTANTDL">DL INSTANT DL Server</a><a class="dl-provider-btn" href="https://pixeldrain.dev/u/abc" data-provider="PIXELDRAIN">PixelDrain</a></body></html>`;

const YM_KGF_SLUG = 'download-kgf-chapter-1-2018-hindi-dubbed-web-dl-480p-720p-1080p';
const YM_KGF_HTML = `<!doctype html><html><head>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Movie', name: 'KGF Chapter 1', image: 'https://image.tmdb.org/t/p/w500/kgfhash.jpg',
  description: 'Download KGF Chapter 1 (2018) Hindi Dubbed full movie on YoMovies.', dateCreated: '2018-12-21',
  genre: ['Action', 'Crime', 'Drama'], duration: 'PT2H36M', director: { '@type': 'Person', name: 'Prashanth Neel' },
  actor: [{ '@type': 'Person', name: 'Yash' }], inLanguage: 'Hindi',
})}</script></head><body>
<h1>Download KGF Chapter 1 (2018) Hindi Dubbed 480P | 720P | 1080P</h1>
<ul class="y-info">
<li><b>Release Year:</b> <span>2018</span></li>
<li><b>Language:</b> <span>Hindi</span></li>
<li><b>Quality:</b> <span>480P, 720P, 1080P</span></li>
</ul>
<p class="y-empty">No download links available yet. Request this movie.</p>
</body></html>`;

const YM_SIGNED_URL = 'https://dl1.moviesdl.site/dl/king-2026/king-2026-720p.mp4?md5=mockmd5&expires=1893456000';

function yomoviesMockFetch(input, init = {}) {
  const url = String(input && input.url ? input.url : input);
  const method = String((init && init.method) || 'GET').toUpperCase();
  const imdb = imdbSuggest(url, IMDB_FIXTURES);
  if (imdb) return Promise.resolve(imdb);

  if (url === 'https://yomovies.exchange/' || url === 'https://yomovies.marketing/') {
    return Promise.resolve(new Response('origin down', { status: 521 }));
  }
  if (url === 'https://yomovies2.lat/') {
    return Promise.resolve(new Response(YM_HOME_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url.startsWith('https://yomovies2.lat/?q=')) {
    const q = (new URL(url).searchParams.get('q') || '').toLowerCase();
    const articles = YM_HOME_HTML.match(/<article[\s\S]*?<\/article>/g) || [];
    const matched = articles.filter((a) => a.toLowerCase().includes(q));
    const html = `<html><body>${matched.join('')}</body></html>`;
    return Promise.resolve(new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === 'https://yomovies2.lat/movie/download-king-2026-hindi-hd-480p-720p-1080p') {
    return Promise.resolve(new Response(YM_KING_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === `https://yomovies2.lat/movie/${YM_KGF_SLUG}`) {
    return Promise.resolve(new Response(YM_KGF_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url.startsWith('https://ymdl.store/download/')) {
    return Promise.resolve(new Response(YM_YMDL_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === 'https://ymdl.store/go/tok-king-0') {
    return Promise.resolve(new Response('', { status: 302, headers: { Location: 'https://dl1.drivenext.cfd/d/king-2026/abc123' } }));
  }
  if (url === 'https://dl1.drivenext.cfd/d/king-2026/abc123' && method === 'GET') {
    return Promise.resolve(new Response(YM_INTERSTITIAL_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === 'https://dl1.drivenext.cfd/dl/generate_link.php?token=gen-tok-1' && method === 'POST') {
    return Promise.resolve(new Response(JSON.stringify({ success: true, url: 'https://dl1.drivenext.cfd/dl/full-token-1' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  if (url === 'https://dl1.drivenext.cfd/dl/full-token-1' && method === 'GET') {
    return Promise.resolve(new Response(YM_PROVIDER_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  }
  if (url === 'https://dl1.drivenext.cfd/link/prov-1' && method === 'GET') {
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
    return Promise.resolve(new Response(method === 'HEAD' ? null : VIDEO, { status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(VIDEO.length) } }));
  }
  if (url.startsWith('https://image.tmdb.org/t/p/w500/')) {
    return Promise.resolve(new Response(YM_POSTER, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
  }
  return Promise.resolve(new Response('not found', { status: 404 }));
}

function combinedFetch(input, init) {
  const url = String(input && input.url ? input.url : input);
  if (url.includes('v2.sg.media-imdb.com')) return phisherMockFetch(input, init);
  if (url.startsWith('https://yts.bz') || url.startsWith('https://ani.pm') || url.startsWith('https://image.mock-yts.example') || url.startsWith('https://embed.settlar.io')) {
    return phisherMockFetch(input, init);
  }
  if (url.startsWith('https://yomovies') || url.startsWith('https://ymdl.store') || url.startsWith('https://dl1.drivenext.cfd') || url.startsWith('https://image.tmdb.org') || url.startsWith('https://dl1.moviesdl.site')) {
    return yomoviesMockFetch(input, init);
  }
  return sourcesMockFetch(input, init);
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
      publicDir: PUBLIC_DIR,
      fetchImpl: combinedFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
      phisherFetchImpl: phisherMockFetch,
      yomoviesFetchImpl: yomoviesMockFetch,
    });
    phServer = created.server;
    await new Promise((r) => phServer.listen(0, '127.0.0.1', r));
    phBase = `http://127.0.0.1:${phServer.address().port}`;
    phCookie = await openSession(phBase);
  });

  after(async () => {
    await new Promise((r) => phServer.close(r));
  });

  test('Phisher routes stay behind the same-origin session gate', async () => {
    const res = await phGet('/api/v1/sources/phisher/home', {}, '');
    assert.equal(res.status, 401);
  });

  test('GET /api/v1/sources/phisher/providers lists the wired providers', async () => {
    const body = await (await phGet('/api/v1/sources/phisher/providers')).json();
    assert.deepEqual(body.providers.map((p) => p.key), ['anipm', 'yts']);
    const yts = body.providers.find((p) => p.key === 'yts');
    assert.equal(yts.playMode, 'iframe');
    assert.ok(!/magnet|torrent client/i.test(yts.description), 'YTS metadata no longer advertises magnet handoff');
  });

  test('GET /api/v1/sources/phisher/home returns per-provider sections', async () => {
    const body = await (await phGet('/api/v1/sources/phisher/home?limit=4')).json();
    assert.deepEqual(body.sections.map((s) => s.key), ['anipm', 'yts']);
    assert.equal(body.sections[0].items[0].id, 'phisher:anipm:958');
    assert.equal(body.sections[1].items[0].id, 'phisher:yts:59301');
    assert.equal((await phGet('/api/v1/sources/phisher/home?provider=nope')).status, 400);
  });

  test('GET /api/v1/sources/phisher/search fans out across providers', async () => {
    assert.equal((await phGet('/api/v1/sources/phisher/search')).status, 400);
    const animeBody = await (await phGet('/api/v1/sources/phisher/search?q=naruto')).json();
    assert.equal(animeBody.items[0].id, 'phisher:anipm:958');
    const movieBody = await (await phGet('/api/v1/sources/phisher/search?q=ashes')).json();
    assert.equal(movieBody.items[0].id, 'phisher:yts:59301');
    assert.equal(movieBody.items[0].runtime, 6600);
  });

  test('AniPm movie detail expands episodes into embed sources', async () => {
    const body = await (await phGet('/api/v1/sources/phisher/movie/anipm/958')).json();
    assert.equal(body.kind, 'series');
    assert.deepEqual(body.sources.map((s) => s.label), ['EP 1 · SUB', 'EP 1 · DUB', 'EP 2 · SUB']);
    assert.equal(body.sources[0].playMode, 'embed');
    assert.equal(body.sources[0].streamUrl, '/api/v1/sources/phisher/stream/anipm/958?ep=1&lang=sub');
    const movieBody = await (await phGet('/api/v1/sources/phisher/movie/anipm/42')).json();
    assert.deepEqual(movieBody.sources.map((s) => s.label), ['Movie · SUB']);
  });

  test('YTS detail returns a single in-app iframe source with no magnet or torrent links', async () => {
    const res = await phGet('/api/v1/sources/phisher/movie/yts/59301');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, 'phisher:yts:59301');
    assert.equal(body.imdbId, 'tt7000001');
    assert.deepEqual(body.sources, [{
      label: 'HD',
      height: 1080,
      width: 0,
      size: 0,
      playMode: 'iframe',
      provider: 'vidsrc',
      streamUrl: 'https://vidsrc.si/embed/movie/tt7000001',
    }]);
    assert.ok(!/magnet/i.test(JSON.stringify(body)), 'no magnet link in YTS detail');
    const explicit = await (await phGet('/api/v1/sources/phisher/movie/yts/59302')).json();
    assert.equal(explicit.imdbId, 'tt7000002');
    assert.equal(explicit.sources[0].streamUrl, 'https://vidsrc.si/embed/movie/tt7000002');
  });

  test('AniPm stream resolves the Settlar embed session', async () => {
    const res = await phGet('/api/v1/sources/phisher/stream/anipm/958?ep=1&lang=sub');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await res.json(), {
      ok: true, type: 'embed', provider: 'anipm', url: 'https://embed.settlar.io/embed/v1?t=abc',
      expiresAt: 1999999999999, episode: 1, lang: 'sub', title: 'Naruto',
    });
    const backup = await (await phGet('/api/v1/sources/phisher/stream/anipm/42')).json();
    assert.equal(backup.url, 'https://embed.settlar.io/backup?x=1');
    assert.equal((await phGet('/api/v1/sources/phisher/stream/anipm/999')).status, 502);
  });

  test('YTS stream returns an in-app embed and never a magnet link', async () => {
    const res = await phGet('/api/v1/sources/phisher/stream/yts/59301?hash=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.type, 'embed');
    assert.equal(body.provider, 'yts');
    assert.equal(body.url, 'https://vidsrc.si/embed/movie/tt7000001');
    assert.equal(body.imdbId, 'tt7000001');
    assert.equal(body.title, 'From the Ashes');
    assert.ok(!/magnet|\.torrent/i.test(JSON.stringify(body)));
    const missing = await phGet('/api/v1/sources/phisher/stream/yts/99999');
    assert.equal(missing.status, 502);
  });

  test('GET /api/v1/movies/:id resolves phisher ids into catalogue shape', async () => {
    const anime = await (await phGet('/api/v1/movies/phisher%3Aanipm%3A958')).json();
    assert.equal(anime.playMode, 'embed');
    assert.equal(anime.sources[0].playMode, 'embed');
    assert.equal(anime.sources.length, 3);

    const yts = await (await phGet('/api/v1/movies/phisher%3Ayts%3A59301')).json();
    assert.equal(yts.id, 'phisher:yts:59301');
    assert.equal(yts.playMode, 'iframe');
    assert.equal(yts.sources.length, 1);
    assert.equal(yts.sources[0].playMode, 'iframe');
    assert.equal(yts.sources[0].streamUrl, 'https://vidsrc.si/embed/movie/tt7000001');
    assert.ok(!('url' in yts.sources[0]));

    assert.equal((await phGet('/api/v1/movies/phisher%3Aanipm%3A999')).status, 502);
  });

  test('phisher posters proxy through the movie poster route', async () => {
    const res = await phGet('/api/v1/movies/phisher%3Aanipm%3A958/poster');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/jpeg/);
  });

  test('Mega Repository aggregates every NetMirror OTT, both Phisher providers and YoMovies', async () => {
    const body = await (await phGet('/api/v1/sources/mega/home?limit=6')).json();
    assert.equal(body.repo, 'mega');
    assert.deepEqual(body.sections.map((s) => s.key), [
      'netmirror-nf', 'netmirror-pv', 'netmirror-hs', 'phisher-anipm', 'phisher-yts', 'yomovies',
    ]);
    assert.deepEqual(body.items.slice(0, 3).map((i) => i.id), [
      'netmirror:nf:70000001', 'netmirror:pv:70000001', 'netmirror:hs:70000001',
    ]);
    const search = await (await phGet('/api/v1/sources/mega/search?q=king')).json();
    assert.ok(search.items.some((i) => i.id === 'yomovies:download-king-2026-hindi-hd-480p-720p-1080p'));
  });

  test('Unified catalogue merges every live source without an archive feed', async () => {
    const res = await phGet('/api/v1/catalog?limit=60');
    assert.equal(res.status, 200);
    const body = await res.json();
    // NetMirror 5 items × 3 OTTs + AniPm 2 + YTS 2 + YoMovies 2.
    assert.equal(body.total, 21);
    assert.deepEqual(body.sources.map((s) => [s.key, s.count]), [
      ['netmirror-nf', 5], ['netmirror-pv', 5], ['netmirror-hs', 5], ['phisher-anipm', 2], ['phisher-yts', 2], ['yomovies', 2],
    ]);
    assert.ok(body.sources.every((s) => s.key !== 'archive' && s.source !== 'archive'));
    assert.equal(body.items.some((i) => i.source === 'archive'), false);
    const first = body.items.slice(0, 6).map((i) => i.id);
    assert.deepEqual(first, [
      'netmirror:nf:70000001', 'netmirror:pv:70000001', 'netmirror:hs:70000001',
      'phisher:anipm:958', 'phisher:yts:59301', 'yomovies:download-king-2026-hindi-hd-480p-720p-1080p',
    ]);
    assert.ok(body.items.every((i) => !('_score' in i)));
    const meta = await (await phGet('/api/v1/catalog/meta')).json();
    assert.equal(meta.total, 21);
    assert.ok(meta.sources.every((s) => s.live === true));
    assert.deepEqual(meta.sources.map((s) => s.key), [
      'netmirror-nf', 'netmirror-pv', 'netmirror-hs', 'phisher-anipm', 'phisher-yts', 'yomovies',
    ]);
  });

  test('Unified catalogue paginates, searches, filters and sorts live items', async () => {
    const page2 = await (await phGet('/api/v1/catalog?limit=10&page=2')).json();
    assert.equal(page2.total, 21);
    assert.equal(page2.items.length, 10);
    const page3 = await (await phGet('/api/v1/catalog?limit=10&page=3')).json();
    assert.equal(page3.items.length, 1);
    assert.equal(page3.hasMore, false);

    const king = await (await phGet('/api/v1/catalog?q=king')).json();
    assert.equal(king.sort, 'relevance');
    assert.deepEqual(king.items.map((i) => i.id), ['yomovies:download-king-2026-hindi-hd-480p-720p-1080p']);
    const hero = await (await phGet('/api/v1/catalog?q=hero')).json();
    assert.deepEqual(hero.items.map((i) => i.id), ['netmirror:nf:70000001', 'netmirror:pv:70000001', 'netmirror:hs:70000001']);
    const none = await (await phGet('/api/v1/catalog?q=zzzznothing')).json();
    assert.equal(none.total, 0);

    const genre = await (await phGet('/api/v1/catalog?genre=Drama&year=2025&limit=60')).json();
    assert.ok(genre.items.length >= 3);
    assert.ok(genre.items.every((i) => i.genres.includes('Drama') && i.year === 2025));

    const newest = await (await phGet('/api/v1/catalog?sort=newest&limit=60')).json();
    assert.equal(newest.items[0].id, 'phisher:yts:59301');
    const oldest = await (await phGet('/api/v1/catalog?sort=oldest&limit=60')).json();
    assert.equal(oldest.items[0].year, 2002);
    const title = await (await phGet('/api/v1/catalog?sort=title&limit=60')).json();
    const titles = title.items.map((i) => i.title);
    assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b)));

    const random = await (await phGet('/api/v1/catalog/random')).json();
    assert.ok(['netmirror', 'phisher', 'yomovies'].includes(random.source));
    assert.equal('_score' in random, false);
  });

  test('YoMovies resolves the generate_link and provider /link handshakes and plays direct', async () => {
    const detail = await (await phGet('/api/v1/sources/yomovies/movie/download-king-2026-hindi-hd-480p-720p-1080p')).json();
    assert.equal(detail.title, 'King');
    assert.equal(detail.runtime, 22500);
    assert.deepEqual(detail.variants.map((v) => v.v), [0, 1]);
    assert.equal(detail.sources[0].streamUrl, '/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0');

    const movie = await (await phGet('/api/v1/movies/yomovies%3Adownload-king-2026-hindi-hd-480p-720p-1080p')).json();
    assert.equal(movie.sourceCount, 2);
    assert.equal(movie.sources[0].height, 720);
    assert.equal('playMode' in movie.sources[0], false);

    const stream = await phGet('/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0', { headers: { Range: 'bytes=0-1023' } });
    assert.equal(stream.status, 206);
    assert.equal(stream.headers.get('content-range'), `bytes 0-1023/${VIDEO.length}`);
    assert.deepEqual(Buffer.from(await stream.arrayBuffer()), VIDEO.subarray(0, 1024));

    const head = await phGet('/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    const poster = await phGet('/api/v1/movies/yomovies%3Adownload-king-2026-hindi-hd-480p-720p-1080p/poster');
    assert.equal(poster.headers.get('content-type'), 'image/jpeg');
  });

  test('Linkless YoMovies title gets a playable iframe fallback from IMDb matching', async () => {
    const body = await (await phGet(`/api/v1/sources/yomovies/movie/${YM_KGF_SLUG}`)).json();
    assert.equal(body.title, 'KGF Chapter 1');
    assert.equal(body.variants.length, 0);
    assert.equal(body.sources[0].label, 'Backup player');
    assert.equal(body.sources[0].playMode, 'iframe');
    assert.equal(body.sources[0].streamUrl, 'https://vidsrc.si/embed/movie/tt7838252');
    const shaped = await (await phGet(`/api/v1/movies/yomovies%3A${YM_KGF_SLUG}`)).json();
    assert.equal(shaped.sources[0].playMode, 'iframe');
  });

  test('YoMovies redirect stream mode answers 302 to the signed CDN URL', async () => {
    const created = createApp({
      publicDir: PUBLIC_DIR,
      fetchImpl: combinedFetch,
      reposFetchImpl: reposMockFetch,
      sourcesFetchImpl: sourcesMockFetch,
      phisherFetchImpl: phisherMockFetch,
      yomoviesFetchImpl: yomoviesMockFetch,
      streamMode: 'redirect',
    });
    await new Promise((r) => created.server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${created.server.address().port}`;
    try {
      const cookie = await openSession(origin);
      const res = await apiFetch('/api/v1/sources/yomovies/stream/download-king-2026-hindi-hd-480p-720p-1080p?v=0', { redirect: 'manual' }, origin, cookie);
      assert.equal(res.status, 302);
      assert.equal(res.headers.get('location'), YM_SIGNED_URL);
    } finally {
      await new Promise((r) => created.server.close(r));
    }
  });

  test('YTS playback links to the same IMDb embed as NetMirror for the same film title', async () => {
    // Both adapters route through the shared matcher, so matching titles agree.
    const yts = await (await phGet('/api/v1/sources/phisher/movie/yts/59302')).json();
    assert.equal(yts.sources[0].streamUrl, 'https://vidsrc.si/embed/movie/tt7000002');
  });
});

/* --------------------------------------------------------------------------
   NetMirror direct adapter tests (relay + playlist rewriting)
   -------------------------------------------------------------------------- */

describe('netmirror adapter internals', () => {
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

  test('rewrites relay playlist URIs and rejects disallowed hosts', async () => {
    const { createSources } = await import('../server/sources.mjs');
    const enc = (url) => Buffer.from(url, 'utf8').toString('base64url');
    const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",URI="https://s88.nm-cdn30.top/files/82811466/a/0/0.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=1280x720\nhttps://s01.freecdn4.top/files/220884/720p/720p.m3u8?in=x\n';
    const VARIANT = '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\n2560_000.jpg\n';
    const VARIANT_URL = 'https://s01.freecdn4.top/files/220884/720p/720p.m3u8?in=x';
    const AUDIO_URL = 'https://s88.nm-cdn30.top/files/82811466/a/0/0.m3u8';
    const SEG_URL = 'https://s01.freecdn4.top/files/220884/720p/2560_000.jpg';
    const TS = Uint8Array.from([0x47, 0x40, 0x11, 0x10, 0x00, 0x42, 0xf0, 0x25]);
    const relayMock = (input) => {
      const url = String(input && input.url ? input.url : input);
      if (url === 'https://tv.imgcdn.kim/newtv/hls/nf/82811466.m3u8') {
        return Promise.resolve(new Response(MASTER, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
      }
      if (url === VARIANT_URL) return Promise.resolve(new Response(VARIANT, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }));
      if (url === SEG_URL) return Promise.resolve(new Response(TS, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
      return Promise.resolve(new Response('not found', { status: 404 }));
    };
    const sources = createSources({ fetchImpl: relayMock });
    const master = await sources.hlsRemotePlaylist(enc('https://tv.imgcdn.kim/newtv/hls/nf/82811466.m3u8'), 'tok+1');
    assert.ok(master.includes(`URI="/api/v1/sources/netmirror/hls-url/${enc(AUDIO_URL)}?xso_token=tok%2B1"`));
    assert.ok(!master.includes('freecdn4.top'));
    const variant = await sources.hlsRemotePlaylist(enc(VARIANT_URL), 'tok');
    assert.ok(variant.includes(`/api/v1/sources/netmirror/seg-url/${enc(SEG_URL)}?xso_token=tok`));
    const seg = await sources.hlsRemoteSegment(enc(SEG_URL));
    assert.equal(seg.type, 'video/mp2t');
    await assert.rejects(sources.hlsRemotePlaylist(enc('https://evil.example/x.m3u8')), /not allowed/);
    await assert.rejects(sources.hlsRemoteSegment(enc('http://s01.freecdn4.top/x.jpg')), /not allowed/);
  });
});
