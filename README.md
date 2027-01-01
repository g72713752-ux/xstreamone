# XstreamOne

[![CI](https://github.com/g72713752-ux/xstreamone/actions/workflows/ci.yml/badge.svg)](https://github.com/g72713752-ux/xstreamone/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-ffb224.svg)](LICENSE)

**XstreamOne** is a self-contained movie and series streaming site with a custom in-app player. Its catalogue merges live **NetMirror** (Netflix, Prime Video, Disney+/Hotstar), **YoMovies**, **AniPm** and **YTS** feeds into one unified home page, browse grid, search index and detail/watch flow. Every title plays in-app: NetMirror and YTS route to IMDb-matched `vidfast.vc` embeds, YoMovies resolves direct MP4s through its download handshake, and AniPm opens its signed embed. No accounts, no ads, no tracking, no torrent handoff, no npm dependencies.

**Live:** [xstreamone.vercel.app](https://xstreamone.vercel.app) · **Repo:** [github.com/g72713752-ux/xstreamone](https://github.com/g72713752-ux/xstreamone)

---

## Highlights

| Area | What you get |
| --- | --- |
| **Catalogue** | One live merged index across NetMirror (`nf`, `pv`, `hs`), YoMovies, AniPm and YTS. Nothing is baked or shipped as a static data file — every list comes from the upstream adapters with in-memory caching. |
| **Interface** | YoMovies-inspired layout: white header with wordmark, tagline and light search box, blue uppercase navigation bar, dark navy body, blue section bars, 5-column portrait poster grid with rating/quality badges, green-edged intro box, centered poster frame, Watch Links quality cards, info table, synopsis and a Recent Posts sidebar on detail pages. |
| **Home** | Intro panel, Continue Watching (local progress), Browse by Genre chips, **Trending Now** and **Latest Releases** grids. No per-source tabs, chips or rails. |
| **Browse & search** | One unified grid and debounced search across every source with no source selector; genre / year / decade / runtime / rating filters, sort orders, active-filter pills, clear-all, load-more pagination, shareable URLs and browser history support. |
| **Detail** | Breadcrumb, title, share row (WhatsApp, Telegram, Facebook, X, copy link), intro box, poster frame, **Watch Links** buttons and quality cards, **Movie Details** table, synopsis, You May Also Like grid and a sidebar of recent titles. |
| **Custom player** | Play/pause, 10-second skip, drag-to-seek progress bar with buffered ranges and hover tooltip, volume, mute, speed, source switching, WebVTT subtitles, Picture-in-Picture, fullscreen, auto-hiding controls, keyboard shortcuts, error recovery, end screen, resume and Media Session integration. In-app iframe mode for vidfast embeds and embed mode for AniPm. |
| **Library** | Watchlist and progress stored in `localStorage` under `xstreamone:*`; live header badge; Continue Watching on the home page. Data saved under legacy `orvessa:*`, `kuvio:*`, `reelhaven:*` or `bestone:*` keys migrates automatically. |
| **Sources** | Three Cloudstream repositories listed for reference — **NetMirror**, **Phisher Repo** and the **Mega Repository** — with provider metadata, search, filters, per-repository pages, a same-origin icon proxy and an Add to Cloudstream button. The Sources page is metadata only; watchable content lives in the unified catalogue. |

---

## Live sources

### NetMirror — real film playback

`server/sources.mjs` talks to the NewTV backend behind the NetMirror provider. The upstream HLS copies are ~10-minute promos, not the feature film, so the app does not use them as the primary player:

- **Primary** — every movie and series title is matched to an IMDb id through the shared matcher in `server/imdb.mjs` and shaped into a `playMode: 'iframe'` source pointing at `https://vidfast.vc/movie/<tt>` or `/tv/<tt>/<season>/<episode>`. Series list one source per episode (`S1 E1 · Pilot`).
- **Fallback** — when no IMDb match exists, the original same-origin HLS chain stays available: the adapter resolves the rotating NewTV API base via `checknewtv.php`, fetches `player.php`, rewrites every playlist URI to `/api/v1/sources/netmirror/hls/...` and `/hls-seg/...`, caches playlists for five minutes, propagates the page token and sniffs segment content types. The player loads hls.js 1.5.17 (<code>public/vendor/hls.min.js</code>) when MSE is available.
- **Relay fallback** — failed direct NewTV JSON requests are retried through `https://r.jina.ai/<url>` and unwrapped.

NetMirror ids look like `netmirror:<ott>:<id>` (`ott` = `nf`, `pv` or `hs`).

### YoMovies — direct MP4

`server/sources-yomovies.mjs` scrapes `yomovies2.lat` (official domain; `yomovie.casa` fallback; dead aliases are skipped) and resolves each download row to a signed MP4:

- **Detail** parses JSON-LD plus the info list and download rows into ranked quality variants.
- **Playback** runs the full download handshake server-side: `ymdl.store/download/<slug>?v=N` → `/go/<token>` → `drivenext` redirect → HTML interstitial that POSTs `/dl/generate_link.php?token=...` → signed `moviesdl.site` MP4 URL. The signed URL is cached until shortly before `expires`. Locally the stream route proxies Range requests; on Vercel it answers `302` to the signed CDN URL.
- **Fallback** — a title with no downloadable variants, or a dead signed URL, gets an IMDb-matched `vidfast.vc` iframe source (`label: 'Backup player'`, `playMode: 'iframe'`).

YoMovies ids look like `yomovies:<slug>`.

### AniPm and YTS (Phisher Repo)

`server/sources-phisher.mjs` implements the two reachable Phisher Repo providers:

- **AniPm** — browse, search and series detail with episodes, sub/dub flags and artwork. Playback resolves the provider's Settlar session handshake into a signed embed URL (`playMode: 'embed'`) opened in-app through the player's embed panel.
- **YTS** — movie list, search and details. Torrent rows are kept only as metadata; no magnet link is ever built or exposed. Every title resolves through the shared IMDb matcher to one `HD` `playMode: 'iframe'` source (`vidfast.vc/movie/<tt>`), so playback stays in the app. The stream route returns `{ ok, type: 'embed', provider: 'yts', url, imdbId, title }`.

The **Mega Repository** routes aggregate every NetMirror OTT section, both Phisher providers and YoMovies into one round-robin feed.

Phisher ids look like `phisher:<provider>:<rawId>` (for example `phisher:anipm:958`, `phisher:yts:59301`).

### Unified catalogue

`server/unified.mjs` merges NetMirror (`nf`, `pv`, `hs`), AniPm, YTS and YoMovies into one listing. Popular and relevance keep a round-robin interleave so every source is represented up front; explicit sorts (`rating`, `newest`, `oldest`, `title`, `runtime`, `random`, `relevance`) and shared filters run across the whole merged pool. No Internet Archive code, data, routes or labels remain anywhere in the project.

---

## Quick start

Requires **Node.js 20+** (tested on Node 24). There are no dependencies to install.

```bash
cd xstreamone
npm start                      # http://localhost:4321
npm run start:daemon           # same server, auto-restarted, logs in .run/server.log
npm test                       # node --test test/*.test.mjs
```

| URL | Purpose |
| --- | --- |
| `http://localhost:4321/` | XstreamOne web app |
| `http://localhost:4321/movies` | Browse, filter and search |
| `http://localhost:4321/movie/:id` | Title detail |
| `http://localhost:4321/watch/:id` | Custom player |
| `http://localhost:4321/watchlist` | Saved titles |
| `http://localhost:4321/sources` | Repository metadata |

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4321` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `XSTREAMONE_STREAM_MODE` | `proxy` (local) · `redirect` (Vercel) | `proxy` tunnels YoMovies video through this server with Range support. `redirect` answers the stream route with a `302` to the signed CDN URL; used automatically on Vercel. |
| `API_RATE_LIMIT` | `900` | Maximum JSON API requests per minute per IP (0 disables). |
| `MEDIA_RATE_LIMIT` | `2400` | Maximum stream/poster proxy requests per minute per IP (0 disables). |
| `PUBLIC_ORIGIN` | — | Optional public origin for deployments behind a rewriting proxy. |
| `SESSION_SECRET` | random per process; auto-derived on Vercel | Key used to sign page tokens and session cookies. Set the same value on every instance behind a load balancer. |

### Deploy on Vercel

The repository is a zero-build Vercel project; `vercel.json` wires it up (Framework preset **Other**, Root Directory = repository root, no build command).

- Static assets in `public/` are served from the CDN.
- `/`, extension-less SPA routes and all of `/api` + `/api/*` rewrite to the single Function at `api/index.mjs`. `/index.html` redirects to `/`.
- The HTML shell lives in `server/data/index.html` and ships with the Function via `functions["api/index.mjs"].includeFiles`.
- Token/cookie signing keys derive from the deployment (`VERCEL_URL` + commit SHA + environment), so all Function instances agree and cold starts keep working.
- Security headers and CSP for CDN files and the Function come from `vercel.json`: same-origin default, `frame-src` limited to `'self'` and `https://vidfast.vc`, `media-src` limited to `'self'`, `blob:`, `https://*.moviesdl.site` and `https://*.googleusercontent.com`, `connect-src` limited to `'self'`, `blob:` and `https://tv.imgcdn.kim`.
- On Vercel the YoMovies stream route answers `302` to the freshly signed `moviesdl.site` URL rather than proxying the whole film through the serverless function.

---

## Privacy & protection

The inner API exists only to serve the site's own pages and is closed to outside callers:

- **Signed page token + session cookie** — every HTML response embeds a fresh HMAC-SHA256 page token in `<meta name="xso-token">` and sets `xso_session` (HttpOnly, `SameSite=Strict`, `Secure` over HTTPS, 12 hours). API and media requests accept either `X-Xso-Token`, `?xso_token=` or the cookie. Missing, forged, tampered or expired credentials get `401 SESSION_REQUIRED`.
- **Proxy & preview friendly** — token-authenticated requests work when cookies are blocked or stripped; cross-site iframe documents get `SameSite=None; Secure`.
- **Automatic recovery** — missing or stale credentials trigger one silent shell re-open and retry in the client.
- **Same-origin only** — `Sec-Fetch-Site: cross-site` or `same-site` requests and mismatched `Origin`/`Referer` are rejected with `403 CROSS_ORIGIN_BLOCKED`. No CORS headers, no OpenAPI document, only `GET` and `HEAD`.
- **Per-IP rate limits** — separate in-memory windows for JSON API calls and media proxy requests; exceeding a limit returns `429 RATE_LIMITED` with `Retry-After`.
- **Headers** — strict CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Referrer-Policy: same-origin`, locked-down `Permissions-Policy`, HSTS behind HTTPS. API responses are `private`/`no-store`.
- **Input & upstream safety** — path traversal blocked outside `public/`; all interpolated values escaped; upstream image proxies enforce content-type and size bounds; upstream requests use timeouts and abort signals.

### Internal routes

| Route | Purpose |
| --- | --- |
| `GET /api` | Private minimal index `{ name, version, private: true }`. |
| `GET /api/v1/health` | Liveness `{ ok, name, version, uptimeSec }`. |
| `GET /api/v1/catalog?q=&genre=&year=&decade=&minRating=&maxRuntime=&sort=&page=&limit=` | Unified catalogue across live sources. |
| `GET /api/v1/catalog/meta` | Totals, sources, genres, years and decades. |
| `GET /api/v1/catalog/random` | One random title from any source. |
| `GET /api/v1/movies/{id}` | Full detail with `sources`, subtitles, related and source metadata. |
| `GET /api/v1/movies/{id}/poster` | Poster proxy with generated SVG fallback. |
| `GET /api/v1/repos` · `/providers` · `/{key}` · `/icons/{id}` | Repository metadata API. |
| `GET /api/v1/sources/netmirror/{home,search,movie,stream,bootstrap,hls,hls-seg,hls-url,seg-url}` | NetMirror content, IMDb embed shaping and HLS fallback proxy. |
| `GET /api/v1/sources/phisher/{providers,home,search,movie,stream}` | AniPm and YTS content and in-app embed resolution. |
| `GET /api/v1/sources/yomovies/{home,search,movie,stream}` | YoMovies content, download resolution and Range proxy/redirect. |
| `GET /api/v1/sources/mega/{home,search,movie}` | Mega Repository aggregate. |
| `GET /api/v1/sources/image?u=` | Same-origin remote artwork proxy. |

Error responses use `{ "error": "…", "code": "…" }` with `400`, `401`, `403`, `404`, `405`, `429`, `500` or `502`.

---

## Player

`public/player.js` is built on `HTMLVideoElement` for direct streams, with hls.js for HLS and an iframe/embed panel for `playMode: 'iframe'` and `'embed'` sources.

- **Transport:** play/pause (`Space`/`K`), skip ±10 s (`←`/`→`/`J`/`L`), click video to toggle, replay from the end screen.
- **Seeking:** drag/click progress bar with buffered ranges and hover time tooltip; `0`–`9` jump to 0–90 %.
- **Sources:** every source is listed with its label and metadata; switching preserves position and playback state for `<video>` sources. Iframe and embed sources render inside the player shell with a source switcher and open-in-new-tab escape hatch.
- **Speed & sound:** 0.5×–2×, volume slider, mute (`M`), persisted preferences.
- **Subtitles:** converted WebVTT tracks when available; `C` toggles captions.
- **Display:** fullscreen (`F` or double-click), Picture-in-Picture (`P`), auto-hiding controls, responsive layout.
- **Resilience:** failed `<video>` sources are marked and skipped automatically; HLS errors retry network loads and media recovery before surfacing the error overlay with Retry and Try another source.
- **Resume:** progress is saved every few seconds, on pause, on hide and on navigation; Continue Watching appears on the home page.
- **Media Session:** title, artwork and play/pause/seek actions.
- **Accessibility:** labelled controls, `aria-pressed`, slider roles, visible focus rings, skip link, reduced-motion support.

---

## Project structure

```
xstreamone/
├── api/index.mjs             Vercel Function entrypoint
├── vercel.json               routing, function bundle, headers/CSP
├── package.json              zero dependencies; start / start:daemon / dev / test
├── scripts/serve-daemon.sh   self-restarting runner
├── server/
│   ├── index.mjs             Node entry point
│   ├── app.mjs               request handler: gate, private API, proxies, static + SPA fallback
│   ├── imdb.mjs              shared IMDb title matcher + vidfast embed URL builder
│   ├── catalog.mjs           SRT→VTT helper
│   ├── repos.mjs             Cloudstream repository metadata feeds
│   ├── sources.mjs           NetMirror/NewTV adapter + HLS proxy
│   ├── sources-phisher.mjs   AniPm, YTS and Mega aggregate adapters
│   ├── sources-yomovies.mjs  YoMovies scraper + download handshake + MP4 proxy
│   ├── unified.mjs           unified live catalogue (pooling, filters, sorts, random)
│   └── data/index.html       tokenised HTML shell
├── public/
│   ├── styles.css            base design system + YoMovies theme overrides
│   ├── core.js               formatting, storage, API client, shared helpers
│   ├── app.js                router, views, interactions
│   ├── player.js             custom player
│   ├── favicon.svg
│   ├── vendor/hls.min.js     vendored hls.js 1.5.17
│   └── fonts/                self-hosted Anton + Inter
└── test/api.test.mjs         Node test suite with mocked upstreams
```

Client-side routes: `/` · `/movies` · `/movie/:id` · `/watch/:id` · `/sources` · `/sources/:repo` · `/watchlist` · anything else → 404 page.

---

## Tests

```bash
npm test
```

`test/api.test.mjs` uses Node's built-in test runner and mocked upstreams (NewTV, AniPm, YTS, YoMovies/drivenext, repository manifests) with a 300 KB deterministic video buffer. **53 tests** cover:

- **SRT→WebVTT** conversion edge cases.
- **Shell, security and static files** — headers, CSP, session cookie attributes, page token acceptance/tampering, cross-origin blocking, shared `SESSION_SECRET`, rate limiting, gzip, HEAD, path traversal, SPA fallback, absence of archive/magnet wording and removed archive routes returning `404`.
- **Vercel Function entrypoint** — tokenised shell, API gate, SPA routes.
- **Repository API** — listing, provider filters and pagination, icon proxy and SVG fallback, session gate.
- **NetMirror** — home/search/detail shaping, IMDb-matched iframe playback for movies and series, HLS fallback for unmatched titles, same-origin HLS master/variant/segment routes, poster proxy, `r.jina.ai` relay fallback and URL-keyed HLS relay allow-list.
- **Phisher & Mega** — AniPm episodes and Settlar session handshake, YTS in-app iframe detail/stream with no magnet or torrent links, poster proxies, Mega aggregate sections/search and unified catalogue merge.
- **YoMovies** — detail JSON-LD and download rows, `generate_link.php` POST handshake, Range-proxied MP4 bytes (`206`), redirect-mode `302`, linkless-title iframe fallback, poster proxy and unified search inclusion.
- **Unified catalogue** — pagination, search, filters, explicit sorts, random and meta facets across every live source.

---

## Honest limits

- NetMirror, YoMovies, AniPm and YTS depend on live third-party services. If an upstream is down, blocks the host or changes its API, its pool shrinks or returns a clean `502` while the other sources keep working.
- NetMirror's real playback uses `vidfast.vc` embeds matched by IMDb id; upstream HLS is kept only as a fallback because those copies are ~10-minute promos. Obscure titles with no IMDb match fall back to the promo HLS or show an error.
- YoMovies playback depends on the `ymdl.store` / `drivenext` / `moviesdl.site` chain and signed URLs that expire; the resolver follows the current handshake and answers `302` on Vercel. Every client network still needs `moviesdl.site` reachable for direct variants.
- YTS titles use the shared IMDb matcher to reach the same in-app embed; a YTS title with no IMDb match returns `502` rather than a torrent handoff.
- AniPm embeds render inside the player shell; when the provider's embed refuses framing, the player exposes the signed link in the embed panel.
- Of the 100+ Phisher Repo plugins listed on `/sources`, only AniPm and YTS are wired for content; the rest are metadata only.
- `xstreamone.vercel.app` reflects this work only after the commit is pushed and Vercel redeploys.

---

## Licence

XstreamOne's own code is MIT licensed. Titles, artwork and streams remain the property of their respective rights holders and are fetched from the third-party sources named above; nothing is hosted by this repository.
