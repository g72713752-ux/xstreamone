// XstreamOne single-page application — router, views and interactions.
import {
  esc,
  icon,
  truncate,
  fmtClock,
  fmtRuntime,
  fmtSize,
  fmtCount,
  fmtDate,
  migrateLegacyStorage,
  getWatchlist,
  setWatchlist,
  isSavedId,
  getProgress,
  getProgressMap,
  progressPct,
  posterUrl,
  pickSummary,
  apiGet,
  toast,
  copyText,
  withToken,
} from './core.js';
import { initPlayer } from './player.js';

const app = document.getElementById('app');
const header = document.getElementById('site-header');
const headerSearch = document.getElementById('header-search');
const headerSearchInput = document.getElementById('header-search-input');
const headerSearchToggle = document.getElementById('header-search-toggle');
const headerSearchClose = document.getElementById('header-search-close');
const profile = document.getElementById('profile');
const profileBtn = document.getElementById('profile-btn');
const profileMenu = document.getElementById('profile-menu');
const randomBtn = document.getElementById('random-btn');
const navBadge = document.getElementById('nav-watchlist-count');

/* ==========================================================================
   Route lifecycle
   ========================================================================== */

let routeSeq = 0;
let cleanups = [];

function addCleanup(fn) {
  cleanups.push(fn);
}

function runCleanups() {
  for (const fn of cleanups.splice(0)) {
    try {
      fn();
    } catch (err) {
      console.error('[xstreamone] cleanup failed', err);
    }
  }
}

function currentPath() {
  return location.pathname.replace(/\/+$/, '') || '/';
}

function setTitle(title) {
  document.title = title;
}

function setActiveNav(path) {
  let key = '';
  if (path === '/') key = 'home';
  else if (path === '/movies') {
    const sp = new URLSearchParams(location.search);
    key = sp.get('sort') === 'newest' && !sp.get('q') && !sp.get('genre') ? 'new' : 'movies';
  } else if (path.startsWith('/movie/') || path.startsWith('/watch/')) key = 'movies';
  else if (path === '/sources' || path.startsWith('/sources/')) key = 'sources';
  else if (path === '/watchlist') key = 'watchlist';
  document.querySelectorAll('[data-nav]').forEach((el) => {
    const on = el.dataset.nav === key;
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}

function setHeaderSearchValue(value) {
  if (headerSearchInput) headerSearchInput.value = value || '';
}

function openHeaderSearch() {
  if (!headerSearch) return;
  closeProfileMenu();
  headerSearch.classList.add('open');
  if (headerSearchToggle) headerSearchToggle.setAttribute('aria-expanded', 'true');
}

function closeHeaderSearch({ clear = false } = {}) {
  if (!headerSearch) return;
  headerSearch.classList.remove('open');
  if (headerSearchToggle) headerSearchToggle.setAttribute('aria-expanded', 'false');
  if (clear) setHeaderSearchValue('');
}

function closeProfileMenu() {
  if (!profileMenu || !profileBtn) return;
  profileMenu.hidden = true;
  profileBtn.setAttribute('aria-expanded', 'false');
}

function toggleProfileMenu() {
  if (!profileMenu || !profileBtn) return;
  const open = profileMenu.hidden;
  if (open) closeHeaderSearch();
  profileMenu.hidden = !open;
  profileBtn.setAttribute('aria-expanded', String(open));
}

function navigate(href) {
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) {
    location.href = href;
    return;
  }
  history.pushState({}, '', url.pathname + url.search + url.hash);
  renderRoute();
}

async function renderRoute({ scroll = true } = {}) {
  const seq = ++routeSeq;
  runCleanups();
  closeHeaderSearch();
  closeProfileMenu();

  const path = currentPath();
  const parts = path
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });

  document.body.classList.toggle('home-route', path === '/');
  document.body.classList.toggle('watch-route', parts[0] === 'watch' && parts.length === 2);
  if (header) header.classList.remove('scrolled');

  setActiveNav(path);
  if (scroll) window.scrollTo(0, 0);
  if (path !== '/movies') setHeaderSearchValue('');

  if (path === '/') return renderHome(seq);
  if (path === '/movies') return renderBrowse(seq);
  if (parts[0] === 'movie' && parts.length === 2) return renderDetail(seq, parts[1]);
  if (parts[0] === 'watch' && parts.length === 2) return renderWatch(seq, parts[1]);
  if (path === '/sources') return renderSources(seq);
  if (parts[0] === 'sources' && parts.length === 2) return renderSourceDetail(seq, parts[1]);
  if (path === '/watchlist') return renderWatchlist(seq);
  return renderNotFound(seq);
}

/* ==========================================================================
   Shared view fragments
   ========================================================================== */

const movieCache = new Map();

function cacheMovie(movie) {
  if (!movie || !movie.id) return null;
  const summary = pickSummary(movie);
  if (!summary) return null;
  // Keep previously cached richer fields if any (summaries are already minimal).
  movieCache.set(summary.id, { ...(movieCache.get(summary.id) || {}), ...summary });
  return movieCache.get(summary.id);
}

function cacheMovies(list) {
  for (const movie of list || []) cacheMovie(movie);
}

function updateWatchlistBadge() {
  if (!navBadge) return;
  const count = getWatchlist().length;
  navBadge.textContent = String(count);
  navBadge.hidden = count === 0;
}

function syncSavedUI(id) {
  const saved = isSavedId(id);
  document.querySelectorAll('[data-save]').forEach((el) => {
    if (el.dataset.save !== id) return;
    el.classList.toggle('saved', saved);
    if (el.classList.contains('btn')) el.classList.toggle('active', saved);
    el.setAttribute('aria-pressed', String(saved));
    const use = el.querySelector('use');
    if (use) use.setAttribute('href', saved ? '#i-bookmark-fill' : '#i-bookmark');
    const label = el.querySelector('[data-save-label]');
    if (label) label.textContent = saved ? 'In My List' : 'My List';
    if (el.classList.contains('card-save')) {
      el.title = saved ? 'In My List' : 'Add to My List';
      el.setAttribute('aria-label', saved ? 'Remove from My List' : 'Add to My List');
    }
  });
}

function toggleSaved(id) {
  const list = getWatchlist();
  const existing = list.find((m) => m.id === id);
  if (existing) {
    setWatchlist(list.filter((m) => m.id !== id));
    syncSavedUI(id);
    updateWatchlistBadge();
    toast(`Removed “${truncate(existing.title || 'Film', 30)}” from My List`, '', 'trash');
    document.dispatchEvent(new CustomEvent('xstreamone:saved', { detail: { id, saved: false } }));
    return;
  }
  const progress = getProgress(id);
  const movie = movieCache.get(id) || progress?.summary || null;
  if (!movie) {
    toast('Could not save this film right now', 'error', 'info');
    return;
  }
  const summary = pickSummary(movie);
  setWatchlist([summary, ...list.filter((m) => m.id !== id)]);
  cacheMovie(summary);
  syncSavedUI(id);
  updateWatchlistBadge();
  toast(`Added “${truncate(summary.title, 30)}” to My List`, 'gold', 'bookmark-fill');
  document.dispatchEvent(new CustomEvent('xstreamone:saved', { detail: { id, saved: true } }));
}

function errorView(message) {
  return `<div class="container page"><div class="empty-state" style="margin-top:56px">
    <div class="empty-icon">${icon('info')}</div>
    <h3>Something went wrong</h3>
    <p>${esc(message)}</p>
    <div class="notfound-actions">
      <button type="button" class="btn btn-play" data-retry-route>${icon('replay')} Try again</button>
      <a class="btn btn-ghost" href="/" data-link>Go home</a>
    </div>
  </div></div>`;
}

function renderNotFound(seq) {
  if (seq !== routeSeq) return;
  setTitle('Page not found — XstreamOne');
  app.innerHTML = `<div class="container notfound">
    <div class="notfound-code">404</div>
    <h1>This scene is missing</h1>
    <p>The page or film you were looking for isn’t in the catalogue. Try a search, or head back to the home page.</p>
    <div class="notfound-actions">
      <a class="btn btn-play" href="/" data-link>${icon('home')} Back home</a>
      <a class="btn btn-ghost" href="/movies" data-link>${icon('grid')} Browse films</a>
    </div>
  </div>`;
}

function cardHtml(movie, opts = {}) {
  const m = cacheMovie(movie);
  if (!m) return '';
  const id = esc(m.id);
  const eid = encodeURIComponent(m.id);
  const saved = isSavedId(m.id);
  const pct = opts.progress ?? progressPct(m.id);
  const title = esc(m.title);
  const label = `${m.title}${m.year ? ` (${m.year})` : ''}`;
  const quality = m.quality || (m.sources && m.sources[0] && m.sources[0].label) || 'HD';
  const qualityTag = /^(?:4k|2160|1080|720|480|web|blu|hd)/i.test(String(quality)) ? String(quality).toUpperCase() : 'HD';
  const metaBits = [];
  if (m.year) metaBits.push(esc(String(m.year)));
  if (m.genres && m.genres[0]) metaBits.push(esc(m.genres[0]));
  if (m.runtime) metaBits.push(fmtRuntime(m.runtime));
  return `<article class="card${opts.rank ? ' card-ranked' : ''}" data-movie="${id}">
    <div class="card-poster">
      <img class="card-img" src="${esc(posterUrl(m.id))}" alt="${title} artwork" loading="lazy" decoding="async" width="600" height="900">
      ${m.rating ? `<span class="card-rating">${icon('star')} ${Number(m.rating).toFixed(1)}</span>` : ''}
      <button type="button" class="card-save${saved ? ' saved' : ''}" data-save="${id}" aria-pressed="${saved}" aria-label="${esc(saved ? `Remove ${label} from My List` : `Add ${label} to My List`)}" title="${saved ? 'In My List' : 'Add to My List'}">${icon(saved ? 'bookmark-fill' : 'bookmark')}</button>
      <span class="card-quality">${esc(qualityTag)}</span>
      <a class="card-link" href="/movie/${eid}" data-link aria-label="${esc(`${label} — details`)}"></a>
      <a class="card-play" href="/watch/${eid}" data-link aria-label="${esc(`Play ${label}`)}" title="Play now">${icon('play')}</a>
      ${pct > 0 ? `<div class="card-progress" title="${pct}% watched"><span style="width:${pct}%"></span></div>` : ''}
    </div>
    <div class="card-info">
      <h3 class="card-title"><a href="/movie/${eid}" data-link>${title}</a></h3>
      <div class="card-meta">${metaBits.join(' <span class="sep">·</span> ')}</div>
    </div>
  </article>`;
}

