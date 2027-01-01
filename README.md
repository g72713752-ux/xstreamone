# XstreamOne

[![CI](https://github.com/g72713752-ux/xstreamone/actions/workflows/ci.yml/badge.svg)](https://github.com/g72713752-ux/xstreamone/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-ffb224.svg)](LICENSE)

**XstreamOne** — *open cinema, beautifully streamed* — is a complete, self-contained movie streaming site and custom in-browser player. Its catalogue merges the 240-film public-domain/CC Internet Archive library with live **NetMirror** (Netflix, Prime Video, Disney+/Hotstar mirrors via the NewTV backend), **YoMovies**, **AniPm** and **YTS** feeds into one combined home page, browse grid, search index and detail/watch flow. Archive, NetMirror and YoMovies titles play in-browser; AniPm episodes open in a new tab and YTS torrents hand off to the local torrent client. No accounts, no ads, no tracking, no npm dependencies.

**Live:** [xstreamone.vercel.app](https://xstreamone.vercel.app) · **Repo:** [github.com/g72713752-ux/xstreamone](https://github.com/g72713752-ux/xstreamone)

> **Scope note.** The 240 baked catalogue films come exclusively from the Internet Archive and are admitted only when their archive metadata carries an explicit public-domain or Creative Commons licence URL. NetMirror, YoMovies, AniPm and YTS titles are fetched live from the upstream providers named below and are not distributed by this repository.

---

## Highlights

| Area | What you get |
| --- | --- |
| **Catalogue** | One merged index: 240 curated archive films (1903–2016, 410 stream sources, 124 subtitled titles) plus live NetMirror (`nf`, `pv`, `hs`), YoMovies, AniPm and YTS pools. Catalogue meta reports ~380 titles across 7 sources at steady state; baked archive data loads instantly from `server/data/catalog.json`. |
| **Interface** | Netflix-style streaming design: near-black canvas, signature red accent, XstreamOne wordmark and gradient X icon, transparent-to-solid header with expandable search and guest profile menu, 16:9 landscape cards, full-bleed title pages and a mobile bottom navigation bar. |
| **Home** | Auto-advancing billboard hero from the most popular titles across every source, Continue Watching, a genre strip, **All Titles** (popular) and **Newest Releases** rails, each round-robin interleaved across archive, NetMirror, YoMovies, AniPm and YTS. No per-source tabs, chips or rails. |
| **Browse & search** | One unified grid and debounced search across every source (title, director, genre, synopsis) with no source selector; genre / year / decade / runtime / rating filters, six sort orders, active-filter pills, clear-all, load-more pagination, shareable URLs and browser back/forward support. |
| **Film detail** | Full-bleed backdrop with a landscape key-art card, genre links, synopsis, About sidebar with facts table (director, runtime, audience, quality, subtitles, licence, date added), watchlist, share, archive-source link and a “More like this” rail. |
| **Custom player** | Play/pause, 10-second skip, drag-to-seek progress bar with buffered ranges and hover time tooltip, volume slider, mute, playback speed (0.5×–2×), quality switching that preserves position, WebVTT subtitles with language menu, Picture-in-Picture, fullscreen, auto-hiding controls, keyboard shortcuts, error recovery with retry/next-source, end screen with replay and up-next links, resume-where-you-left-off, and Media Session (OS/lock-screen) integration. |
| **Library** | Watchlist stored in `localStorage` under `xstreamone:*` keys with a live header badge; progress tracking across sessions; Continue Watching rail on the home page. Data saved under the earlier `orvessa:*`, `kuvio:*`, `reelhaven:*` or `bestone:*` keys migrates automatically on first load. |
| **Sources** | Three Cloudstream repositories listed for reference — **NetMirror**, **Phisher Repo** and the **Mega Repository**. 100+ providers are fetched and normalised server-side, browsable on `/sources` with live search and repository / language / type / status filters, per-repository pages, a same-origin icon proxy with generated fallbacks and an “Add to Cloudstream” button that copies the repo URL. The Sources page is metadata only; all watchable content lives in the unified catalogue. |
| **NetMirror content** | Real movies and series from the NewTV backend (Netflix, Prime Video, Disney+/Hotstar mirrors) play **in the browser**. The server resolves the rotating API base, rewrites every HLS master/variant playlist URI (including `URI="..."` attributes) to same-origin `/api/v1/sources/netmirror/hls/…` and `/hls-seg/…` routes, caches playlists for 5 minutes, propagates the page token, and sniffs segment content types (WebVTT, fMP4, MPEG-TS, raw audio/video). Direct NewTV JSON requests that fail (for example Vercel `bom1` getting an HTML 403 from `tv.imgcdn.kim`) fall back to an `r.jina.ai` GET relay whose wrapped body is unwrapped back to JSON. When the server cannot fetch the HLS master itself, the player fetches it directly from `tv.imgcdn.kim` (CORS `*`), rewrites its URIs to the same-origin URL-keyed `/api/v1/sources/netmirror/hls-url/…` and `/seg-url/…` routes, and feeds hls.js a blob manifest. The player uses the vendored **hls.js 1.5.17** whenever MSE is available and native HLS only on browsers without it. Series expose every episode as a labelled source (`S1 E1 · <title>`), switchable from the player's source menu. |
| **YoMovies content** | `server/sources-yomovies.mjs` scrapes the server-rendered **YoMovies** catalogue and resolves each download row to a direct MP4. `yomovies.exchange` and `yomovies.marketing` are kept as aliases but are currently dead at the Cloudflare origin (HTTP 521); `yomovies2.lat` (the domain the site itself declares official) is primary with `yomovie.casa` as fallback. Home/search parse cards; detail parses JSON-LD plus the info list and `y-dlrow` variants (`720P · WEB-DL · 3.64 GB`). Playback resolves `ymdl.store/download/<slug>?v=N` → `/go/<token>` → `go.moviesdl.site` → `dl1.moviesdl.site/…mp4?md5=…&expires=…` server-side, caches the signed URL until shortly before `expires`, and proxies Range requests locally or answers `302` to the signed CDN URL on Vercel (`redirectStreams`). Posters map `/img/t/<hash>` to the public TMDB CDN. |
| **Unified catalogue** | `server/unified.mjs` merges archive, NetMirror (`nf`, `pv`, `hs`), YoMovies, AniPm and YTS into one listing with round-robin interleaving for popular/relevance, explicit sorts (rating, newest, oldest, title, runtime, random), shared filters and stable source labels (`Internet Archive`, `NetMirror · Netflix` etc., `YoMovies`, `AniPm`, `YTS`). Home pools 24/source (10 min cache), search pools 16/source (5 min cache). |
| **Phisher Repo content** | Two reachable Phisher Repo providers are wired live: **AniPm** (anime browse, search, series detail with every episode/sub/dub; playback opens the provider's Settlar embed in a new tab because the embed refuses to be framed) and **YTS** (movie browse, search, details with torrent/magnet links; the player's external panel hands the magnet to the local torrent client). The Mega aggregate routes combine NetMirror + YoMovies + AniPm + YTS. |
| **Private inner API** | The single-page app is powered by an internal JSON/media API under `/api/v1`. It is **not a public API service**: there is no documentation page, no OpenAPI spec, no CORS and no cross-origin access. Requests need either the signed page token embedded in the HTML shell or a server-signed, HttpOnly, `SameSite=Strict` session cookie; cross-site fetch metadata is rejected and requests are rate-limited per IP. |
| **Hardening** | Strict CSP with `script-src 'self'`, `worker-src 'self' blob:` (for the hls.js worker), `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Referrer-Policy: same-origin`, locked-down `Permissions-Policy`, HSTS behind HTTPS, path-traversal protection and HTML escaping throughout. |

---

## Quick start

Requires **Node.js 20+** (tested on Node 24). There are no dependencies to install.

```bash
cd xstreamone
npm start                      # http://localhost:4321
npm run start:daemon           # same server, auto-restarted if it exits (logs in .run/server.log)
```

| URL | Purpose |
| --- | --- |
| `http://localhost:4321/` | XstreamOne web app |
| `http://localhost:4321/movies` | Browse, filter and search |
| `http://localhost:4321/movie/:id` | Film detail page |
| `http://localhost:4321/watch/:id` | Custom player |
| `http://localhost:4321/watchlist` | Saved films |

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4321` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `XSTREAMONE_CATALOG` | `server/data/catalog.json` | Path to an alternative catalogue file. The legacy names `ORVESSA_CATALOG`, `KUVIO_CATALOG`, `REELHAVEN_CATALOG` and `BESTO_CATALOG` are still honoured. |
| `XSTREAMONE_STREAM_MODE` | `proxy` (local) · `redirect` (Vercel) | `proxy` tunnels video through this server with Range support (archive and YoMovies sources). `redirect` answers `/stream` with a `302` to the upstream CDN — used automatically on Vercel because serverless Functions cannot proxy whole films reliably. |
| `API_RATE_LIMIT` | `900` | Maximum JSON API requests per minute per IP (0 disables). |
| `MEDIA_RATE_LIMIT` | `2400` | Maximum stream/poster/subtitle proxy requests per minute per IP (0 disables). |
| `PUBLIC_ORIGIN` | — | Optional public origin (e.g. `https://movies.example.com`) for deployments behind a proxy that rewrites `Host` and does not send `X-Forwarded-Host`. |
| `SESSION_SECRET` | random per process; auto-derived on Vercel | Key used to sign page tokens and session cookies. Set the same value on every process/instance when self-hosting behind a load balancer. On Vercel it is derived automatically from the deployment (`VERCEL_URL` + commit SHA + environment), so all Function instances of a deployment agree and rotating a deployment rotates the key. |

```bash
PORT=8080 npm start
npm run dev                    # node --watch
```

> **Upgrading from Orvessa, Kuvio, Reelhaven or BestOne.** Earlier releases shipped under those names. XstreamOne keeps full backwards compatibility: local watchlists, watch progress and player preferences are migrated from `orvessa:*`, `kuvio:*`, `reelhaven:*` and `bestone:*` to `xstreamone:*` on first load, and `ORVESSA_CATALOG`, `KUVIO_CATALOG`, `REELHAVEN_CATALOG` / `BESTO_CATALOG` continue to work.

The web app works without any external JavaScript, CSS, font or image requests: fonts are self-hosted, posters are proxied by the server, and all code is vanilla ES modules.

### Deploy on Vercel

The repository is a zero-build Vercel project; the included `vercel.json` wires it up, so importing the repo (Framework preset **Other**, Root Directory = repository root, no build command) is enough.

- **Static assets** in `public/` (`app.js`, `core.js`, `player.js`, `styles.css`, fonts, favicon) are served straight from Vercel's CDN.
- **Everything else** — `/`, extension-less page routes such as `/movies`, `/movie/:id`, `/watch/:id` (including dotted ids like `Night.Of.The.Living.Dead_1080p`), and all of `/api` + `/api/*` — is rewritten to the single Function at `api/index.mjs`. Missing files still return 404. `/index.html` redirects to `/`.
- **HTML shell & catalogue live in `server/data/`** (`index.html`, `catalog.json`), not in `public/`, and ship with the Function via `functions["api/index.mjs"].includeFiles`. That guarantees every page passes through the Function and gets a fresh signed page token and session cookie; the CDN can never serve an un-tokenised shell.
- **Multi-instance safe**: the token/cookie signing key is derived deterministically from the deployment (`VERCEL_URL` + commit SHA + environment, or an explicit `SESSION_SECRET`), so a token issued by one Function instance is accepted by every other instance and cold start of that deployment.
- **Streaming on Vercel**: because a serverless Function cannot proxy a 90-minute film reliably, `/api/v1/movies/:id/stream` and `/api/v1/sources/yomovies/stream/:slug` answer `302` to the archive.org / signed moviesdl.site CDN (`XSTREAMONE_STREAM_MODE=redirect`, automatic when `VERCEL=1`). Both CDNs support HTTP Range natively, so playback, seeking and quality switching keep working; posters, subtitles and all JSON stay same-origin through the Function. Locally and on any long-running Node host the identical routes proxy the stream byte-for-byte.
- **Headers & CSP** for both the CDN files and the Function come from `vercel.json` (`headers`), matching the Node server: frame denial, CORP/COOP `same-origin`, `Referrer-Policy: same-origin`, HSTS and a CSP whose `media-src` additionally allows `https://archive.org`, `https://*.archive.org` and `https://*.moviesdl.site` for redirect-mode playback and whose `frame-src` allows the `https://vidsrc.si` backup player embed. The Function is pinned to the `bom1` region in `vercel.json`.
- **Environment variables** from the table above (for example `API_RATE_LIMIT`, `XSTREAMONE_CATALOG`) can be set in the Vercel project settings.

Verify the routing locally without a Vercel account by importing `api/index.mjs` as a plain Node HTTP handler — the test suite does exactly that (`Vercel Function entrypoint` tests).

---

## Privacy & protection

XstreamOne is a streaming website first. Its inner API exists only to serve the site's own pages, so it is deliberately closed to outside callers:

- **Signed page token + session cookie** — every HTML response embeds a fresh, HMAC-SHA256-signed 12-hour page token in `<meta name="xso-token">` and sets `xso_session`, an HttpOnly, `SameSite=Strict`, 12-hour cookie (`Secure` over HTTPS). Every `/api` and `/api/v1` request needs one of them: the token via `X-Xso-Token` or `?xso_token=`, or the cookie. Missing, forged, tampered or expired credentials receive `401 SESSION_REQUIRED`. The page token is how JSON calls and media tags (`<img>`, `<video>`, `<track>`) keep working even when cookies are blocked or stripped.
- **Proxy & preview friendly** — because the page token is read from the HTML shell, the site keeps working inside third-party iframe previews, cookie-less webviews and reverse proxies that rewrite `Host` or drop `Sec-Fetch-*` headers. When cookies are used in a cross-site iframe, the document response gets `SameSite=None; Secure` instead of `Strict`; cookie-only requests without `Sec-Fetch-Site` must match `Origin`/`Referer` against `Host`, `X-Forwarded-Host` or `PUBLIC_ORIGIN`.
- **Automatic recovery** — if the token or cookie is missing or stale (cached shell, cleared cookies, server restart, 12 h expiry), the app silently re-opens the shell for fresh credentials and retries once on `401`/`403`, so open tabs and SPA navigation keep working without a manual reload. Failed poster images refresh the token and reload once, and a single short retry covers a server that is restarting.
- **Same-origin only** — API requests that browsers mark `Sec-Fetch-Site: cross-site` or `same-site` are rejected with `403 CROSS_ORIGIN_BLOCKED` even with a valid token or cookie, and cookie-only requests with a mismatched `Origin`/`Referer` (or `Origin: null`) are rejected too. This stops other sites from embedding streams, posters or subtitles (hotlinking).
- **No public API surface** — no CORS headers (`Access-Control-Allow-Origin` is never sent and `OPTIONS` preflights are not supported), no OpenAPI document, no `/docs` page, no API links in the UI. Only `GET` and `HEAD` are allowed; anything else returns `405`.
- **Per-IP rate limits** — fixed-window counters in memory, separate for JSON API calls (default 900/min) and for stream/poster/subtitle proxy requests (default 2400/min, generous enough for fast browsing of image-heavy rails). Exceeding a limit returns `429 RATE_LIMITED` with `Retry-After`.
- **No credentials in data** — the catalogue contains only public archive metadata; no accounts, no cookies beyond the session token, no tracking scripts.
- **Response headers** — strict CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`; `media-src` allows only `'self'`, `blob:` and the archive.org CDN hosts needed by redirect-mode streaming), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Referrer-Policy: same-origin`, `Permissions-Policy` locking camera/microphone/geolocation/payment/usb, and `Strict-Transport-Security` when the request arrives over HTTPS. On Vercel the same headers are applied by `vercel.json` to both CDN files and the Function. API responses are marked `private`/`no-store`.
- **Input & upstream safety** — static file resolution blocks path traversal outside `public/`; every catalogue value interpolated into HTML is escaped; stream/poster/subtitle URLs are rebuilt from validated catalogue ids; upstream requests use a fixed `User-Agent`, timeouts for poster/subtitle calls and abort signals when a streaming client disconnects. Poster content must be a real image under 5 MB.

### How the site talks to its inner API

The browser loads the page, receives the signed page token and session cookie, and then calls same-origin endpoints (`X-Xso-Token` on JSON fetches, `?xso_token=` on posters, streams and subtitles). Nothing else can use them. For maintainers, the internal routes are:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/health` | Liveness probe: `{ ok, name, version, movies, uptimeSec }`. |
| `GET /api/v1/catalog` | Unified catalogue across archive, NetMirror, YoMovies, AniPm and YTS (`q`, `genre`, `year`, `decade`, `minRating`, `maxRuntime`, `sort`, `page`, `limit`). |
| `GET /api/v1/catalog/meta` | Unified facets: total, sources, genres, years, decades. |
| `GET /api/v1/catalog/random` | One random public title from any source. |
| `GET /api/v1/home` | Archive featured films, curated collections, top genres and stats (legacy archive view). |
| `GET /api/v1/movies` | List, search and filter (`q`, `genre`, `decade`, `year`, `minRating`, `maxRuntime`, `sort`, `page`, `limit`). |
| `GET /api/v1/movies/{id}` | Full detail with `sources` (same-origin `streamUrl`), `subtitles` and `related`. |
| `GET /api/v1/movies/{id}/related?limit=8` | Recommendations scored by shared genre, director and era. |
| `GET /api/v1/search?q=…` | Shorthand for `/movies?q=…`. |
| `GET /api/v1/genres` · `/years` · `/collections` · `/random` · `/stats` | Catalogue facets and aggregates. |
| `GET /api/v1/movies/{id}/stream?source=0` | Same-origin video proxy with HTTP `Range` support. |
| `GET /api/v1/movies/{id}/poster` | Archive poster or generated 16:9 SVG key art. |
| `GET /api/v1/movies/{id}/subtitles/{index}.vtt` | Subtitle track converted from SRT to WebVTT on the fly and cached. |

Raw archive URLs are not present in API JSON; the front end only requests same-origin `/stream`, `/poster` and `/subtitles` paths. A self-hosted server proxies streams itself; on Vercel the stream route responds `302` to the archive.org CDN (and the CSP allows media from archive.org only). Error responses use `{ "error": "…", "code": "…" }` with `400`, `401`, `403`, `404`, `405`, `429`, `500` or `502`.

---

## Player

The player (`public/player.js`) is built directly on `HTMLVideoElement`, with the vendored **hls.js 1.5.17** (`public/vendor/hls.min.js`, same-origin) loaded lazily for HLS sources on browsers without native HLS. It prefers hls.js whenever MSE is available and uses native playback only where hls.js is unsupported.

- **Transport:** play/pause (button, big centre button, click on video, `Space`/`K`), skip ±10 s (`←`/`→` or `J`/`L`, on-screen buttons), replay from the end screen.
- **Seeking:** pointer drag/click on the progress bar with a live time tooltip, buffered-range indicator, played marker, `0`–`9` keys jump to 0–90 %.
- **Quality:** every stream source is listed with its label and file size; switching reloads at the same position and restores playback state.
- **Speed:** 0.5×, 0.75×, 1×, 1.25×, 1.5×, 2×; persisted along with volume and mute state.
- **Subtitles:** language menu loaded from converted WebVTT tracks; `C` toggles captions on/off; tracks are re-applied after a quality switch.
- **Sound:** mute toggle, volume slider, `↑`/`↓` adjust in 5 % steps, `M` mutes; respects saved preferences.
- **Display:** fullscreen (`F` or double-click), Picture-in-Picture (`P`), auto-hiding controls after 2.8 s of inactivity, responsive layout that keeps the player and title together on screen.
- **Resilience:** a failed source is marked and the player automatically advances to the next healthy source (resuming near the last position) before showing the error overlay; when every source has failed, the overlay offers **Retry** and **Try another source**. The default pick reads the resolution token from labels such as `720P · WEB-DL · 3.64 GB` (preferring 720p, then 480p, 1080p). HLS errors retry the network load up to three times and call `recoverMediaError()` up to twice before falling back.
- **Resume & Continue Watching:** progress is saved every few seconds while playing, on pause, on tab hide and on navigation. Reloading resumes with a “Resumed from …” toast; the home page gains a Continue Watching rail with progress bars. Finishing a film clears its progress and shows an end screen with replay and up-next picks.
- **Media Session:** title, director, artwork and play/pause/seek actions are exposed to OS media controls and lock screens.
- **External sources:** provider streams that cannot play inside `<video>` (AniPm's Settlar embed, YTS magnet links) open a dedicated in-player panel: the player resolves the source route, shows the ready link and hands it to a new tab or the local torrent client. Episode/quality lists (including long-running anime with hundreds of episodes) stay scrollable in the quality menu.
- **Accessibility:** labelled buttons, `aria-pressed` on toggles, a slider role with `aria-valuenow`/`aria-valuetext` on the seek bar, visible focus rings, and a skip link. All motion is disabled under `prefers-reduced-motion`.

Keyboard shortcuts only fire when focus is not in a form field.

---

## Project structure

```
xstreamone/
├── api/
│   └── index.mjs             Vercel Function entrypoint (page routes + API)
├── vercel.json               Vercel routing, function bundle (server/data/**), headers/CSP
├── .vercelignore
├── package.json              zero dependencies; start / start:daemon / dev / build:catalog / test
├── README.md
├── scripts/
│   ├── build-catalog.mjs     rebuilds server/data/catalog.json from archive.org
│   └── serve-daemon.sh       self-restarting runner (npm run start:daemon)
├── server/
│   ├── index.mjs             Node entry point (PORT, HOST, XSTREAMONE_CATALOG, rate limits)
│   ├── app.mjs               request handler: token/session gate, private API, proxies, static + SPA fallback
│   ├── catalog.mjs           catalogue indexing, filtering, search, collections, stats, SRT→VTT
│   ├── repos.mjs             source-repository feeds: fetch, cache, normalise Cloudstream providers
│   ├── sources.mjs           NetMirror (NewTV) content adapter: home, search, detail, HLS proxy/rewrite/cache
│   ├── sources-phisher.mjs   Phisher Repo adapters (AniPm, YTS) and the Mega Repository aggregate
│   ├── sources-yomovies.mjs  YoMovies adapter: browse/search/detail HTML parsing and ymdl.store direct MP4 resolution
│   ├── unified.mjs           unified catalogue merging archive + NetMirror + YoMovies + AniPm + YTS (pooling, filters, sorts, random)
│   └── data/
│       ├── catalog.json      baked catalogue (240 films, ~390 KB)
│       └── index.html        HTML shell (app.js shell, sprite, header/footer/bottom nav) — tokenised per response
├── public/                   CDN-served static assets (no index.html)
│   ├── styles.css            XstreamOne streaming design system and responsive layout
│   ├── core.js               formatting, storage, API client, page token, shared helpers
│   ├── player.js             custom video player
│   ├── app.js                router, views, interactions
│   ├── favicon.svg
│   ├── vendor/hls.min.js     vendored hls.js 1.5.17 (same-origin, lazily loaded for HLS playback)
│   └── fonts/                self-hosted Anton + Inter (woff2)
└── test/
    └── api.test.mjs          96 Node tests against a fixture catalogue + mock Range upstream + mock repo/provider feeds
```

### Routing

Client-side routes handled by `public/app.js` (the server serves the shell from `server/data/index.html` for `/`, `/index.html` and every SPA route, including dotted film ids):

`/` · `/movies` · `/movie/:id` · `/watch/:id` · `/sources` · `/sources/:repo` · `/watchlist` · anything else → 404 page.

---

## Source repositories

XstreamOne integrates three Cloudstream repositories so every provider they expose is browsable in one place:

| Repo | Feed | What it adds |
| --- | --- | --- |
| **NetMirror** | `Sushan64/NetMirror-Extension` → `builds/Netflix.json` | Netflix, Prime Video and Disney+ Hotstar content in multiple languages |
| **Phisher Repo** | `phisher98/cloudstream-extensions-phisher` → `builds/repo.json` | 100+ providers for movies, series, anime, cartoons and more |
| **Mega Repository** | `self-similarity/MegaRepo` → `builds/repo.json` | One plugin that pulls in every repository at once |

How it works:

- `server/repos.mjs` fetches each repository manifest and its `plugins.json` lists **server-side** (the browser never talks to GitHub directly), caches the result in memory for six hours and normalises every provider: id, name, description, language + label, content types, status, version, authors, icon and repository URLs.
- If an upstream feed fails, the previous snapshot keeps being served (marked `stale`) until the next successful refresh.
- Provider icons are proxied through `/api/v1/repos/icons/:id` so images stay same-origin under the strict CSP; providers without a usable icon get a generated SVG monogram.
- The front-end adds a **Sources** page (`/sources`) with repository cards, live search and repository / language / type / status filters, plus a per-repository page (`/sources/:repo`) and an “Add to Cloudstream” button that copies the repository JSON URL for pasting into the Cloudstream app.

### Sources API (private, same-origin)

| Route | Returns |
| --- | --- |
| `GET /api/v1/repos` | All three repositories with counts, languages and types |
| `GET /api/v1/repos/providers?q=&repo=&lang=&type=&status=&limit=&page=` | Filtered, paginated provider list |
| `GET /api/v1/repos/:key` | One repository with its full provider list |
| `GET /api/v1/repos/icons/:id` | Provider icon (proxied, cached, SVG fallback) |
| `GET /api/v1/home` | Now includes the repository summary under `repos` |

All routes inherit the existing session/page-token gate, same-origin checks and per-IP rate limits.

---

## NetMirror content (real movies & shows)

Beyond listing the repositories, XstreamOne **fetches actual movies and shows** from the NetMirror repository and serves them through its own API and player. `server/sources.mjs` talks to the NewTV backend the NetMirror provider uses (Netflix, Prime Video and Disney+/Hotstar mirrors):

- **Resolve** — the provider hides its API behind rotating base64 domains; the adapter calls `checknewtv.php`, decodes the returned `token_hash` and caches the real API base for 12 hours.
- **Relay fallback** — every NewTV JSON request tries the direct upstream first; if that fails (non-2xx or network error), it re-fetches the same URL through `https://r.jina.ai/<url>` and unwraps the JSON from the relay's Markdown envelope. This keeps NetMirror working from hosts whose egress gets an HTML 403 from `tv.imgcdn.kim` (notably Vercel's `bom1` region).
- **Home / search** — `main.php` (curated categories) and `search.php?s=` are enriched with `post.php` detail so every card carries a real title, year, genres, runtime, rating and poster.
- **Detail** — `post.php?id=` returns movies (`type=m`) or series (`type=t`), including episodes and seasons; series episodes are paginated via `episodes.php`.
- **Playback** — `player.php?id=` returns an HLS (`.m3u8`) link. The adapter rewrites every playlist URI — plain lines and `URI="..."` attributes, with relative URLs resolved against the playlist URL — to same-origin routes (`/api/v1/sources/netmirror/hls/:id?ott=&u=N` and `/hls-seg/:id?ott=&u=&s=M`), caches master/variant playlists for 5 minutes, propagates the page token (`xso_token`) into rewritten playlists, follows nested masters once, and treats direct media playlists as slot 0. Segments are content-sniffed (WebVTT, fMP4 `ftyp`, MPEG-TS `0x47`, raw audio/video, with extension fallbacks) because some NewTV CDNs mislabel MPEG-TS as `image/jpeg`.
- **Client master fallback** — when the server cannot fetch the master playlist (Vercel's `bom1` egress gets HTML 403 from `tv.imgcdn.kim`), the player calls `/api/v1/sources/netmirror/bootstrap/:id?ott=` to learn the master URL, fetches that master directly from `tv.imgcdn.kim` (which sends `Access-Control-Allow-Origin: *`), rewrites each URI to an absolute same-origin `/api/v1/sources/netmirror/hls-url/<base64url>` link and gives hls.js a blob manifest. `hls-url` and `seg-url` accept only HTTPS URLs on NewTV's CDN families (`*.freecdn*.top`, `*.nm-cdn*.top`, `*.imgcdn.kim`, `subscdn.top`), fetch them server-side with the provider `Referer`, and rewrite variant/audio/subtitle playlists into `/seg-url/…` links. The CSP allows `connect-src` for `'self'`, `blob:` and `https://tv.imgcdn.kim` for the master fetch.
- **Player** — `public/player.js` prefers the vendored `public/vendor/hls.min.js` (hls.js 1.5.17) whenever `Hls.isSupported()` (MSE) is true — Chromium advertises native HLS via `canPlayType` but its native pipeline cannot decode these streams — and falls back to native HLS only where MSE/hls.js is unavailable. hls.js runs with `enableWorker: true` (blob worker allowed by `worker-src 'self' blob:`), three network retries and two media recoveries before surfacing the error overlay.

NetMirror items use ids of the form `netmirror:<ott>:<id>` (ott is `nf`, `pv` or `hs`). They flow through the normal catalogue routes, so `/movie/:id`, `/watch/:id`, search, the watchlist and the home rails all work with them unchanged.

### Content API (private, same-origin)

| Route | Returns |
| --- | --- |
| `GET /api/v1/sources/netmirror/home?ott=&limit=` | Curated NetMirror movies/shows |
| `GET /api/v1/sources/netmirror/search?q=&ott=&limit=` | Live NetMirror search results |
| `GET /api/v1/sources/netmirror/movie/:id?ott=` | One title with episodes and an HLS `streamUrl` |
| `GET /api/v1/sources/netmirror/stream/:id?ott=` | 302 to the same-origin HLS playlist |
| `GET /api/v1/sources/netmirror/hls/:id?ott=&u=` | Rewritten HLS master/variant playlist |
| `GET /api/v1/sources/netmirror/hls-seg/:id?ott=&u=&s=` | Proxied HLS segment |
| `GET /api/v1/sources/netmirror/bootstrap/:id?ott=` | JSON `{ url, type }` for the master playlist (client master fallback) |
| `GET /api/v1/sources/netmirror/hls-url/<base64url>?xso_token=` | Server-fetched playlist rewritten to `hls-url`/`seg-url` links |
| `GET /api/v1/sources/netmirror/seg-url/<base64url>?xso_token=` | Server-fetched, content-sniffed HLS segment |
| `GET /api/v1/sources/image?u=` | Same-origin proxy for remote artwork |

On the website, NetMirror titles are part of the **single unified catalogue**: they appear in the home rails, the browse grid, search results, genre/year filters and random play alongside archive, AniPm and YTS titles. There is no separate NetMirror tab or source toggle, and the **Sources** page lists repository metadata only.

| Unified route | Returns |
| --- | --- |
| `GET /api/v1/catalog?q=&genre=&year=&decade=&minRating=&maxRuntime=&sort=&page=&limit=` | Merged, filtered, sorted and paginated titles across archive, NetMirror `nf`/`pv`/`hs`, AniPm and YTS |
| `GET /api/v1/catalog/meta` | Combined totals, genres, years, decades and per-source counts |
| `GET /api/v1/catalog/random` | One random public title from any source |

---

## Phisher Repo & Mega Repository content (AniPm, YTS)

The Phisher Repo ships 100+ Cloudstream plugins as compiled `.cs3` archives. Shipping all of them would mean reverse-engineering each provider and depending on third-party decrypt services that are frequently down, so XstreamOne wires the providers whose upstream APIs are reachable and stable directly, and aggregates them with NetMirror through the Mega Repository routes. `server/sources-phisher.mjs` implements them:

- **AniPm (`ani.pm`)** — browse (`/api/anime/browse`), live search (`/api/anime/search`), series detail (`/api/anime/series/:id`) with episodes, sub/dub flags, synopsis, score and artwork. Playback runs the provider's own handshake: `playback-bootstrap/settlar/:id?ep=&lang=` → `settlar/session?selection=…` → embed URL. The embed page forbids iframing (`frame-ancestors`) and rejects server-side fetches, so XstreamOne returns the signed embed URL and the player opens it in a new tab (it stays valid for the session).
- **YTS (`yts.bz`, with mirrors `movies-api.accel.li`, `yts.mx`)** — latest/popular movie list, search (`query_term`), details and torrent rows (2160p/1080p/720p/480p, size, seeds). YTS has no browser stream; each source resolves to a magnet link (built from the torrent hash) plus the torrent file URL, handed to the user's torrent client from the player's external-source panel.
- **Mega Repository** — the Mega repo is a single aggregate plugin; XstreamOne's `/api/v1/sources/mega/*` routes aggregate NetMirror + AniPm + YTS into one round-robin feed and delegate movie lookups to the matching adapter.

**Honest coverage:** the remaining ~100 Phisher Repo providers are listed on `/sources` (metadata fetched from the repo manifests) but are **not wired for content** — most are Cloudflare-blocked, depend on the defunct `enc-dec.app` decrypt service, or need per-provider reversing. Only AniPm and YTS actually fetch and resolve content today.

### Routes (private, same-origin)

| Route | Returns |
| --- | --- |
| `GET /api/v1/sources/phisher/providers` | The wired providers (AniPm, YTS) with descriptions |
| `GET /api/v1/sources/phisher/home?provider=all\|anipm\|yts&limit=` | Live sections per provider plus an interleaved `items` list |
| `GET /api/v1/sources/phisher/search?q=&provider=&limit=` | Live search across AniPm and YTS |
| `GET /api/v1/sources/phisher/movie/:provider/:id` | One item with `sources` (AniPm episodes → `EP n · SUB/DUB`, YTS torrents → `2160p bluray` …) |
| `GET /api/v1/sources/phisher/stream/:provider/:id?ep=&lang=&hash=` | `{ok, type:"embed"\|"magnet", url, …}` (no-store) |
| `GET /api/v1/sources/mega/home?limit=` · `/search?q=&limit=` | Mega Repository aggregate of NetMirror + Phisher sections |
| `GET /api/v1/sources/mega/movie/:id` | Resolves `netmirror:` or `phisher:` ids through the right adapter |
| `GET /api/v1/movies/phisher:…` | Catalogue-shaped detail for AniPm/YTS items (sources, poster/backdrop proxies, provider labels) |

Phisher ids use the form `phisher:<provider>:<rawId>` (e.g. `phisher:anipm:958`, `phisher:yts:59301`). AniPm artwork is proxied with the provider's `Referer`; YTS artwork is proxied through `/api/v1/sources/image`. Remote artwork that cannot be fetched falls back to generated SVG art, and unknown Series/Movie ids fail closed with `502 SOURCE_UNAVAILABLE`.

---

## YoMovies content (movies & web series, direct MP4)

`server/sources-yomovies.mjs` adds **YoMovies** as a live source with in-browser playback:

- **Domains** — `yomovies.exchange` and `yomovies.marketing` are kept first in the candidate list as aliases, but both currently fail at Cloudflare's origin (HTTP 521). The adapter falls through to `https://yomovies2.lat` (the only domain the site itself declares official) with `https://yomovie.casa` as a second fallback, caching the working base for six hours.
- **Browse / search** — server-rendered card HTML (`article.y-card`) is parsed into titles, years, quality badges and posters; `/img/t/<hash>` poster paths are rewritten to the public `https://image.tmdb.org/t/p/w500/<hash>` CDN.
- **Detail** — JSON-LD `Movie` gives title, year, genres, runtime, director, cast, language, synopsis and poster; the info list and `div.y-dlrow` rows become ranked quality variants (highest height first, `HD` rows ranked below numbered resolutions), labelled like `720P · WEB-DL · 3.64 GB`.
- **Playback** — each variant resolves `https://ymdl.store/download/<slug>?v=N` → `/go/<token>` → `go.moviesdl.site` → `dl1.moviesdl.site/…mp4?md5=…&expires=…`. The signed URL is cached until 90 seconds before its `expires` stamp. Locally the stream route proxies Range requests (`206 Partial Content`) byte-for-byte; on Vercel (`streamMode=redirect`) it answers `302` to the signed CDN URL and the CSP allows media from `https://*.moviesdl.site`.
- **Player** — YoMovies sources carry no `playMode`, so the in-app `<video>` element plays them directly; the default source picker prefers 720p from the label token.

YoMovies ids use the form `yomovies:<slug>`. Routes (private, same-origin):

| Route | Returns |
| --- | --- |
| `GET /api/v1/sources/yomovies/home?limit=&page=` | YoMovies home cards |
| `GET /api/v1/sources/yomovies/search?q=&limit=` | YoMovies search cards |
| `GET /api/v1/sources/yomovies/movie/:slug` | Parsed detail with ranked `variants` and `sources` |
| `GET /api/v1/sources/yomovies/stream/:slug?v=N` | Proxied Range MP4 (local) or `302` to the signed moviesdl URL (Vercel) |
| `GET /api/v1/movies/yomovies:<slug>` | Catalogue-shaped detail with same-origin source URLs |
| `GET /api/v1/movies/yomovies:<slug>/poster` | Poster JPEG proxy |

---

## Catalogue

`server/data/catalog.json` is generated by `scripts/build-catalog.mjs`:

```bash
npm run build:catalog                      # 240 films, 8 search pages
CATALOG_TARGET=120 CATALOG_PAGES=4 npm run build:catalog
```

The builder queries the Internet Archive advanced search API for movies with:

- an explicit `licenseurl` containing `publicdomain` or `creativecommons`;
- an MP4 derivative and membership in curated film collections (feature films, film noir, sci-fi/horror, classic cartoons, silent films, animation, westerns, comedy, mystery/crime);
- archive rating between 3.2 and 5, excluding Prelinger, AV Geeks and classic TV collections;
- a non-empty synopsis, canonical genre mapping, size sanity checks and a subject blocklist.

Each entry keeps: `id, title, year, genres, synopsis, director, runtime, rating, downloads, poster, sources[{label,height,width,size,url,fileName}], subtitles[{fileName,language,format,url}], license{name,url}, sourceUrl, added`. Up to three distinct resolutions are kept per film, preferring H.264/MPEG-4 files larger than 2 MB and excluding samples, trailers and previews.

The UI does not rely on the archive's 180×124 item thumbnails for layout: poster routes proxy the still when available and fall back to generated SVG key art, while cards apply a dark cinematic gradient with typographic titles.

Catalogue snapshots can drift as archive items change; if a stream or poster goes missing the server returns a clean `502`/fallback and the player offers retry or another source. Re-run `npm run build:catalog` to refresh.

---

## Tests

```bash
npm test
```

`test/api.test.mjs` uses Node's built-in test runner and starts throwaway servers: a mock Internet Archive upstream (with real Range handling, redirects, failing endpoints and a 300 KB deterministic video buffer), the XstreamOne app backed by a fixture catalogue, and mocked NetMirror/Phisher/YoMovies upstreams. It covers **98 tests**:

- **SRT→WebVTT** — commas, short fractions, missing hours, BOM/CRLF, pass-through.
- **Catalogue API** — health, summary shape, pagination/clamping, every filter and sort, search relevance, `/search` validation, detail/related/404s, genres, years, collections (including hiding sparse shelves), home feed, random, stats and licence breakdown.
- **Playback endpoints** — full stream proxying, `Range` → `206` with exact bytes/headers, upstream Range forwarding, redirects, suffix/open-ended ranges, `HEAD`, `404`/`502` error paths, poster upstream + SVG fallback caching, subtitle conversion and caching, upstream subtitle failure, and Vercel-style `redirect` stream mode (`302` to the archive source without proxying).
- **API protection** — session cookie attributes (HttpOnly, SameSite=Strict, Secure behind HTTPS), page token embedded in the HTML shell and accepted via header or `?xso_token=` without cookies, signed-token/cookie tampering rejection (a cookie value is not accepted as a page token), cross-site and foreign-origin blocking, host-rewriting proxy support via `Sec-Fetch-Site` and via the page token, `SameSite=None; Secure` cookies for cross-site iframes, multi-instance shared `SESSION_SECRET` acceptance (and rejection across different secrets), no CORS headers, GET/HEAD only, removal of the public OpenAPI route, per-IP rate limiting with `Retry-After`.
- **API surface** — private `/api` index, unknown routes, malformed percent-encoding, gzip compression.
- **Web app & static files** — index shell and security headers (CSP, CORP, COOP, frame denial, permissions policy, HSTS over HTTPS), MIME types for modules/CSS/fonts, SPA fallback routes (including dotted film ids such as `Night.Of.The.Living.Dead_1080p`), missing-asset 404s, path-traversal protection, gzip for HTML/JS, `HEAD`.
- **Vercel Function entrypoint** — `api/index.mjs` serves the tokenised shell for `/` and SPA routes, gates the API, handles the `/api/index.mjs` rewrite-destination fallback, and answers stream routes with a `302` to archive.org.
- **NetMirror, Phisher & Mega content** — mock NewTV, AniPm and YTS upstreams covering home/search/detail/stream for each provider, embed-session handshake and backup fallback, YTS magnet construction and invalid-hash rejection, poster proxies, the Mega aggregate and its search merge, and session-gate enforcement. A dedicated relay test makes direct NewTV calls return 403 HTML and verifies the `r.jina.ai` fallback unwraps the JSON and returns normalised items. The client-master relay suite checks master→`hls-url`, variant/audio/subtitle→`seg-url` rewriting with the page token, MPEG-TS/WebVTT sniffing, host allow-list rejection, the bootstrap route, and session-gate enforcement.
- **YoMovies** — mocked `yomovies2.lat`/`ymdl.store`/`moviesdl` upstreams covering dead alias fallback (521), home cards, search, detail JSON-LD + `y-dlrow` ranking, movie shaping and poster proxy, Range-proxied MP4 bytes with `206`, redirect-mode `302` to the signed URL, unified catalogue/meta/search inclusion, Mega section inclusion and session-gate enforcement.
- **Unified catalogue** — session gate, home merge and pagination across all sources, interleaved ordering, search across sources, shared filters, explicit sorts, combined meta and random selection.

The app was additionally verified end-to-end in Chromium (Playwright) across desktop (1440×900) and mobile (390×844): XstreamOne shell and branding, header search and profile menu, legacy storage migration, hero carousel, genre chips, unified home rails, browse filters/search/pagination/history across all sources with no source toggles, title pages for archive/NetMirror/AniPm/YTS, live archive playback, every player control and shortcut, quality switching, captions, fullscreen, Picture-in-Picture, resume/Continue Watching, My List, 404 (including dotted film ids), blocked external API access, cookie-free browsing (tokens only), automatic recovery after a live server restart and zero unexpected console errors. Live NetMirror verification covered: movie `netmirror:nf:20557937` playing in-app via hls.js (currentTime advancing, 1280×720, no decode error), series `netmirror:hs:1271337098` listing all 8 episodes in the player source menu and switching from S1 E1 to S1 E2 with playback advancing, playlist rewriting with no upstream host leaks, MPEG-TS segment sniffing and clean H.264 decode via ffmpeg, plus the AniPm external embed panel and YTS magnet panel with six quality variants.

Local Playwright verification additionally confirmed `yomovies:download-king-2026-hindi-hd-480p-720p-1080p` plays in the custom player: the detail route returns two ranked variants, the stream route proxies `206 video/mp4` Range bytes, and Chromium reaches `readyState 4` with `currentTime` advancing and the 720P source selected. A linkless YoMovies page (`yomovies:download-kgf-chapter-1-2018-hindi-dubbed-web-dl-480p-720p-1080p`) was also verified end-to-end: the runtime is converted from minutes to seconds (`PT2H36M` → `9360`, rendered as `2h 36m` / `2:36:00`), IMDb suggestion matching resolves `tt7838252`, the API appends a `Backup player` source (`playMode: 'iframe'`, `https://vidsrc.si/embed/movie/tt7838252`), and Chromium confirms the embedded player reaches `readyState 4` with `currentTime` advancing. KGF detail/watch pages hydrate a 10-title “More Like This” / Up Next rail from the unified catalogue and expose the backup player inside the same player shell with a source-switch control and new-tab escape hatch.

Deployed verification on `xstreamone.vercel.app` confirmed both paths: YoMovies playback (`302` to the signed `dl1.moviesdl.site` URL, Chromium `readyState 4`, 720P selected) and NetMirror playback (`netmirror:nf:82811466` master fetched in-browser, variant/audio/subtitle playlists and MPEG-TS segments proxied through the `bom1` Function, Chromium `readyState 4` with `currentTime` advancing).

**Honest limits:** NetMirror, YoMovies, AniPm and YTS depend on live third-party services — if their upstreams are down or change their APIs, those pools shrink or return `502` while the archive catalogue keeps working. `yomovies.exchange` and `yomovies.marketing` are currently dead at the Cloudflare origin (HTTP 521); YoMovies content is served from `yomovies2.lat` (official domain per the site) with `yomovie.casa` fallback. NetMirror's direct NewTV JSON calls get an HTML 403 from `tv.imgcdn.kim` on Vercel's `bom1` egress (and Edge `iad1`), so JSON requests fall back to the `r.jina.ai` relay (a third-party dependency that may rate-limit), while HLS playback relies on the browser fetching the master playlist directly from `tv.imgcdn.kim` before the same-origin proxy handles variants, audio, subtitles and segments; a client network that blocks `tv.imgcdn.kim` cannot play NetMirror there. Variant/audio playlists on `freecdn4.top`/`nm-cdn*.top` require the provider `Referer`, which the server proxy supplies. YoMovies playback depends on signed `moviesdl.site` URLs that expire; the Vercel `302` target was verified cross-IP with a Range request returning `206 video/mp4`, but every client network still depends on `dl1.moviesdl.site` being reachable. AniPm episodes cannot play inside the app because the upstream embed forbids iframing; they open in a new tab. YTS has no in-browser stream; it provides magnet/torrent handoff only. Of the 100+ Phisher Repo plugins listed on `/sources`, only AniPm and YTS are wired for content — the rest are Cloudflare-blocked, depend on the defunct `enc-dec.app` service, or need per-provider reversing. Linkless YoMovies titles (or titles whose signed `moviesdl.site` copy dies) fall back to an IMDb-matched title on the third-party `vidsrc.si` embed: the suggestion lookup is best-effort, obscure titles with no IMDb match or no active upstream server stay playable only when a direct YoMovies variant resolves, and the embed itself depends on `vidsrc.si` and its nested players remaining reachable. The deployed `xstreamone.vercel.app` only reflects this work after the commit is pushed and Vercel redeploys.

---

## Licence & attribution

XstreamOne's own code is provided as-is for demonstration. Films, posters and subtitles remain the work of their respective creators and are streamed from the Internet Archive under the public-domain or Creative Commons terms recorded in each film's `license` field and linked on the film page. Music and other third-party elements inside a film may carry additional restrictions noted by the archive item; check the item page before redistribution or commercial use.
