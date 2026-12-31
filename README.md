# Orvessa

[![CI](https://github.com/g72713752-ux/orvessa/actions/workflows/ci.yml/badge.svg)](https://github.com/g72713752-ux/orvessa/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-ffb224.svg)](LICENSE)

**Orvessa** — *open cinema, beautifully streamed* — is a complete, self-contained movie streaming site, REST API and custom in-browser player for a curated catalogue of **public-domain and Creative Commons films**. Every film streams from its original Internet Archive source, with its licence shown on the page. No accounts, no ads, no tracking, no npm dependencies.

> **A note on the source request.** The original brief referenced `yomovies.marketing`. That site distributes copyrighted films without a licence, so Orvessa does **not** scrape, mirror, link to or stream from it. Instead, Orvessa delivers the same feature set — hero carousel, trending and curated rails, genre browsing, search, filters, watchlist, continue watching, recommendations, multi-quality streaming, subtitle tracks, share links, random play and a documented API — from legally redistributable films on the Internet Archive. Every catalogue item is admitted only if its archive metadata carries an explicit public-domain or Creative Commons licence URL.

---

## Highlights

| Area | What you get |
| --- | --- |
| **Catalogue** | 240 curated films (1903–2016) across 19 genres, 410 stream sources, 124 subtitled titles. Baked into `data/catalog.json` for instant startup. |
| **Interface** | Netflix-style streaming design: near-black canvas, signature red accent, Orvessa wordmark and gradient O/play icon, transparent-to-solid header with expandable search and guest profile menu, 16:9 landscape cards, full-bleed title pages and a mobile bottom navigation bar. |
| **Home** | Auto-advancing billboard hero carousel (Play / More Info / My List), ranked **Top 10 Today** rail, genre chip strip, ten curated landscape-art rails (Trending Now, Newest Additions, Top Rated, Film Noir, Sci-Fi & Beyond, Gothic & Horror, Animation Classics, Westerns, The Silent Era, Quick Gems), Continue Watching and an API promo band. |
| **Browse & search** | Debounced full-text search (title, director, genre, synopsis), genre / decade / runtime / rating filters, six sort orders, active-filter pills, clear-all, load-more pagination, shareable URLs and browser back/forward support. |
| **Film detail** | Full-bleed backdrop with a landscape key-art card, genre links, synopsis, About sidebar with facts table (director, runtime, audience, quality, subtitles, licence, date added), watchlist, share, archive-source link and a “More like this” rail. |
| **Custom player** | Play/pause, 10-second skip, drag-to-seek progress bar with buffered ranges and hover time tooltip, volume slider, mute, playback speed (0.5×–2×), quality switching that preserves position, WebVTT subtitles with language menu, Picture-in-Picture, fullscreen, auto-hiding controls, keyboard shortcuts, error recovery with retry/next-source, end screen with replay and up-next links, resume-where-you-left-off, and Media Session (OS/lock-screen) integration. |
| **Library** | Watchlist stored in `localStorage` under `orvessa:*` keys with a live header badge; progress tracking across sessions; Continue Watching rail on the home page. Data saved under the earlier `kuvio:*`, `reelhaven:*` or `bestone:*` keys migrates automatically on first load. |
| **REST API** | 15 JSON/binary endpoints under `/api/v1`, CORS enabled, gzip, no keys or rate limits, live **Try it** console on `/docs`, and an OpenAPI 3.1 document at `/api/v1/openapi.json`. |
| **Robustness** | Same-origin stream proxy with HTTP Range support, poster proxy with generated 16:9 SVG key-art fallback, SRT → WebVTT conversion with caching, strict CSP and security headers, SPA fallback routing, responsive mobile layout with bottom navigation. |

---

## Quick start

Requires **Node.js 20+** (tested on Node 24). There are no dependencies to install.

```bash
cd orvessa
npm start                      # http://localhost:4321
```

| URL | Purpose |
| --- | --- |
| `http://localhost:4321/` | Orvessa web app |
| `http://localhost:4321/movies` | Browse, filter and search |
| `http://localhost:4321/docs` | API documentation with live “Try it” requests |
| `http://localhost:4321/api/v1` | REST API base URL |
| `http://localhost:4321/api/v1/openapi.json` | OpenAPI 3.1 specification |

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4321` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `ORVESSA_CATALOG` | `data/catalog.json` | Path to an alternative catalogue file. The legacy names `KUVIO_CATALOG`, `REELHAVEN_CATALOG` and `BESTO_CATALOG` are still honoured. |

```bash
PORT=8080 npm start
npm run dev                    # node --watch
```

> **Upgrading from Kuvio, Reelhaven or BestOne.** Earlier releases shipped under those names. Orvessa keeps full backwards compatibility: local watchlists, watch progress and player preferences are migrated from `kuvio:*`, `reelhaven:*` and `bestone:*` to `orvessa:*` on first load, and `KUVIO_CATALOG`, `REELHAVEN_CATALOG` / `BESTO_CATALOG` continue to work. The REST API shape is unchanged.

The web app works without any external JavaScript, CSS, font or image requests: fonts are self-hosted, posters are proxied by the server, and all code is vanilla ES modules.

---

## API reference

Base URL: `http://localhost:4321/api/v1` · Auth: none · Rate limit: none · CORS: `*` · Content: JSON (gzip when accepted).

### Catalogue

| Endpoint | Description |
| --- | --- |
| `GET /health` | Liveness probe: `{ ok, name, version, movies, uptimeSec }`. |
| `GET /home` | Everything the home page needs: `featured` (6 films with sources), `collections`, top `genres`, `stats`. |
| `GET /movies` | List, search and filter. Returns `{ page, limit, total, totalPages, hasMore, sort, applied, items }`. |
| `GET /movies/{id}` | Full detail: synopsis, director, licence, `sources` (with `streamUrl`), `subtitles` (with WebVTT `url`), `sourceUrl`, `related`. |
| `GET /movies/{id}/related?limit=8` | Recommendations scored by shared genre, director and era (max 24). |
| `GET /search?q=…` | Shorthand for `/movies?q=…`. `400 MISSING_QUERY` when `q` is absent. |
| `GET /genres` | `{ genres: [{ name, count }] }`, most common first. |
| `GET /years` | `{ years: [{ year, count }] }`, newest first. |
| `GET /collections` | Curated rails: `{ collections: [{ slug, title, subtitle, href, items }] }`. |
| `GET /random` | One random film (full detail). `Cache-Control: no-store`. |
| `GET /stats` | Totals and the public-domain / Creative Commons licence breakdown. |
| `GET /openapi.json` | OpenAPI 3.1 document for the whole API. |

#### `GET /movies` query parameters

| Parameter | Type | Notes |
| --- | --- | --- |
| `q` | string | Case-insensitive search across title, director, genre and synopsis. Defaults `sort` to `relevance`. |
| `genre` | string | Exact genre, case-insensitive (e.g. `Film Noir`). Unknown genres return zero results. |
| `year` | integer | Exact release year. |
| `decade` | string | `1950` or `1950s`. |
| `minRating` | number | Minimum audience rating (0–5). |
| `maxRuntime` | integer | Maximum runtime in seconds. |
| `sort` | enum | `popular` (default), `rating`, `newest`, `oldest`, `title`, `runtime`, `relevance`, `random`. |
| `page` | integer | Default `1`. |
| `limit` | integer | Default `24`, min `1`, max `60`. |

Filter params combine with AND semantics. Unrecognised params are ignored; `sort` falls back to `popular` (or `relevance` when `q` is present).

### Playback

| Endpoint | Description |
| --- | --- |
| `GET /movies/{id}/stream?source=0` | Same-origin proxy for the chosen source, streaming the upstream body with `Content-Type`, `Content-Length`, `Content-Range`, `ETag` and `Last-Modified` forwarded. Supports `Range` (including suffix and open-ended ranges → `206`), `HEAD`, and upstream redirects. `404 MOVIE_NOT_FOUND` / `404 SOURCE_NOT_FOUND` (out-of-range or non-integer `source`), `502 UPSTREAM_UNAVAILABLE`. |
| `GET /movies/{id}/poster` | Poster artwork: the archive image when available, otherwise generated SVG key art. Cached in memory. |
| `GET /movies/{id}/subtitles/{index}.vtt` | Subtitle track converted from SRT to WebVTT on the fly (handles comma decimals, 1–3 fractional digits, hour-less timestamps, BOM and CRLF), then cached. `404 SUBTITLE_NOT_FOUND`, `502 UPSTREAM_UNAVAILABLE`. |

Raw archive URLs are never exposed in the API; clients only see same-origin `/stream`, `/poster` and `/subtitles` paths.

### Errors

```json
{ "error": "Movie not found", "code": "MOVIE_NOT_FOUND" }
```

| Status | When |
| --- | --- |
| `400` | Missing `q` on `/search`, or malformed percent-encoding in a path id (`BAD_REQUEST`). |
| `404` | Unknown movie / source / subtitle / API route. |
| `405` | Non-GET/HEAD method on API routes (with `Allow: GET, HEAD, OPTIONS`). |
| `502` | Archive upstream unavailable or returned an error. |
| `500` | Unexpected server error. |

`OPTIONS` on API routes returns `204` with CORS preflight headers (`Range` is allowed).

### Examples

```bash
# Highest rated film noir
curl -s "http://localhost:4321/api/v1/movies?genre=Film%20Noir&sort=rating&limit=3"

# Inspect one film (sources + subtitles + related)
curl -s "http://localhost:4321/api/v1/movies/his_girl_friday"

# Grab the first 1 MB of a stream with a Range request
curl -r 0-1048575 -o clip.mp4 "http://localhost:4321/api/v1/movies/his_girl_friday/stream?source=0"

# Converted WebVTT subtitles
curl -s "http://localhost:4321/api/v1/movies/his_girl_friday/subtitles/0.vtt"
```

```js
const res = await fetch('http://localhost:4321/api/v1/movies?genre=Sci-Fi&sort=rating&limit=3');
const { items, total, hasMore } = await res.json();
console.log(total, items.map((m) => `${m.title} (${m.year})`));
```

```html
<video controls playsinline src="http://localhost:4321/api/v1/movies/his_girl_friday/stream?source=0">
  <track kind="subtitles" srclang="en" label="English" default
         src="http://localhost:4321/api/v1/movies/his_girl_friday/subtitles/0.vtt">
</video>
```

---

## Player

The player (`public/player.js`) is built directly on `HTMLVideoElement` — no third-party player library.

- **Transport:** play/pause (button, big centre button, click on video, `Space`/`K`), skip ±10 s (`←`/`→` or `J`/`L`, on-screen buttons), replay from the end screen.
- **Seeking:** pointer drag/click on the progress bar with a live time tooltip, buffered-range indicator, played marker, `0`–`9` keys jump to 0–90 %.
- **Quality:** every stream source is listed with its label and file size; switching reloads at the same position and restores playback state.
- **Speed:** 0.5×, 0.75×, 1×, 1.25×, 1.5×, 2×; persisted along with volume and mute state.
- **Subtitles:** language menu loaded from converted WebVTT tracks; `C` toggles captions on/off; tracks are re-applied after a quality switch.
- **Sound:** mute toggle, volume slider, `↑`/`↓` adjust in 5 % steps, `M` mutes; respects saved preferences.
- **Display:** fullscreen (`F` or double-click), Picture-in-Picture (`P`), auto-hiding controls after 2.8 s of inactivity, responsive layout that keeps the player and title together on screen.
- **Resilience:** a failed source shows a clear overlay with **Retry** and **Try another source** (hidden when no alternative exists); a toast announces the interruption; the next source resumes near the last position.
- **Resume & Continue Watching:** progress is saved every few seconds while playing, on pause, on tab hide and on navigation. Reloading resumes with a “Resumed from …” toast; the home page gains a Continue Watching rail with progress bars. Finishing a film clears its progress and shows an end screen with replay and up-next picks.
- **Media Session:** title, director, artwork and play/pause/seek actions are exposed to OS media controls and lock screens.
- **Accessibility:** labelled buttons, `aria-pressed` on toggles, a slider role with `aria-valuenow`/`aria-valuetext` on the seek bar, visible focus rings, and a skip link. All motion is disabled under `prefers-reduced-motion`.

Keyboard shortcuts only fire when focus is not in a form field.

---

## Project structure

```
orvessa/
├── package.json              zero dependencies; start / dev / build:catalog / test
├── README.md
├── data/
│   └── catalog.json          baked catalogue (240 films, ~390 KB)
├── scripts/
│   └── build-catalog.mjs     rebuilds data/catalog.json from archive.org
├── server/
│   ├── index.mjs             entry point (PORT, HOST, ORVESSA_CATALOG)
│   ├── app.mjs               HTTP server: API, stream/poster/subtitle proxies, static + SPA fallback
│   ├── catalog.mjs           catalogue indexing, filtering, search, collections, stats, SRT→VTT
│   └── openapi.mjs           OpenAPI 3.1 document builder
├── public/
│   ├── index.html            app shell, icon sprite, header/footer/bottom nav
│   ├── styles.css            Orvessa streaming design system and responsive layout
│   ├── core.js               formatting, storage, API client, shared helpers
│   ├── player.js             custom video player
│   ├── app.js                router, views, interactions
│   ├── favicon.svg
│   └── fonts/                self-hosted Anton + Inter (woff2)
└── test/
    └── api.test.mjs          35 Node tests against a fixture catalogue + mock Range upstream
```

### Routing

Client-side routes handled by `public/app.js` (the server serves `index.html` for any extension-less path):

`/` · `/movies` · `/movie/:id` · `/watch/:id` · `/watchlist` · `/docs` · anything else → 404 page.

### Security

- Content-Security-Policy: `default-src 'self'` (plus `data:`/`blob:` for images and media, inline styles for dynamic bars). No inline scripts, no third-party origins.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: SAMEORIGIN`, `Permissions-Policy` locking camera/microphone/geolocation.
- Static file resolution blocks path traversal outside `public/` (verified by tests).
- All catalogue data interpolated into HTML is escaped; stream/poster/subtitle URLs are rebuilt from validated catalogue ids.
- Upstream fetches use a fixed `User-Agent`, timeouts for poster/subtitle calls, and abort signals when a streaming client disconnects.

---

## Catalogue

`data/catalog.json` is generated by `scripts/build-catalog.mjs`:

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

Catalogue snapshots can drift as archive items change; if a stream or poster goes missing the API returns a clean `502`/fallback and the player offers retry or another source. Re-run `npm run build:catalog` to refresh.

---

## Tests

```bash
npm test
```

`test/api.test.mjs` uses Node's built-in test runner and starts two throwaway servers: a mock Internet Archive upstream (with real Range handling, redirects, failing endpoints and a 300 KB deterministic video buffer) and the Orvessa app backed by a fixture catalogue. It covers **35 tests**:

- **SRT→WebVTT** — commas, short fractions, missing hours, BOM/CRLF, pass-through.
- **Catalogue API** — health, summary shape, pagination/clamping, every filter and sort, search relevance, `/search` validation, detail/related/404s, genres, years, collections (including hiding sparse shelves), home feed, random, stats and licence breakdown.
- **Playback endpoints** — full stream proxying, `Range` → `206` with exact bytes/headers, upstream Range forwarding, redirects, suffix/open-ended ranges, `HEAD`, `404`/`502` error paths, poster upstream + SVG fallback caching, subtitle conversion and caching, upstream subtitle failure.
- **API surface** — `/api` index, OpenAPI document shape, `404`/`405`/`OPTIONS`, malformed percent-encoding, gzip compression.
- **Web app & static files** — index shell and security headers, MIME types for modules/CSS/fonts, SPA fallback routes, missing-asset 404s, path-traversal protection, gzip for HTML/JS, `HEAD`.

The app was additionally verified end-to-end in Chromium (Playwright) across desktop (1440×900) and mobile (390×844): Orvessa shell and API branding, header search and profile menu, legacy storage migration, hero carousel, Top 10 Today and rails, genre chips, browse filters/search/pagination/history, title page, live archive playback, every player control and shortcut, quality switching, captions, fullscreen, Picture-in-Picture, resume/Continue Watching, My List, docs “Try it”, 404, and zero console errors.

---

## Licence & attribution

Orvessa's own code is provided as-is for demonstration. Films, posters and subtitles remain the work of their respective creators and are streamed from the Internet Archive under the public-domain or Creative Commons terms recorded in each film's `license` field and linked on the film page. Music and other third-party elements inside a film may carry additional restrictions noted by the archive item; check the item page before redistribution or commercial use.