function railSectionHtml({ id, kicker, title, subtitle, href = null, linkLabel = 'Explore All', items, progressOverride = null, ranked = false }) {
  const cards = items
    .map((m, i) => {
      const bar = progressOverride ? progressOverride(m) : undefined;
      const card = cardHtml(m, bar !== undefined ? { progress: bar } : {});
      return ranked ? `<div class="top10-item"><span class="top10-rank" aria-hidden="true">${i + 1}</span>${card}</div>` : card;
    })
    .join('');
  return `<section class="home-section${ranked ? ' row-ranked' : ''}" aria-labelledby="${id}-title">
    <div class="section-head">
      <div class="section-head-left">
        <h2 class="section-title" id="${id}-title">${esc(title)}</h2>
        ${kicker ? `<span class="section-kicker">${esc(kicker)}</span>` : ''}
      </div>
      <div class="section-tools">
        ${subtitle ? `<span class="section-sub">${esc(subtitle)}</span>` : ''}
        ${href ? `<a class="section-link" href="${href}" data-link>${esc(linkLabel)} ${icon('chevron-right')}</a>` : ''}
      </div>
    </div>
    <div class="rail${ranked ? ' rail-ranked' : ''}" id="${id}">${cards}</div>
  </section>`;
}

/* ==========================================================================
   Home
   ========================================================================== */

async function renderHome(seq) {
  setTitle('XstreamOne — Watch Movies & Series Online');
  app.innerHTML = `<div class="home-skeleton">
    <div class="sk sk-hero"></div>
    <div class="sk-line-row"><div class="sk sk-line" style="width:220px;height:30px"></div></div>
    <div class="sk-cards">${'<div class="sk sk-card"></div>'.repeat(5)}</div>
    <div class="sk-line-row"><div class="sk sk-line" style="width:180px;height:30px"></div></div>
    <div class="sk-cards">${'<div class="sk sk-card"></div>'.repeat(5)}</div>
  </div>`;

  let popular;
  let newest;
  let meta;
  try {
    [popular, newest, meta] = await Promise.all([
      apiGet('/catalog?sort=popular&limit=30'),
      apiGet('/catalog?sort=newest&limit=20'),
      apiGet('/catalog/meta'),
    ]);
  } catch {
    if (seq !== routeSeq) return;
    app.innerHTML = errorView('The catalogue could not be loaded. Check that the server is running, then try again.');
    return;
  }
  if (seq !== routeSeq) return;

  const popularItems = (popular.items || []).filter((m) => m && m.id);
  const newestItems = (newest.items || []).filter((m) => m && m.id);
  cacheMovies(popularItems);
  cacheMovies(newestItems);

  const genres = Array.isArray(meta.genres) ? meta.genres : [];
  const sourceCount = Array.isArray(meta.sources) ? meta.sources.length : 0;

  const progressList = Object.values(getProgressMap())
    .filter((p) => p && p.summary && p.summary.id && p.currentTime > 5 && (!p.duration || p.currentTime < p.duration - 15))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const p of progressList) cacheMovie(p.summary);

  const continueRail = progressList.length
    ? railSectionHtml({
        id: 'rail-continue',
        title: 'Continue Watching',
        items: progressList.map((p) => p.summary),
        progressOverride: (m) => {
          const p = progressList.find((x) => x.summary.id === m.id);
          if (!p) return undefined;
          const d = p.duration || p.summary.runtime || 0;
          return d ? Math.min(100, Math.max(1, Math.round((p.currentTime / d) * 100))) : 1;
        },
      })
    : '';

  const intro = `<section class="ym-intro" aria-label="About XstreamOne">
      <h1 class="ym-intro-title">XstreamOne 2026 | Watch Movies, Series &amp; Anime Online</h1>
      <p class="ym-intro-text"><strong>XstreamOne</strong> is a free place to watch and stream the latest <strong>Hollywood, Bollywood, South Indian and dual-audio</strong> movies plus web series — in <strong>480p, 720p, 1080p and 4K</strong> and in one unified catalogue. Every title lists its language, quality and runtime up front, with same-day updates. No sign-up, no account, no ads. Browse ${sourceCount || 'every'} connected source${sourceCount === 1 ? '' : 's'} in one search.</p>
    </section>`;

  const genreStrip = genres.length
    ? `<section class="home-section genre-strip" aria-label="Browse by genre">
        <div class="section-head"><div class="section-head-left"><h2 class="section-title">Browse by Genre</h2></div></div>
        <div class="chips-scroll">
          ${genres.slice(0, 18).map((g) => `<a class="chip" href="/movies?genre=${encodeURIComponent(g.name)}" data-link>${esc(g.name)}</a>`).join('')}
        </div>
      </section>`
    : '';

  const allRail = popularItems.length
    ? railSectionHtml({
        id: 'rail-all',
        title: 'Trending Now',
        items: popularItems,
        href: '/movies',
        linkLabel: 'View All',
      })
    : '';

  const newestRail = newestItems.length
    ? railSectionHtml({
        id: 'rail-newest',
        title: 'Latest Releases',
        items: newestItems,
        href: '/movies?sort=newest',
        linkLabel: 'View All',
      })
    : '';

  const emptyState = !popularItems.length && !newestItems.length
    ? `<div class="home-body"><div class="empty-state">
        <div class="empty-icon">${icon('film')}</div>
        <h3>Nothing in the catalogue yet</h3>
        <p>The upstream sources did not return any titles. Try again in a moment.</p>
        <div class="notfound-actions"><button type="button" class="btn btn-play" data-retry-route>${icon('replay')} Try again</button></div>
      </div></div>`
    : '';

  app.innerHTML = (popularItems.length || newestItems.length)
    ? `<div class="home-body ym-home">
        ${intro}
        ${continueRail}
        ${genreStrip}
        ${allRail}
        ${newestRail}
      </div>`
    : emptyState;

  updateWatchlistBadge();
}

function heroSectionHtml() {
  return `<section class="hero" id="hero" aria-roledescription="carousel" aria-label="Featured film">
    <div class="hero-bg" id="hero-bg"></div>
    <div class="hero-bg-tint"></div>
    <div class="hero-inner">
      <div class="hero-slide" id="hero-slide"></div>
      <aside class="hero-card" id="hero-card" aria-hidden="true"></aside>
    </div>
  </section>`;
}

function initHero(featured) {
  const hero = document.getElementById('hero');
  const bg = document.getElementById('hero-bg');
  const slide = document.getElementById('hero-slide');
  const card = document.getElementById('hero-card');
  if (!hero || !slide) return;

  let index = 0;
  let timer = 0;
  let paused = false;

  function schedule() {
    clearInterval(timer);
    if (paused || featured.length < 2) return;
    timer = setInterval(() => {
      if (!document.hidden) paint(index + 1);
    }, 7000);
  }

  function paint(next) {
    index = ((next % featured.length) + featured.length) % featured.length;
    const m = featured[index];
    const eid = encodeURIComponent(m.id);
    bg.style.backgroundImage = `url("${posterUrl(m.id)}")`;
    const saved = isSavedId(m.id);
    const p = getProgress(m.id);
    const resume = p && p.currentTime > 5 && (!p.duration || p.currentTime < p.duration - 20) ? p.currentTime : 0;
    const lic = m.license && (typeof m.license === 'string' ? m.license : m.license.name);
    slide.innerHTML = `
      <div class="hero-eyebrow"><span class="hero-k" aria-hidden="true">K</span><span>Featured</span></div>
      <h1 class="hero-title">${esc(m.title)}</h1>
      <div class="hero-meta">
        ${m.rating ? `<span class="rating-badge">${icon('star')} ${Number(m.rating).toFixed(1)}</span>` : ''}
        ${m.year ? `<span>${m.year}</span>` : ''}
        ${m.runtime ? `<span>${fmtRuntime(m.runtime)}</span>` : ''}
        <span class="quality-pill">HD</span>
        ${m.sourceLabel ? `<span class="pill">${esc(m.sourceLabel)}</span>` : ''}
        ${lic ? `<span class="pill">${esc(lic)}</span>` : ''}
        ${(m.genres || []).slice(0, 3).map((g) => `<span class="dot"></span><span>${esc(g)}</span>`).join('')}
      </div>
      <p class="hero-synopsis">${esc(m.synopsis || 'A title from across the XstreamOne catalogue, ready to stream.')}</p>
      <div class="hero-actions">
        <a class="btn btn-play btn-lg" href="/watch/${eid}" data-link>${icon('play')} ${resume ? `Resume · ${fmtClock(resume)}` : 'Play'}</a>
        <a class="btn btn-info btn-lg" href="/movie/${eid}" data-link>${icon('info')} More Info</a>
        <button type="button" class="icon-btn hero-save" data-save="${esc(m.id)}" aria-pressed="${saved}" aria-label="${saved ? 'Remove from My List' : 'Add to My List'}" title="My List">${icon(saved ? 'bookmark-fill' : 'bookmark')}</button>
      </div>
      <div class="hero-controls">
        <button type="button" class="hero-arrow" data-hero="prev" aria-label="Previous featured film">${icon('chevron-left')}</button>
        <div class="hero-dots">${featured
          .map((f, i) => `<button type="button" class="hero-dot${i === index ? ' active' : ''}" data-hero="${i}" aria-label="Featured film ${i + 1}: ${esc(f.title)}"${i === index ? ' aria-current="true"' : ''}></button>`)
          .join('')}</div>
        <button type="button" class="hero-arrow" data-hero="next" aria-label="Next featured film">${icon('chevron-right')}</button>
      </div>`;

    if (card) {
      card.innerHTML = `
        <div class="hero-card-frame">
          <img src="${esc(posterUrl(m.id))}" alt="" width="600" height="338">
          <span class="hero-card-stamp">Featured</span>
          <span class="hero-card-play" aria-hidden="true">${icon('play')}</span>
        </div>
        <div class="hero-card-caption"><span>${esc(m.sourceLabel || 'Now streaming')}</span><strong>${m.year ? `${esc(String(m.year))} · ` : ''}${esc((m.genres || [])[0] || m.kind || 'HD')}</strong></div>`;
    }
    schedule();
  }

  hero.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-hero]');
    if (!btn) return;
    const v = btn.dataset.hero;
    if (v === 'prev') paint(index - 1);
    else if (v === 'next') paint(index + 1);
    else paint(Number(v));
  });

  const stop = () => {
    paused = true;
    clearInterval(timer);
  };
  const restart = () => {
    paused = false;
    schedule();
  };
  hero.addEventListener('mouseenter', stop);
  hero.addEventListener('mouseleave', restart);
  hero.addEventListener('focusin', stop);
  hero.addEventListener('focusout', restart);

  addCleanup(() => clearInterval(timer));
  paint(0);
}

/* ==========================================================================
   Browse
   ========================================================================== */

let catalogMetaPromise = null;

function getCatalogMeta() {
  if (!catalogMetaPromise) {
    catalogMetaPromise = apiGet('/catalog/meta')
      .then((d) => ({
        genres: Array.isArray(d.genres) ? d.genres : [],
        years: Array.isArray(d.years) ? d.years : [],
        sources: Array.isArray(d.sources) ? d.sources : [],
        total: Number(d.total) || 0,
      }))
      .catch((err) => {
        catalogMetaPromise = null;
        throw err;
      });
  }
  return catalogMetaPromise;
}

function browseSkeleton() {
  return `<div class="page"><div class="container">
    <div class="page-head">
      <div class="sk sk-line" style="height:12px;width:90px"></div>
      <div class="sk sk-line" style="height:46px;width:min(420px,70%);margin-top:14px"></div>
      <div class="sk sk-line w60"></div>
    </div>
    <div class="genre-chips" style="margin-top:22px">${'<div class="sk" style="width:96px;height:34px;border-radius:999px;flex:none"></div>'.repeat(6)}</div>
    <div class="sk" style="height:46px;border-radius:6px;margin:14px 0 30px"></div>
    <div class="grid">${'<div class="sk sk-card"></div>'.repeat(10)}</div>
  </div></div>`;
}

function runtimeLabel(value) {
  const map = { 1200: 'Under 20 min', 3600: 'Under 1 hour', 7200: 'Under 2 hours' };
  return map[value] || `Under ${Math.round(Number(value) / 60)} min`;
}

async function renderBrowse(seq) {
  setTitle('Browse everything — XstreamOne');
  app.innerHTML = browseSkeleton();

  const meta = await getCatalogMeta().catch(() => ({ genres: [], years: [], sources: [], total: 0 }));
  if (seq !== routeSeq) return;

  const genres = meta.genres;
  const years = meta.years.map((y) => y && typeof y === 'object' ? y.year : y).filter((y) => Number.isFinite(Number(y)));

  let loadedPage = 0;
  let loadSeq = 0;
  let qTimer = 0;

  const initial = new URLSearchParams(location.search);
  const initialQ = initial.get('q') || '';
  if (document.activeElement !== headerSearchInput) setHeaderSearchValue(initialQ);

  const decades = [...new Set(years.map((y) => Math.floor(y / 10) * 10))].sort((a, b) => a - b);
  const genreNames = new Set(genres.map((g) => g.name));
  const initialGenre = initial.get('genre') || '';
  const initialDecade = (initial.get('decade') || '').replace(/s$/i, '');
  const initialMinRating = Number(initial.get('minRating') || 0) >= 4;
  const initialRuntime = initial.get('maxRuntime') || '';
  const initialSort = initial.get('sort') || (initialQ ? 'relevance' : 'popular');
  const sortChoices = [
    ['relevance', 'Best match'],
    ['popular', 'Most popular'],
    ['rating', 'Top rated'],
    ['newest', 'Newest first'],
    ['oldest', 'Oldest first'],
    ['title', 'Title A–Z'],
    ['runtime', 'Shortest first'],
  ];

  app.innerHTML = `<div class="page">
    <div class="container">
      <div class="page-head">
        <div class="eyebrow">Browse</div>
        <h1 class="page-title" id="browse-title">Browse everything</h1>
        <p class="page-sub" id="browse-sub">Films, series and anime from every connected source in one catalogue.</p>
      </div>
      <div class="genre-chips" id="genre-chips" role="group" aria-label="Filter by genre">
        <button type="button" class="chip${initialGenre ? '' : ' active'}" data-genre-chip="" aria-pressed="${initialGenre ? 'false' : 'true'}">All genres</button>
        ${initialGenre && !genreNames.has(initialGenre) ? `<button type="button" class="chip active" data-genre-chip="${esc(initialGenre)}" aria-pressed="true">${esc(initialGenre)}</button>` : ''}
        ${genres.map((g) => `<button type="button" class="chip${g.name === initialGenre ? ' active' : ''}" data-genre-chip="${esc(g.name)}" aria-pressed="${g.name === initialGenre}">${esc(g.name)} <span>${g.count}</span></button>`).join('')}
      </div>
      <div class="filters" role="search" aria-label="Filter movies">
        <div class="field field-search">
          ${icon('search')}
          <input id="browse-q" class="input" type="search" placeholder="Search titles, directors, genres, synopses…" aria-label="Search movies" autocomplete="off" value="${esc(initialQ)}">
        </div>
        <select id="browse-decade" class="select" aria-label="Decade">
          <option value="">Any decade</option>
          ${decades.map((d) => `<option value="${d}"${String(d) === initialDecade ? ' selected' : ''}>${d}s</option>`).join('')}
        </select>
        <select id="browse-runtime" class="select" aria-label="Runtime">
          <option value="">Any length</option>
          <option value="1200"${initialRuntime === '1200' ? ' selected' : ''}>Under 20 min</option>
          <option value="3600"${initialRuntime === '3600' ? ' selected' : ''}>Under 1 hour</option>
          <option value="7200"${initialRuntime === '7200' ? ' selected' : ''}>Under 2 hours</option>
        </select>
        <button type="button" class="rating-toggle${initialMinRating ? ' active' : ''}" id="browse-rating" aria-pressed="${initialMinRating}">${icon('star')} 4.0+ rated</button>
        <select id="browse-sort" class="select" aria-label="Sort by">
          ${sortChoices.map(([value, label]) => `<option value="${value}"${value === initialSort ? ' selected' : ''}>${label}</option>`).join('')}
        </select>
        <button type="button" class="filter-clear" data-clear>Clear</button>
      </div>
      <div class="result-bar">
        <div id="result-summary" aria-live="polite"></div>
        <div class="active-filters" id="active-filters"></div>
      </div>
      <div id="browse-results"><div class="grid">${'<div class="sk sk-card"></div>'.repeat(12)}</div></div>
      <div class="load-more-wrap" id="browse-more"></div>
    </div>
  </div>`;

  const pageEl = app.querySelector('.page');
  const resultsEl = pageEl.querySelector('#browse-results');
  const moreEl = pageEl.querySelector('#browse-more');
  const summaryEl = pageEl.querySelector('#result-summary');
  const pillsEl = pageEl.querySelector('#active-filters');
  const qInput = pageEl.querySelector('#browse-q');
  const decadeSel = pageEl.querySelector('#browse-decade');
  const runtimeSel = pageEl.querySelector('#browse-runtime');
  const sortSel = pageEl.querySelector('#browse-sort');
  const ratingBtn = pageEl.querySelector('#browse-rating');
  const titleEl = pageEl.querySelector('#browse-title');
  const subEl = pageEl.querySelector('#browse-sub');

  function params() {
    return new URLSearchParams(location.search);
  }

  function syncHeaderFromUrl() {
    if (document.activeElement === headerSearchInput) return;
    setHeaderSearchValue(params().get('q') || '');
  }

  function syncControls() {
    const cur = params();
    const q = cur.get('q') || '';
    if (qInput.value !== q) qInput.value = q;
    const g = cur.get('genre') || '';
    pageEl.querySelectorAll('[data-genre-chip]').forEach((chip) => {
      const on = chip.dataset.genreChip === g;
      chip.classList.toggle('active', on);
      chip.setAttribute('aria-pressed', String(on));
    });
    decadeSel.value = (cur.get('decade') || '').replace(/s$/i, '');
    runtimeSel.value = cur.get('maxRuntime') || '';
    const sort = cur.get('sort') || (q ? 'relevance' : 'popular');
    if ([...sortSel.options].some((o) => o.value === sort)) sortSel.value = sort;
    const r = Number(cur.get('minRating') || 0) >= 4;
    ratingBtn.classList.toggle('active', r);
    ratingBtn.setAttribute('aria-pressed', String(r));
  }

  function headingFor(cur) {
    const q = cur.get('q') || '';
    const g = cur.get('genre') || '';
    const d = (cur.get('decade') || '').replace(/s$/i, '');
    const y = cur.get('year') || '';
    let title = 'Browse everything';
    let sub = 'Films, series and anime from NetMirror, YoMovies, AniPm and YTS — one catalogue, one search.';
    if (q) {
      title = `Results for “${q}”`;
      sub = 'Searching NetMirror, YoMovies, AniPm and YTS together.';
    } else if (g) {
      title = `${g} titles`;
      sub = `Every ${g} title across every connected source, ready to stream.`;
    } else if (y) {
      title = `Titles from ${y}`;
      sub = `Everything released in ${y} across every connected source.`;
    } else if (d) {
      title = `Titles of the ${d}s`;
      sub = `Cinema and series released between ${d} and ${Number(d) + 9}.`;
    }
    titleEl.textContent = title;
    subEl.textContent = sub;
    setTitle(`${title} — XstreamOne`);
  }

  function renderChrome(cur, total) {
    const pills = [];
    const add = (key, label) => {
      pills.push(`<span class="filter-pill">${esc(label)}<button type="button" data-clear-filter="${key}" aria-label="Remove filter ${esc(label)}">${icon('x')}</button></span>`);
    };
    if (cur.get('q')) add('q', `“${cur.get('q')}”`);
    if (cur.get('genre')) add('genre', cur.get('genre'));
    if (cur.get('decade')) add('decade', `${cur.get('decade').replace(/s$/i, '')}s`);
    if (cur.get('year')) add('year', cur.get('year'));
    if (Number(cur.get('minRating') || 0) >= 4) add('minRating', `${cur.get('minRating')}★ and up`);
    if (cur.get('maxRuntime')) add('maxRuntime', runtimeLabel(cur.get('maxRuntime')));
    pillsEl.innerHTML = pills.join('');
    if (total != null) {
      summaryEl.innerHTML = `<strong>${Number(total).toLocaleString('en-US')}</strong> ${cur.get('q') ? (total === 1 ? 'match' : 'matches') : (total === 1 ? 'title' : 'titles')}${pills.length ? '' : ' across every source'}`;
    } else {
      summaryEl.textContent = 'Loading titles…';
    }
  }

  async function loadResults({ reset = false, page = 1 } = {}) {
    const my = ++loadSeq;
    const cur = params();

    const req = new URLSearchParams();
    for (const key of ['q', 'genre', 'decade', 'year', 'minRating', 'maxRuntime', 'sort']) {
      const v = cur.get(key);
      if (v) req.set(key, v);
    }
    if (reset) loadedPage = 0;
    const pageToLoad = reset ? 1 : page;
    req.set('page', String(pageToLoad));
    req.set('limit', '24');

    if (reset) {
      resultsEl.innerHTML = `<div class="grid">${'<div class="sk sk-card"></div>'.repeat(12)}</div>`;
      moreEl.innerHTML = '';
      renderChrome(cur, null);
    } else {
      const btn = moreEl.querySelector('#load-more');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Loading…';
      }
    }

    let data;
    try {
      data = await apiGet(`/catalog?${req.toString()}`);
    } catch {
      if (seq !== routeSeq || my !== loadSeq) return;
      resultsEl.innerHTML = errorView('We couldn’t load the catalogue results. The server may be busy — try again.');
      moreEl.innerHTML = '';
      renderChrome(cur, null);
      return;
    }
    if (seq !== routeSeq || my !== loadSeq) return;

    // Never paint a stale response if the filters changed while it was in flight.
    const after = params();
    if (['q', 'genre', 'decade', 'year', 'minRating', 'maxRuntime', 'sort'].some((k) => (after.get(k) || '') !== (cur.get(k) || ''))) return;

    cacheMovies(data.items || []);
    loadedPage = data.page || pageToLoad;

    if (!data.total) {
      resultsEl.innerHTML = `<div class="empty-state">
        <div class="empty-icon">${icon('search')}</div>
        <h3>No titles found</h3>
        <p>Try a different title, genre or decade — or clear your filters to browse everything.</p>
        <div class="notfound-actions">
          <button type="button" class="btn btn-play" data-clear>${icon('x')} Clear filters</button>
          <a class="btn btn-ghost" href="/movies" data-link>Browse everything</a>
        </div>
      </div>`;
      moreEl.innerHTML = '';
    } else {
      let grid;
      if (reset) {
        resultsEl.innerHTML = '<div class="grid"></div>';
        grid = resultsEl.querySelector('.grid');
      } else {
        grid = resultsEl.querySelector('.grid');
      }
      if (grid) grid.insertAdjacentHTML('beforeend', (data.items || []).map((m) => cardHtml(m)).join(''));
      const shown = Math.min(data.total, (loadedPage - 1) * data.limit + (data.items || []).length);
      moreEl.innerHTML = data.hasMore
        ? `<button type="button" class="btn btn-ghost" id="load-more">Load more titles</button><small>Showing ${shown} of ${Number(data.total).toLocaleString('en-US')}</small>`
        : `<small>That’s all ${Number(data.total).toLocaleString('en-US')} title${data.total === 1 ? '' : 's'} · you’re all caught up</small>`;
    }
    renderChrome(cur, data.total);
  }

  function applyFilters(patch) {
    const cur = params();
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || value == null) cur.delete(key);
      else cur.set(key, value);
    }
    const qs = cur.toString();
    history.replaceState(history.state, '', `/movies${qs ? `?${qs}` : ''}`);
    syncHeaderFromUrl();
    const fresh = params();
    headingFor(fresh);
    loadResults({ reset: true });
  }

  function clearAll() {
    history.replaceState(history.state, '', '/movies');
    syncControls();
    syncHeaderFromUrl();
    headingFor(params());
    loadResults({ reset: true });
  }

  pageEl.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-genre-chip]');
    if (chip) {
      if ((params().get('genre') || '') !== chip.dataset.genreChip) {
        applyFilters({ genre: chip.dataset.genreChip });
        syncControls();
      }
      return;
    }
    if (e.target.closest('[data-clear]')) {
      clearAll();
      return;
    }
    const remove = e.target.closest('[data-clear-filter]');
    if (remove) {
      applyFilters({ [remove.dataset.clearFilter]: '' });
      syncControls();
      return;
    }
    const more = e.target.closest('#load-more');
    if (more) {
      if (more.disabled) return;
      loadResults({ reset: false, page: loadedPage + 1 });
    }
  });

  qInput.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      if (seq !== routeSeq || !pageEl.isConnected) return;
      const value = qInput.value.trim();
      if ((params().get('q') || '') === value) return;
      applyFilters({ q: value });
    }, 320);
  });

  decadeSel.addEventListener('change', () => applyFilters({ decade: decadeSel.value }));
  runtimeSel.addEventListener('change', () => applyFilters({ maxRuntime: runtimeSel.value }));
  sortSel.addEventListener('change', () => applyFilters({ sort: sortSel.value }));
  ratingBtn.addEventListener('click', () => {
    const active = Number(params().get('minRating') || 0) >= 4;
    ratingBtn.classList.toggle('active', !active);
    ratingBtn.setAttribute('aria-pressed', String(!active));
    applyFilters({ minRating: active ? '' : '4' });
  });

  addCleanup(() => clearTimeout(qTimer));
  headingFor(params());
  syncControls();
  await loadResults({ reset: true });
}

/* ==========================================================================
   Movie detail
   ========================================================================== */

function detailSkeleton() {
  return `<div class="detail-page"><section class="detail-hero"><div class="detail-hero-inner">
    <div class="sk sk-line" style="width:110px;height:14px;margin-bottom:28px"></div>
    <div class="detail-hero-grid">
      <div>
        <div class="sk sk-line" style="width:200px;height:20px;margin-bottom:18px"></div>
        <div class="sk sk-line" style="width:min(520px,80%);height:70px;margin-bottom:20px"></div>
        <div class="sk sk-line w40"></div>
        <div class="sk sk-line w80" style="margin-top:24px"></div>
        <div class="sk sk-line w80"></div>
        <div class="sk sk-line w60"></div>
        <div class="sk sk-line w40" style="height:48px;margin-top:28px;border-radius:6px"></div>
      </div>
      <div class="sk" style="aspect-ratio:16/9;border-radius:10px"></div>
    </div>
  </div></section></div>`;
}

function factsHtml(movie) {
  const lic = movie.license || {};
  const sources = movie.sources || [];
  const subLangs = [...new Set((movie.subtitles || []).map((s) => s.language))];
  const rows = [
    ['Director', movie.director ? esc(movie.director) : 'Unknown'],
    ['Year', movie.year ? String(movie.year) : '—'],
    ['Runtime', fmtRuntime(movie.runtime)],
    ['Rating', movie.rating ? `${Number(movie.rating).toFixed(1)} / 5${movie.downloads ? ` · ${fmtCount(movie.downloads)} views` : ''}` : 'Unrated'],
    ['Video', sources.length ? esc(sources.slice(0, 6).map((s) => s.label).join(' · ') + (sources.length > 6 ? ` +${sources.length - 6} more` : '')) : '—'],
    ['Subtitles', subLangs.length ? esc(subLangs.join(', ')) : 'None'],
    ['Licence', lic.url ? `<a href="${esc(lic.url)}" target="_blank" rel="noopener">${esc(lic.name || 'View licence')} ${icon('external')}</a>` : esc(lic.name || 'Streaming source')],
    ['Added', movie.added ? fmtDate(movie.added) : '—'],
  ];
  return rows.map(([label, value]) => `<div class="fact"><span class="fact-label">${label}</span><span class="fact-value">${value}</span></div>`).join('');
}

function upnextItemHtml(r) {
  const meta = [r.year, (r.genres || [])[0], r.runtime ? fmtRuntime(r.runtime) : '']
    .filter(Boolean)
    .map((x) => esc(String(x)))
    .join(' · ');
  return `<a class="upnext-item" href="/watch/${encodeURIComponent(r.id)}" data-link>
    <span class="upnext-thumb"><img src="${esc(posterUrl(r.id))}" alt="" loading="lazy" width="600" height="338"><span class="play-dot">${icon('play')}</span></span>
    <span class="upnext-text"><span class="upnext-name">${esc(r.title)}</span><span class="upnext-meta">${meta}</span></span>
  </a>`;
}

// Live titles arrive from their source without a related list. Pull a genre
// slice from the unified catalogue (falling back to popular titles) and paint
// it into whichever rails the current page owns, without delaying playback.
async function hydrateRelated(seq, movie) {
  if (!seq || (movie.related && movie.related.length)) return;
  const genre = (movie.genres || []).find(Boolean) || '';
  const load = async (params) => {
    const data = await apiGet(`/catalog?${params.toString()}`);
    return (data.items || []).filter((i) => i && i.id && i.id !== movie.id).slice(0, 10);
  };
  let items = [];
  try {
    if (genre) items = await load(new URLSearchParams({ genre, sort: 'popular', limit: '13' }));
    if (!items.length) items = await load(new URLSearchParams({ sort: 'popular', limit: '15' }));
  } catch {
    items = [];
  }
  if (seq !== routeSeq) return;
  const more = app.querySelector('.detail-more');
  const upnext = app.querySelector('.upnext-list');
  const recent = app.querySelector('.detail-recent');
  if (!items.length) {
    if (upnext) upnext.innerHTML = `<p class="upnext-sub">No recommendations for this film yet — <a href="/movies" data-link>explore the full catalogue</a>.</p>`;
    return;
  }
  cacheMovies(items);
  movie.related = items;
  if (more) {
    more.innerHTML = railSectionHtml({
      id: 'rail-related',
      kicker: 'Keep watching',
      title: 'More Like This',
      subtitle: `Because you looked at ${movie.title}`,
      href: genre ? `/movies?genre=${encodeURIComponent(genre)}` : '/movies',
      linkLabel: 'Explore All',
      items,
    });
  }
  if (upnext) upnext.innerHTML = items.map(upnextItemHtml).join('');
  if (recent) recent.innerHTML = items.slice(0, 8).map((r) => `<a class="recent-item" href="/movie/${encodeURIComponent(r.id)}" data-link>
    <span class="recent-thumb"><img src="${esc(posterUrl(r.id))}" alt="" loading="lazy" width="600" height="900"></span>
    <span class="recent-text"><span class="recent-name">${esc(r.title)}${r.year ? ` (${r.year})` : ''}</span><span class="recent-meta">${esc([(r.genres || [])[0], r.year].filter(Boolean).join(' · '))}</span></span>
  </a>`).join('');
}

function recentItemHtml(r) {
  const meta = [r.year, (r.genres || [])[0]].filter(Boolean).join(' · ');
  return `<a class="recent-item" href="/movie/${encodeURIComponent(r.id)}" data-link>
    <span class="recent-thumb"><img src="${esc(posterUrl(r.id))}" alt="" loading="lazy" width="600" height="900"></span>
    <span class="recent-text"><span class="recent-name">${esc(r.title)}${r.year ? ` (${r.year})` : ''}</span><span class="recent-meta">${esc(meta)}</span></span>
  </a>`;
}

async function renderDetail(seq, id) {
  setTitle('Film details — XstreamOne');
  app.innerHTML = detailSkeleton();

  let movie;
  try {
    movie = await apiGet(`/movies/${encodeURIComponent(id)}`);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err.status === 404) {
      renderNotFound(seq);
      return;
    }
    app.innerHTML = errorView('We couldn’t load this film right now. The catalogue server may be busy.');
    return;
  }
  if (seq !== routeSeq) return;

  const related = (movie.related || []).slice(0, 10);
  movie.related = related;
  cacheMovies([movie, ...related]);
  setTitle(`${movie.title}${movie.year ? ` (${movie.year})` : ''} — XstreamOne`);

  const eid = encodeURIComponent(movie.id);
  const saved = isSavedId(movie.id);
  const p = getProgress(movie.id);
  const resumeAt = p && p.currentTime > 5 && (!p.duration || p.currentTime < p.duration - 20) ? p.currentTime : 0;
  const lic = movie.license || {};
  const sources = movie.sources || [];
  const genres = (movie.genres || [])
    .map((g) => `<a href="/movies?genre=${encodeURIComponent(g)}" data-link>${esc(g)}</a>`)
    .join(' · ');
  const shareUrl = encodeURIComponent(typeof location !== 'undefined' ? location.href : '');
  const shareTitle = encodeURIComponent(movie.title || 'XstreamOne');
  const infoRows = [
    ['Director', movie.director ? esc(movie.director) : 'Unknown'],
    ['Year', movie.year ? String(movie.year) : '—'],
    ['Runtime', fmtRuntime(movie.runtime)],
    ['Rating', movie.rating ? `${Number(movie.rating).toFixed(1)} / 5` : 'Unrated'],
    ['Quality', sources.length ? esc([...new Set(sources.slice(0, 8).map((s) => s.label))].join(' · ')) : 'HD'],
    ['Genre', genres || '—'],
    ['Language', Array.isArray(movie.languages) && movie.languages.length ? esc(movie.languages.join(', ')) : 'Original'],
  ];

  app.innerHTML = `<div class="detail-page ym-detail">
    <div class="ym-detail-grid">
      <div class="detail-main-col">
        <nav class="ym-breadcrumb" aria-label="Breadcrumb">
          <a href="/" data-link>Home</a><span class="sep">&rsaquo;</span>
          <a href="/movies" data-link>Movies</a><span class="sep">&rsaquo;</span>
          <span class="current">${esc(movie.title)}</span>
        </nav>
        <h1 class="ym-detail-title">${esc(movie.title)}${movie.year ? ` (${movie.year})` : ''}${sources[0] && sources[0].label ? ` ${esc(sources[0].label)}` : ''}</h1>
        <div class="ym-share-row">
          <span class="ym-share-label">Share:</span>
          <a class="ym-share-btn wa" href="https://wa.me/?text=${shareTitle}%20${shareUrl}" target="_blank" rel="noopener">WhatsApp</a>
          <a class="ym-share-btn tg" href="https://t.me/share/url?url=${shareUrl}&text=${shareTitle}" target="_blank" rel="noopener">Telegram</a>
          <a class="ym-share-btn fb" href="https://www.facebook.com/sharer/sharer.php?u=${shareUrl}" target="_blank" rel="noopener">Facebook</a>
          <a class="ym-share-btn x" href="https://twitter.com/intent/tweet?url=${shareUrl}&text=${shareTitle}" target="_blank" rel="noopener">X</a>
          <button type="button" class="ym-share-btn copy" data-share>Copy link</button>
        </div>
        <div class="ym-intro-box">
          <p><strong>${esc(movie.title)}${movie.year ? ` (${movie.year})` : ''}</strong> ${esc(movie.synopsis || 'Full title available to stream now.')}</p>
          <p class="ym-intro-meta">${[movie.year, movie.runtime ? fmtRuntime(movie.runtime) : '', sources.length ? `${sources.length} source${sources.length === 1 ? '' : 's'}` : '', movie.rating ? `${Number(movie.rating).toFixed(1)}/5` : ''].filter(Boolean).map(esc).join(' · ')}</p>
        </div>
        <div class="ym-poster-wrap">
          <div class="ym-poster-frame">
            <img src="${esc(posterUrl(movie.id))}" alt="${esc(movie.title)} poster" width="600" height="900">
          </div>
        </div>
        <section class="ym-watch-section" aria-label="Play">
          <h2 class="ym-bar-title">Watch Links</h2>
          <div class="ym-watch-actions">
            <a class="btn btn-play btn-lg" href="/watch/${eid}" data-link>${icon('play')} ${resumeAt ? `Resume · ${fmtClock(resumeAt)}` : 'Watch Now'}</a>
            <button type="button" class="btn btn-ghost btn-lg${saved ? ' active' : ''}" data-save="${esc(movie.id)}" aria-pressed="${saved}">${icon(saved ? 'bookmark-fill' : 'bookmark')}<span data-save-label>${saved ? 'In My List' : 'My List'}</span></button>
            ${movie.sourceUrl ? `<a class="btn btn-ghost btn-lg" href="${esc(movie.sourceUrl)}" target="_blank" rel="noopener">${icon('external')}<span>Source page</span></a>` : ''}
          </div>
          <div class="ym-quality-list">
            ${sources.slice(0, 16).map((s, i) => `<a class="ym-quality-card" href="/watch/${eid}${s.episodeId ? `?ep=${encodeURIComponent(s.episodeId)}` : ''}" data-link>
              <span class="ym-quality-badge">${esc(s.label || `Source ${i + 1}`)}</span>
              <span class="ym-quality-meta">${s.height ? `${s.height}p` : 'Auto'}${s.size ? ` · ${fmtSize(s.size)}` : ''}</span>
              <span class="ym-quality-go">Play ${icon('chevron-right')}</span>
            </a>`).join('')}
            ${!sources.length ? '<p class="ym-muted">No playable sources found for this title yet.</p>' : ''}
          </div>
        </section>
        <section class="ym-info-section" aria-label="Details">
          <h2 class="ym-bar-title">Movie Details</h2>
          <div class="ym-info-table">
            ${infoRows.map(([k, v]) => `<div class="ym-info-row"><span class="ym-info-k">${k}</span><span class="ym-info-v">${v}</span></div>`).join('')}
          </div>
        </section>
        <section class="ym-synopsis-section" aria-label="Synopsis">
          <h2 class="ym-bar-title">Synopsis</h2>
          <p class="ym-synopsis">${esc(movie.synopsis || 'No synopsis is available for this film yet.')}</p>
        </section>
        <div class="detail-more">
          ${movie.related && movie.related.length
            ? railSectionHtml({
                id: 'rail-related',
                title: 'You May Also Like',
                items: movie.related,
              })
            : ''}
        </div>
      </div>
      <aside class="ym-sidebar" aria-label="Recent posts">
        <h2 class="ym-bar-title">Recent Posts</h2>
        <div class="detail-recent">
          ${related.length ? related.slice(0, 8).map(recentItemHtml).join('') : '<p class="ym-muted">Loading related titles…</p>'}
        </div>
      </aside>
    </div>
  </div>`;

  updateWatchlistBadge();
  if (!related.length) hydrateRelated(seq, movie);
}

/* ==========================================================================
   Watch
   ========================================================================== */

async function renderWatch(seq, id) {
  setTitle('Watching — XstreamOne');
  app.innerHTML = `<div class="watch-page">
    <div class="sk" style="aspect-ratio:16/9;border-radius:18px;max-height:calc(100vh - 170px)"></div>
    <div class="sk sk-line w40" style="margin-top:30px;height:40px"></div>
    <div class="sk sk-line w60"></div>
    <div class="sk sk-line w80"></div>
  </div>`;

  let movie;
  try {
    movie = await apiGet(`/movies/${encodeURIComponent(id)}`);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err.status === 404) {
      renderNotFound(seq);
      return;
    }
    app.innerHTML = errorView('We couldn’t load this film right now. The catalogue server may be busy.');
    return;
  }
  if (seq !== routeSeq) return;

  const related = (movie.related || []).slice(0, 10);
  movie.related = related;
  cacheMovies([movie, ...related]);
  setTitle(`${movie.title}${movie.year ? ` (${movie.year})` : ''} — XstreamOne`);

  const eid = encodeURIComponent(movie.id);
  const saved = isSavedId(movie.id);
  const lic = movie.license || {};
  const subLangs = [...new Set((movie.subtitles || []).map((s) => s.language))];
  const metaBits = [
    movie.year ? `<span>${movie.year}</span>` : '',
    movie.rating ? `<span class="rating-badge">${icon('star')} ${Number(movie.rating).toFixed(1)}</span>` : '',
    `<span>${icon('clock')} ${fmtRuntime(movie.runtime)}</span>`,
    movie.director ? `<span>Directed by ${esc(movie.director)}</span>` : '',
    lic.name ? `<span class="pill accent">${esc(lic.name)}</span>` : '',
    ...(movie.genres || []).map((g) => `<a href="/movies?genre=${encodeURIComponent(g)}" data-link style="color:var(--muted)">${esc(g)}</a>`),
  ].filter(Boolean);

  app.innerHTML = `<div class="watch-page">
    <div class="watch-top">
      <div class="watch-top-left">
        <a class="back-link" href="/movie/${eid}" data-link>${icon('arrow-left')} Back to details</a>
      </div>
      <button type="button" class="back-link" data-random-watch title="Play a random film">${icon('shuffle')} Surprise me</button>
    </div>
    <div class="player-shell" id="player-shell" tabindex="-1" aria-label="Video player: ${esc(movie.title)}">
      <video id="video" playsinline preload="metadata" poster="${esc(posterUrl(movie.id))}"></video>
      <div class="p-spinner" aria-hidden="true"></div>
      <div class="p-center"><button type="button" class="p-bigplay" id="p-bigplay" aria-label="Play">${icon('play')}</button></div>
      <div class="player-controls" id="player-controls">
        <div class="p-top">
          <div>
            <div class="p-top-title">${esc(movie.title)}</div>
            <div class="p-top-sub" id="p-source-label">${movie.year ? `${movie.year} · ` : ''}</div>
          </div>
        </div>
        <div class="p-bottom">
          <div class="p-progress" id="p-progress" role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
            <div class="p-progress-track">
              <div class="p-buffered" id="p-buffered"></div>
              <div class="p-played" id="p-played"></div>
              <div class="p-thumb" id="p-thumb"></div>
            </div>
            <div class="p-tooltip" id="p-tooltip">0:00</div>
          </div>
          <div class="p-row">
            <button type="button" class="p-btn p-play" id="p-play" aria-label="Play" title="Play (space)">${icon('play')}</button>
            <button type="button" class="p-btn p-skip" id="p-back" aria-label="Back 10 seconds" title="Back 10 seconds (←)">${icon('skip-back')}</button>
            <button type="button" class="p-btn p-skip" id="p-fwd" aria-label="Forward 10 seconds" title="Forward 10 seconds (→)">${icon('skip-fwd')}</button>
            <div class="p-volume">
              <button type="button" class="p-btn" id="p-mute" aria-label="Mute" title="Mute (m)">${icon('volume')}</button>
              <input class="p-volume-slider" id="p-volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume">
            </div>
            <span class="p-time"><span id="p-cur">0:00</span> <span class="dur">/ <span id="p-dur">${fmtClock(movie.runtime || 0)}</span></span></span>
            <span class="p-spacer"></span>
            <button type="button" class="p-btn cc-off" id="p-cc" aria-label="Subtitles" aria-pressed="false" title="Subtitles (c)">${icon('cc')}</button>
            <button type="button" class="p-btn" id="p-settings" aria-label="Quality and speed" title="Quality &amp; speed (t)">${icon('settings')}</button>
            <button type="button" class="p-btn" id="p-pip" aria-label="Picture in picture" title="Picture in picture (p)">${icon('pip')}</button>
            <button type="button" class="p-btn" id="p-fs" aria-label="Fullscreen" title="Fullscreen (f)">${icon('fullscreen')}</button>
          </div>
        </div>
      </div>
      <div class="p-menu" id="p-menu" role="menu" aria-label="Player options"></div>
      <div class="p-endscreen" id="p-endscreen"></div>
      <div class="p-error" id="p-error" role="alert">
        <h3>Playback interrupted</h3>
        <p id="p-error-msg">The stream didn’t load. This is usually a brief network hiccup with the source — retry or pick another one.</p>
        <div class="p-error-actions">
          <button type="button" class="btn btn-play btn-sm" id="p-retry">${icon('replay')} Retry</button>
          <button type="button" class="btn btn-ghost btn-sm" id="p-next-source" hidden>Try another source</button>
        </div>
      </div>
    </div>
    <div class="watch-layout">
      <div class="watch-main">
        <h1 class="watch-title">${esc(movie.title)}</h1>
        <div class="watch-meta">${metaBits.join('<span class="dot"></span>')}</div>
        <div class="watch-actions">
          <button type="button" class="btn btn-ghost${saved ? ' active' : ''}" data-save="${esc(movie.id)}" aria-pressed="${saved}">${icon(saved ? 'bookmark-fill' : 'bookmark')}<span data-save-label>${saved ? 'In My List' : 'My List'}</span></button>
          <button type="button" class="btn btn-ghost" data-share>${icon('share')}<span>Share</span></button>
          <a class="btn btn-ghost" href="/movie/${eid}" data-link>${icon('info')}<span>Full details</span></a>
          ${movie.sourceUrl ? `<a class="btn btn-ghost" href="${esc(movie.sourceUrl)}" target="_blank" rel="noopener">${icon('external')}<span>Source page</span></a>` : ''}
        </div>
        <p class="watch-synopsis">${esc(movie.synopsis || '')}</p>
        <div class="facts">
          <div class="fact"><span class="fact-label">Director</span><span class="fact-value">${movie.director ? esc(movie.director) : 'Unknown'}</span></div>
          <div class="fact"><span class="fact-label">Licence</span><span class="fact-value">${lic.url ? `<a href="${esc(lic.url)}" target="_blank" rel="noopener">${esc(lic.name || 'View licence')} ${icon('external')}</a>` : esc(lic.name || 'Streaming source')}</span></div>
          <div class="fact"><span class="fact-label">Video sources</span><span class="fact-value">${(movie.sources || []).slice(0, 6).map((s) => esc(s.label)).join(' · ') || '—'}${(movie.sources || []).length > 6 ? ` +${(movie.sources || []).length - 6} more` : ''}</span></div>
          <div class="fact"><span class="fact-label">Subtitles</span><span class="fact-value">${subLangs.length ? esc(subLangs.join(', ')) : 'None'}</span></div>
        </div>
        <div class="watch-shortcuts">
          <span><kbd>Space</kbd> Play / pause</span>
          <span><kbd>←</kbd><kbd>→</kbd> Seek 10s</span>
          <span><kbd>↑</kbd><kbd>↓</kbd> Volume</span>
          <span><kbd>M</kbd> Mute</span>
          <span><kbd>F</kbd> Fullscreen</span>
          <span><kbd>C</kbd> Subtitles</span>
          <span><kbd>T</kbd> Quality &amp; speed</span>
          <span><kbd>0</kbd>–<kbd>9</kbd> Jump</span>
        </div>
      </div>
      <aside class="upnext" aria-label="Up next">
        <h3>Up Next</h3>
        <div class="upnext-sub">More films like ${esc(movie.title)}</div>
        <div class="upnext-list">
          ${related.length
            ? related.map(upnextItemHtml).join('')
            : '<p class="upnext-sub">Finding more films like this…</p>'}
        </div>
      </aside>
    </div>
  </div>`;

  updateWatchlistBadge();
  const root = app.querySelector('.watch-page');
  if (root) initPlayer({ movie, root, addCleanup });
  if (!related.length) hydrateRelated(seq, movie);
}

/* ==========================================================================
   Watchlist
   ========================================================================== */

function renderWatchlist(seq) {
  setTitle('My List — XstreamOne');

  function draw() {
    if (seq !== routeSeq) return;
    const items = getWatchlist();
    if (!items.length) {
      app.innerHTML = `<div class="page"><div class="container">
        <div class="page-head">
          <div class="eyebrow">Your library</div>
          <h1 class="page-title">My List</h1>
          <p class="page-sub">Films you save live in this browser — no account required.</p>
        </div>
        <div class="empty-state">
          <div class="empty-icon">${icon('bookmark')}</div>
          <h3>Your list is empty</h3>
          <p>Save films you want to watch later. Your list stays on this device and is ready whenever you are.</p>
          <a class="btn btn-play" href="/movies" data-link>${icon('play')} Find something to watch</a>
        </div>
      </div></div>`;
    } else {
      app.innerHTML = `<div class="page"><div class="container">
        <div class="page-head watchlist-head">
          <div>
            <div class="eyebrow">Your library</div>
            <h1 class="page-title">My List</h1>
            <p class="page-sub">${items.length} saved film${items.length === 1 ? '' : 's'} · stored on this device only.</p>
          </div>
          <a class="btn btn-ghost btn-sm" href="/movies" data-link>${icon('plus')} Add more films</a>
        </div>
        <div class="grid watchlist-grid">${items.map((m) => cardHtml(m)).join('')}</div>
      </div></div>`;
    }
    updateWatchlistBadge();
  }

  draw();
  const onSaved = (e) => {
    if (e.detail && e.detail.saved === false) draw();
  };
  document.addEventListener('xstreamone:saved', onSaved);
  addCleanup(() => document.removeEventListener('xstreamone:saved', onSaved));
}

/* ==========================================================================
   Source repositories (NetMirror, Phisher Repo, Mega Repository)
   ========================================================================== */

function providerIconUrl(provider) {
  return withToken(`/api/v1/repos/icons/${encodeURIComponent(provider.id)}`);
}

function repoCardHtml(repo) {
  const accent = /^#[0-9a-f]{3,8}$/i.test(String(repo.accent || '')) ? repo.accent : '#ff453a';
  const langs = (repo.languages || []).slice(0, 4).map((l) => `<span class="badge">${esc(l.label)}</span>`).join('');
  const types = (repo.types || []).slice(0, 3).map((t) => `<span class="badge type">${esc(t)}</span>`).join('');
  const letter = esc(String(repo.name || '?').trim().slice(0, 1).toUpperCase() || '?');
  return `<article class="repo-card" style="--repo-accent:${accent}">
    <a class="repo-card-link" href="/sources/${esc(repo.key)}" data-link aria-label="${esc(`${repo.name} — browse providers`)}"></a>
    <div class="repo-card-top">
      <span class="repo-card-icon" aria-hidden="true">${letter}</span>
      <div class="repo-card-head">
        <h3 class="repo-card-name">${esc(repo.name)}</h3>
        <div class="repo-card-count">${repo.providerCount || 0} provider${repo.providerCount === 1 ? '' : 's'}</div>
      </div>
    </div>
    <p class="repo-card-desc">${esc(repo.description || '')}</p>
    <div class="repo-card-badges">${langs}${types}</div>
    <div class="repo-card-actions">
      <span class="repo-card-cta">${icon('layers')} Browse providers ${icon('chevron-right')}</span>
    </div>
  </article>`;
}

function providerCardHtml(provider, reposByName) {
  const repoName = reposByName[provider.repo] || provider.repo;
  const statusClass = provider.status === 1 ? 'ok' : provider.status === 2 ? 'warn' : 'bad';
  const types = (provider.typeLabels || []).slice(0, 4).map((t) => `<span class="badge type">${esc(t)}</span>`).join('');
  const authors = (provider.authors || []).slice(0, 2).join(', ');
  const link = provider.repositoryUrl || provider.url || '';
  return `<article class="provider-card" data-provider="${esc(provider.id)}">
    <div class="provider-top">
      <img class="provider-icon" src="${esc(providerIconUrl(provider))}" alt="" loading="lazy" decoding="async" width="64" height="64">
      <div class="provider-head">
        <h3 class="provider-name">${esc(provider.name)}</h3>
        <div class="provider-sub">${esc(provider.internalName)} · v${provider.version || 0}${authors ? ` · ${esc(authors)}` : ''}</div>
      </div>
      <span class="status-pill ${statusClass}" title="${esc(provider.statusLabel)}">${esc(provider.statusLabel)}</span>
    </div>
    <p class="provider-desc">${esc(truncate(provider.description || '', 150)) || 'No description provided.'}</p>
    <div class="provider-badges">
      <span class="badge repo">${esc(repoName)}</span>
      <span class="badge lang">${esc(provider.languageLabel)}</span>
      ${types}
    </div>
    <div class="provider-actions">
      ${link ? `<a class="btn btn-ghost btn-sm" href="${esc(link)}" target="_blank" rel="noopener">${icon('external')} Repository</a>` : ''}
      ${link ? `<button type="button" class="btn btn-ghost btn-sm" data-copy-provider="${esc(link)}">${icon('copy')} Copy link</button>` : ''}
    </div>
  </article>`;
}

function sourcesSkeleton() {
  return `<div class="page"><div class="container">
    <div class="page-head">
      <div class="sk sk-line" style="height:12px;width:90px"></div>
      <div class="sk sk-line" style="height:46px;width:min(420px,70%);margin-top:14px"></div>
      <div class="sk sk-line w60"></div>
    </div>
    <div class="repo-grid">${'<div class="sk" style="height:190px;border-radius:14px"></div>'.repeat(3)}</div>
    <div class="grid" style="margin-top:30px">${'<div class="sk" style="height:150px;border-radius:12px"></div>'.repeat(8)}</div>
  </div></div>`;
}

function sourceDetailSkeleton() {
  return `<div class="page"><div class="container">
    <div class="sk" style="height:170px;border-radius:16px"></div>
    <div class="grid" style="margin-top:30px">${'<div class="sk" style="height:150px;border-radius:12px"></div>'.repeat(8)}</div>
  </div></div>`;
}

function sourcesFilterBar() {
  return `<div class="filters sources-filters" role="search" aria-label="Filter source providers">
    <div class="field field-search">
      ${icon('search')}
      <input id="sources-q" class="input" type="search" placeholder="Search providers, descriptions, languages…" aria-label="Search providers" autocomplete="off">
    </div>
    <select id="sources-repo" class="select" aria-label="Repository">
      <option value="">All repositories</option>
    </select>
    <select id="sources-lang" class="select" aria-label="Language">
      <option value="">Any language</option>
    </select>
    <select id="sources-type" class="select" aria-label="Content type">
      <option value="">Any type</option>
    </select>
    <select id="sources-status" class="select" aria-label="Status">
      <option value="">Any status</option>
      <option value="1">Online</option>
      <option value="2">Update available</option>
      <option value="3">Broken</option>
    </select>
    <button type="button" class="filter-clear" id="sources-clear">Clear</button>
  </div>`;
}

async function renderSources(seq) {
  setTitle('Sources — XstreamOne');
  app.innerHTML = sourcesSkeleton();

  let reposData;
  let providersData;
  try {
    [reposData, providersData] = await Promise.all([
      apiGet('/repos'),
      apiGet('/repos/providers?limit=200'),
    ]);
  } catch {
    if (seq !== routeSeq) return;
    app.innerHTML = errorView('The source repositories could not be loaded. The upstream feeds may be busy — try again.');
    return;
  }
  if (seq !== routeSeq) return;

  const repos = reposData.repos || [];
  const providers = providersData.items || [];
  const reposByName = Object.fromEntries(repos.map((r) => [r.key, r.name]));
  const languages = [...new Set(providers.map((p) => p.language))].sort();
  const types = [...new Set(providers.flatMap((p) => p.tvTypes))].sort();

  const initial = new URLSearchParams(location.search);
  let state = {
    q: initial.get('q') || '',
    repo: initial.get('repo') || '',
    lang: initial.get('lang') || '',
    type: initial.get('type') || '',
    status: initial.get('status') || '',
  };

  app.innerHTML = `<div class="page">
    <div class="container">
      <div class="page-head">
        <div class="eyebrow">Sources</div>
        <h1 class="page-title">Source repositories</h1>
        <p class="page-sub">Every Cloudstream repository connected to XstreamOne — ${providersData.total || providers.length} providers across ${repos.length} repos. Their catalogue content is merged into one feed on Home and Browse.</p>
      </div>
      <div class="repo-grid repo-grid-top">
        ${repos.map((r) => repoCardHtml(r)).join('')}
      </div>
      ${sourcesFilterBar()}
      <div class="result-bar">
        <div id="sources-summary" aria-live="polite"></div>
        <div class="active-filters" id="sources-pills"></div>
      </div>
      <div id="sources-results"></div>
    </div>
  </div>`;

  const pageEl = app.querySelector('.page');
  const repoSel = pageEl.querySelector('#sources-repo');
  const langSel = pageEl.querySelector('#sources-lang');
  const typeSel = pageEl.querySelector('#sources-type');
  const statusSel = pageEl.querySelector('#sources-status');
  const qInput = pageEl.querySelector('#sources-q');
  const summaryEl = pageEl.querySelector('#sources-summary');
  const pillsEl = pageEl.querySelector('#sources-pills');
  const resultsEl = pageEl.querySelector('#sources-results');

  for (const r of repos) {
    const opt = document.createElement('option');
    opt.value = r.key;
    opt.textContent = `${r.name} (${r.providerCount})`;
    repoSel.appendChild(opt);
  }
  for (const code of languages) {
    const label = (providers.find((p) => p.language === code) || {}).languageLabel || code;
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = label;
    langSel.appendChild(opt);
  }
  for (const t of types) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = t;
    typeSel.appendChild(opt);
  }

  repoSel.value = state.repo;
  langSel.value = state.lang;
  typeSel.value = state.type;
  statusSel.value = state.status;
  qInput.value = state.q;

  function syncUrl() {
    const cur = new URLSearchParams();
    for (const [key, value] of Object.entries(state)) {
      if (value) cur.set(key, value);
    }
    const qs = cur.toString();
    history.replaceState(history.state, '', `/sources${qs ? `?${qs}` : ''}`);
  }

  function drawPills(total) {
    const pills = [];
    const add = (key, label) => {
      pills.push(`<span class="filter-pill">${esc(label)}<button type="button" data-clear-source-filter="${key}" aria-label="Remove filter ${esc(label)}">${icon('x')}</button></span>`);
    };
    if (state.q) add('q', `“${state.q}”`);
    if (state.repo) add('repo', reposByName[state.repo] || state.repo);
    if (state.lang) add('lang', (providers.find((p) => p.language === state.lang) || {}).languageLabel || state.lang);
    if (state.type) add('type', state.type);
    if (state.status) add('status', statusSel.options[statusSel.selectedIndex]?.text || state.status);
    pillsEl.innerHTML = pills.join('');
    summaryEl.innerHTML = `<strong>${Number(total).toLocaleString('en-US')}</strong> provider${total === 1 ? '' : 's'}${pills.length ? ' match' : ' in the repositories'}`;
  }

  function drawResults() {
    if (seq !== routeSeq || !pageEl.isConnected) return;
    const shown = providers.filter((p) => {
      if (state.repo && p.repo !== state.repo) return false;
      if (state.lang && p.language !== state.lang) return false;
      if (state.type && !p.tvTypes.some((t) => t.toLowerCase() === state.type.toLowerCase())) return false;
      if (state.status && String(p.status) !== state.status) return false;
      if (state.q) {
        const hay = `${p.name} ${p.internalName} ${p.description} ${p.languageLabel}`.toLowerCase();
        if (!hay.includes(state.q.toLowerCase())) return false;
      }
      return true;
    });
    if (!shown.length) {
      resultsEl.innerHTML = `<div class="empty-state">
        <div class="empty-icon">${icon('search')}</div>
        <h3>No providers match</h3>
        <p>Try a different search, repository or language — or clear the filters to see everything.</p>
        <div class="notfound-actions">
          <button type="button" class="btn btn-play" id="sources-empty-clear">${icon('x')} Clear filters</button>
        </div>
      </div>`;
    } else {
      resultsEl.innerHTML = `<div class="provider-grid">${shown.map((p) => providerCardHtml(p, reposByName)).join('')}</div>`;
    }
    drawPills(shown.length);
  }

  let qTimer = 0;
  qInput.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      if (seq !== routeSeq || !pageEl.isConnected) return;
      state.q = qInput.value.trim();
      syncUrl();
      drawResults();
    }, 220);
  });
  repoSel.addEventListener('change', () => { state.repo = repoSel.value; syncUrl(); drawResults(); });
  langSel.addEventListener('change', () => { state.lang = langSel.value; syncUrl(); drawResults(); });
  typeSel.addEventListener('change', () => { state.type = typeSel.value; syncUrl(); drawResults(); });
  statusSel.addEventListener('change', () => { state.status = statusSel.value; syncUrl(); drawResults(); });

  pageEl.addEventListener('click', (e) => {
    const clear = e.target.closest('[data-clear-source-filter]');
    if (clear) {
      const key = clear.dataset.clearSourceFilter;
      state[key] = '';
      if (key === 'q') qInput.value = '';
      if (key === 'repo') repoSel.value = '';
      if (key === 'lang') langSel.value = '';
      if (key === 'type') typeSel.value = '';
      if (key === 'status') statusSel.value = '';
      syncUrl();
      drawResults();
      return;
    }
    if (e.target.closest('#sources-empty-clear') || e.target.closest('#sources-clear')) {
      state = { q: '', repo: '', lang: '', type: '', status: '' };
      qInput.value = '';
      repoSel.value = '';
      langSel.value = '';
      typeSel.value = '';
      statusSel.value = '';
      syncUrl();
      drawResults();
    }
  });

  addCleanup(() => clearTimeout(qTimer));
  syncUrl();
  drawResults();
}

async function renderSourceDetail(seq, key) {
  setTitle('Source — XstreamOne');
  app.innerHTML = sourceDetailSkeleton();

  let repo;
  try {
    repo = await apiGet(`/repos/${encodeURIComponent(key)}`);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err.status === 404) {
      renderNotFound(seq);
      return;
    }
    app.innerHTML = errorView('We couldn’t load this repository right now. The upstream feed may be busy.');
    return;
  }
  if (seq !== routeSeq) return;

  setTitle(`${repo.name} — Sources — XstreamOne`);
  const accent = /^#[0-9a-f]{3,8}$/i.test(String(repo.accent || '')) ? repo.accent : '#ff453a';
  const letter = esc(String(repo.name || '?').trim().slice(0, 1).toUpperCase() || '?');
  const providers = repo.providers || [];
  const reposByName = { [repo.key]: repo.name };
  const languages = (repo.languages || []).map((code) => {
    const label = (providers.find((p) => p.language === code) || {}).languageLabel || code;
    return `<span class="badge lang">${esc(label)}</span>`;
  }).join('');
  const types = (repo.types || []).slice(0, 6).map((t) => `<span class="badge type">${esc(t)}</span>`).join('');

  app.innerHTML = `<div class="page">
    <div class="container">
      <a class="breadcrumb" href="/sources" data-link>${icon('arrow-left')} All sources</a>
      <section class="repo-hero" style="--repo-accent:${accent}" aria-labelledby="repo-hero-title">
        <span class="repo-hero-icon" aria-hidden="true">${letter}</span>
        <div class="repo-hero-body">
          <div class="eyebrow">Source repository</div>
          <h1 class="page-title" id="repo-hero-title">${esc(repo.name)}</h1>
          <p class="page-sub">${esc(repo.description || '')}</p>
          <div class="repo-hero-badges">${languages}${types}</div>
          <div class="repo-hero-stats">
            <span class="pill accent">${icon('layers')} ${providers.length} provider${providers.length === 1 ? '' : 's'}</span>
            ${repo.stale ? '<span class="pill">Serving cached data</span>' : ''}
          </div>
          <div class="repo-hero-actions">
            <button type="button" class="btn btn-play btn-sm" data-copy-repo="${esc(repo.repoUrl)}">${icon('copy')} Add to Cloudstream</button>
            ${repo.siteUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(repo.siteUrl)}" target="_blank" rel="noopener">${icon('external')} GitHub repository</a>` : ''}
            <button type="button" class="btn btn-ghost btn-sm" data-copy-provider="${esc(repo.repoUrl)}">${icon('copy')} Copy repo URL</button>
          </div>
        </div>
      </section>
      <div class="filters sources-filters" role="search" aria-label="Filter providers in this repository">
        <div class="field field-search">
          ${icon('search')}
          <input id="repo-q" class="input" type="search" placeholder="Search providers in ${esc(repo.name)}…" aria-label="Search providers" autocomplete="off">
        </div>
      </div>
      <div class="result-bar">
        <div id="repo-summary" aria-live="polite"></div>
      </div>
      <div id="repo-results"></div>
    </div>
  </div>`;

  const pageEl = app.querySelector('.page');
  const qInput = pageEl.querySelector('#repo-q');
  const resultsEl = pageEl.querySelector('#repo-results');
  const summaryEl = pageEl.querySelector('#repo-summary');

  function draw() {
    if (seq !== routeSeq || !pageEl.isConnected) return;
    const q = qInput.value.trim().toLowerCase();
    const shown = q
      ? providers.filter((p) => `${p.name} ${p.internalName} ${p.description}`.toLowerCase().includes(q))
      : providers;
    if (!shown.length) {
      resultsEl.innerHTML = `<div class="empty-state">
        <div class="empty-icon">${icon('search')}</div>
        <h3>No providers match</h3>
        <p>Try a different search inside ${esc(repo.name)}.</p>
      </div>`;
    } else {
      resultsEl.innerHTML = `<div class="provider-grid">${shown.map((p) => providerCardHtml(p, reposByName)).join('')}</div>`;
    }
    summaryEl.innerHTML = `<strong>${shown.length}</strong> provider${shown.length === 1 ? '' : 's'}${q ? ` matching “${esc(qInput.value.trim())}”` : ` in ${esc(repo.name)}`}`;
  }

  let qTimer = 0;
  qInput.addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(draw, 200);
  });
  addCleanup(() => clearTimeout(qTimer));
  draw();
}

/* ==========================================================================
   Global bindings
   ========================================================================== */

let randomBusy = false;
async function surpriseMe() {
  if (randomBusy) return;
  randomBusy = true;
  if (randomBtn) randomBtn.disabled = true;
  try {
    const movie = await apiGet('/catalog/random');
    navigate(`/watch/${encodeURIComponent(movie.id)}`);
  } catch {
    toast('Couldn’t pick a random film — try again', 'error', 'info');
  } finally {
    randomBusy = false;
    if (randomBtn) randomBtn.disabled = false;
  }
}

if (randomBtn) randomBtn.addEventListener('click', surpriseMe);

if (headerSearch) {
  headerSearch.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = headerSearchInput ? headerSearchInput.value.trim() : '';
    closeHeaderSearch();
    if (headerSearchInput) headerSearchInput.blur();
    navigate(`/movies${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  });
}

if (headerSearchInput) {
  headerSearchInput.addEventListener('focus', () => openHeaderSearch());
  headerSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (headerSearch && typeof headerSearch.requestSubmit === 'function') headerSearch.requestSubmit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      headerSearchInput.blur();
      closeHeaderSearch();
    }
  });
}

if (headerSearchToggle) {
  headerSearchToggle.addEventListener('click', () => {
    if (!headerSearch) return;
    if (!headerSearch.classList.contains('open')) {
      openHeaderSearch();
      if (headerSearchInput) {
        headerSearchInput.focus();
        headerSearchInput.select();
      }
    } else if (headerSearchInput && headerSearchInput.value.trim()) {
      if (typeof headerSearch.requestSubmit === 'function') headerSearch.requestSubmit();
    } else {
      closeHeaderSearch();
    }
  });
}

if (headerSearchClose) {
  headerSearchClose.addEventListener('click', () => {
    if (headerSearchInput) headerSearchInput.blur();
    closeHeaderSearch({ clear: true });
  });
}

if (profileBtn) {
  profileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleProfileMenu();
  });
}

function syncHeaderScroll() {
  if (!header) return;
  header.classList.toggle('scrolled', window.scrollY > 24);
}
window.addEventListener('scroll', syncHeaderScroll, { passive: true });

// Clicks outside the search field / profile menu close them.
document.addEventListener('click', (e) => {
  if (headerSearch && headerSearch.classList.contains('open') && !e.target.closest('#header-search')) closeHeaderSearch();
  if (profile && !e.target.closest('#profile')) closeProfileMenu();
  else if (e.target.closest('#profile-menu')) closeProfileMenu();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeProfileMenu();
});

// In-page navigation for internal links.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a) return;
  if (e.defaultPrevented || (e.button != null && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.target && a.target !== '_self') return;
  if (a.hasAttribute('download')) return;
  const href = a.getAttribute('href');
  if (!href || href.startsWith('#')) return;
  const url = new URL(href, location.href);
  if (url.origin !== location.origin) return;
  e.preventDefault();
  navigate(url.pathname + url.search + url.hash);
});

// Watchlist toggles.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-save]');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();
  toggleSaved(btn.dataset.save);
});

// Share buttons.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-share]');
  if (!btn) return;
  e.preventDefault();
  copyText(location.href, 'Link copied to clipboard');
});

// Source-repository copy actions (provider links and Cloudstream repo URLs).
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-copy-provider]');
  if (!btn) return;
  e.preventDefault();
  const value = btn.dataset.copyProvider;
  if (value) copyText(value, 'Link copied to clipboard');
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-copy-repo]');
  if (!btn) return;
  e.preventDefault();
  const value = btn.dataset.copyRepo;
  if (value) copyText(value, 'Repo URL copied — add it in Cloudstream → Repositories');
});

// Rail arrows.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-rail-scroll]');
  if (!btn) return;
  const rail = document.getElementById(btn.dataset.railTarget);
  if (!rail) return;
  rail.scrollBy({ left: Number(btn.dataset.railScroll) * Math.max(260, rail.clientWidth * 0.82), behavior: 'smooth' });
});

// Retry buttons inside error views.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-retry-route]');
  if (!btn) return;
  renderRoute({ scroll: false });
});

// Surprise-me button on the watch page.
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-random-watch]')) return;
  e.preventDefault();
  surpriseMe();
});

// Keyboard: "/" focuses search, Escape dismisses it.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (e.key === '/' && headerSearchInput && !document.fullscreenElement) {
    e.preventDefault();
    openHeaderSearch();
    headerSearchInput.focus();
    headerSearchInput.select();
  }
});

window.addEventListener('popstate', () => {
  renderRoute();
});

/* ---------- boot ---------- */

migrateLegacyStorage();
const footerYear = document.getElementById('footer-year');
if (footerYear) footerYear.textContent = String(new Date().getFullYear());
updateWatchlistBadge();
syncHeaderScroll();
renderRoute();
