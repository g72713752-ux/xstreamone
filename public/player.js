// XstreamOne custom video player — built directly on the HTMLMediaElement API.
import {
  icon,
  esc,
  fmtClock,
  fmtSize,
  toast,
  loadPrefs,
  savePrefs,
  getProgress,
  saveProgressEntry,
  clearProgressEntry,
  posterUrl,
  withToken,
} from './core.js';

const LANG_CODES = {
  english: 'en',
  french: 'fr',
  spanish: 'es',
  german: 'de',
  italian: 'it',
  portuguese: 'pt',
  russian: 'ru',
  japanese: 'ja',
  chinese: 'zh',
  korean: 'ko',
  arabic: 'ar',
  hindi: 'hi',
  dutch: 'nl',
  swedish: 'sv',
  polish: 'pl',
  silent: 'zxx',
};

function srclang(language) {
  const key = String(language || '').toLowerCase().trim();
  for (const [name, code] of Object.entries(LANG_CODES)) {
    if (key.includes(name)) return code;
  }
  return 'en';
}

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

function sourceHeight(source) {
  const explicit = Number(source && source.height);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const match = /(\d{3,4})\s*p\b/i.exec(String((source && source.label) || ''));
  return match ? Number(match[1]) : 0;
}

function pickDefaultSource(sources) {
  // Prefer a middle quality for a fast first frame. Labels can read
  // "720P · WEB-DL · 3.64 GB", so match the resolution token anywhere in the
  // label, then fall back to the explicit height field.
  const prefs = [720, 480, 1080, 360, 240];
  for (const wanted of prefs) {
    const i = sources.findIndex((s) => sourceHeight(s) === wanted);
    if (i >= 0) return i;
  }
  let best = 0;
  sources.forEach((s, i) => {
    if (sourceHeight(s) > sourceHeight(sources[best])) best = i;
  });
  return best;
}

export function initPlayer({ movie, root, addCleanup }) {
  const shell = root.querySelector('#player-shell');
  const video = root.querySelector('#video');
  if (!shell || !video) return;
  const q = (sel) => shell.querySelector(sel);
  const els = {
    bigPlay: q('#p-bigplay'),
    progress: q('#p-progress'),
    buffered: q('#p-buffered'),
    played: q('#p-played'),
    thumb: q('#p-thumb'),
    tooltip: q('#p-tooltip'),
    play: q('#p-play'),
    back: q('#p-back'),
    fwd: q('#p-fwd'),
    mute: q('#p-mute'),
    volume: q('#p-volume'),
    cur: q('#p-cur'),
    dur: q('#p-dur'),
    cc: q('#p-cc'),
    settings: q('#p-settings'),
    pip: q('#p-pip'),
    fs: q('#p-fs'),
    menu: q('#p-menu'),
    endscreen: q('#p-endscreen'),
    error: q('#p-error'),
    errorMsg: q('#p-error-msg'),
    retry: q('#p-retry'),
    nextSource: q('#p-next-source'),
    sourceLabel: q('#p-source-label'),
  };

  const sources = Array.isArray(movie.sources) ? movie.sources.filter((s) => s && s.streamUrl) : [];
  const subtitles = Array.isArray(movie.subtitles) ? movie.subtitles : [];
  if (!sources.length) {
    shell.classList.add('has-error');
    if (els.errorMsg) els.errorMsg.textContent = 'No playable stream source is available for this film.';
    return;
  }

  const prefs = loadPrefs();
  let destroyed = false;
  let hlsInstance = null;
  let hlsBlobUrl = '';
  let attachSeq = 0;
  let sourceIndex = pickDefaultSource(sources);
  let currentTrack = -1;
  let menuMode = null;
  let idleTimer = 0;
  let lastSaved = 0;
  let pendingSeek = 0;
  let pendingResumeNotify = false;
  let shouldAutoPlay = false;
  let autoMuted = false;
  let dragging = false;
  let dragRatio = 0;
  let lastKnownTime = 0;
  let errorNotified = false;
  let externalPanel = null;
  let externalUrl = '';
  let externalSeq = 0;
  let iframeLayer = null;
  let iframeEl = null;
  let iframeSeq = 0;
  const failedSources = new Set();

  const initial = getProgress(movie.id);
  const resumeAt = initial
    && Number.isFinite(Number(initial.currentTime))
    && initial.currentTime > 5
    && (!initial.duration || initial.currentTime < initial.duration - 15)
    ? Number(initial.currentTime)
    : 0;

  /* ---------- initial preferences ---------- */

  video.volume = prefs.volume;
  video.muted = prefs.muted;
  video.playbackRate = prefs.rate;

  /* ---------- helpers ---------- */

  const hasDuration = () => Number.isFinite(video.duration) && video.duration > 0;

  function trackLabels() {
    const seen = {};
    return subtitles.map((s) => {
      const base = s.language || 'English';
      seen[base] = (seen[base] || 0) + 1;
      return seen[base] > 1 ? `${base} ${seen[base]}` : base;
    });
  }

  function paintPlayState() {
    const playing = !video.paused && !video.ended;
    shell.classList.toggle('is-playing', playing);
    els.play.innerHTML = icon(playing ? 'pause' : 'play');
    els.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    els.play.title = playing ? 'Pause (space)' : 'Play (space)';
    els.bigPlay.innerHTML = icon(playing ? 'pause' : 'play');
    els.bigPlay.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    els.bigPlay.tabIndex = playing ? -1 : 0;
  }

  function wake(keepOpen = false) {
    shell.classList.remove('idle');
    clearTimeout(idleTimer);
    if (destroyed || keepOpen || menuMode || dragging) return;
    if (!video.paused && !video.ended && !shell.classList.contains('has-error')) {
      idleTimer = setTimeout(() => {
        if (!destroyed && !video.paused && !menuMode && !dragging && !shell.classList.contains('ended')) {
          shell.classList.add('idle');
        }
      }, 2800);
    }
  }

  function persistPrefs() {
    if (autoMuted) return;
    savePrefs({ volume: video.volume, muted: video.muted, rate: video.playbackRate });
  }

  /* ---------- progress bar & time ---------- */

  function setBar(ratio) {
    const pct = clamp(ratio * 100, 0, 100);
    els.played.style.width = `${pct}%`;
    els.thumb.style.left = `${pct}%`;
    els.progress.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  function updateTimeUI() {
    const d = hasDuration() ? video.duration : Number(movie.runtime) || 0;
    els.cur.textContent = fmtClock(video.currentTime || 0);
    els.dur.textContent = d ? fmtClock(d) : '0:00';
    if (!dragging) setBar(d ? clamp((video.currentTime || 0) / d, 0, 1) : 0);
    els.progress.setAttribute('aria-valuetext', `${fmtClock(video.currentTime || 0)} of ${fmtClock(d)}`);
  }

  function updateBuffered() {
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) {
      els.buffered.style.width = '0%';
      return;
    }
    let end = 0;
    const b = video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= (video.currentTime || 0) + 0.6 && b.end(i) > end) end = b.end(i);
    }
    els.buffered.style.width = `${clamp((end / d) * 100, 0, 100)}%`;
  }

  function ratioFromEvent(e) {
    const rect = els.progress.getBoundingClientRect();
    if (!rect.width) return 0;
    return clamp((e.clientX - rect.left) / rect.width, 0, 1);
  }

  function showTooltip(ratio) {
    const d = hasDuration() ? video.duration : Number(movie.runtime) || 0;
    els.tooltip.textContent = fmtClock(ratio * d);
    els.tooltip.style.left = `${clamp(ratio * 100, 4, 96)}%`;
  }

  function seekTo(seconds) {
    const d = hasDuration() ? video.duration : 0;
    const target = clamp(Number(seconds) || 0, 0, d || Number.MAX_SAFE_INTEGER);
    try {
      video.currentTime = target;
    } catch {
      // Seeking before metadata is ready is ignored by some browsers.
    }
    els.cur.textContent = fmtClock(target);
    if (d) setBar(target / d);
    lastKnownTime = target;
    wake();
  }

  function seekBy(delta) {
    seekTo((video.currentTime || 0) + delta);
  }

  /* ---------- progress persistence ---------- */

  function saveProgress() {
    if (destroyed) return;
    const t = video.currentTime || 0;
    const d = video.duration;
    if (t < 5 || !Number.isFinite(d) || d <= 0) return;
    if (t >= d - 12) {
      clearProgressEntry(movie.id);
      return;
    }
    saveProgressEntry(movie, t, d);
    lastSaved = performance.now();
  }

  /* ---------- captions ---------- */

  function ensureTracks() {
    if (video.querySelector('track')) return;
    const labels = trackLabels();
    subtitles.forEach((s, i) => {
      const tr = document.createElement('track');
      tr.kind = 'subtitles';
      tr.label = labels[i];
      tr.srclang = srclang(s.language);
      tr.src = withToken(s.url);
      video.appendChild(tr);
    });
  }

  function syncCcUI() {
    const on = currentTrack >= 0;
    els.cc.classList.toggle('off', !on);
    els.cc.classList.toggle('cc-off', !on);
    els.cc.classList.toggle('active', on);
    els.cc.setAttribute('aria-pressed', String(on));
    els.cc.title = on ? `Subtitles: ${trackLabels()[currentTrack]} (c)` : 'Subtitles (c)';
  }

  function applyTrackModes() {
    video.querySelectorAll('track').forEach((tr, i) => {
      if (tr.track) tr.track.mode = i === currentTrack ? 'showing' : 'disabled';
    });
    syncCcUI();
  }

  function setTrack(index) {
    if (index < 0 || !subtitles.length) {
      currentTrack = -1;
      applyTrackModes();
      return;
    }
    ensureTracks();
    currentTrack = Math.min(subtitles.length - 1, index);
    applyTrackModes();
    requestAnimationFrame(() => {
      if (!destroyed) applyTrackModes();
    });
  }

  function toggleCaptions() {
    if (!subtitles.length) {
      toast('No subtitles available for this film');
      return;
    }
    setTrack(currentTrack >= 0 ? -1 : 0);
    const labels = trackLabels();
    toast(currentTrack >= 0 ? `Subtitles: ${labels[currentTrack]}` : 'Subtitles off', '', 'cc');
    wake();
  }

  /* ---------- menus ---------- */

  function renderMenu() {
    if (menuMode === 'captions') {
      const labels = trackLabels();
      els.menu.innerHTML = `
        <div class="p-menu-title">Subtitles</div>
        <div class="p-menu-section">
          ${subtitles.length
            ? `<button type="button" class="p-menu-item${currentTrack < 0 ? ' active' : ''}" data-track="-1" role="menuitemradio" aria-checked="${currentTrack < 0}"><span>Off</span>${currentTrack < 0 ? icon('check') : ''}</button>
               ${labels.map((label, i) => `<button type="button" class="p-menu-item${currentTrack === i ? ' active' : ''}" data-track="${i}" role="menuitemradio" aria-checked="${currentTrack === i}"><span>${esc(label)}</span>${currentTrack === i ? icon('check') : ''}</button>`).join('')}`
            : '<div class="p-menu-item" style="cursor:default;color:var(--muted)"><span>No subtitles for this film</span></div>'}
        </div>`;
      return;
    }
    if (menuMode === 'settings') {
      const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
      els.menu.innerHTML = `
        <div class="p-menu-title">Video sources</div>
        <div class="p-menu-section">
          ${sources.map((s, i) => `<button type="button" class="p-menu-item${i === sourceIndex ? ' active' : ''}" data-source="${i}" role="menuitemradio" aria-checked="${i === sourceIndex}"><span>${esc(s.label)}${s.size ? ` · ${fmtSize(s.size)}` : ''}</span>${i === sourceIndex ? icon('check') : ''}</button>`).join('')}
        </div>
        <div class="p-menu-section">
          <div class="p-menu-title">Playback speed</div>
          ${speeds.map((sp) => {
            const active = Math.abs((video.playbackRate || 1) - sp) < 0.01;
            return `<button type="button" class="p-menu-item${active ? ' active' : ''}" data-speed="${sp}" role="menuitemradio" aria-checked="${active}"><span>${sp === 1 ? 'Normal' : `${sp}×`}</span>${active ? icon('check') : ''}</button>`;
          }).join('')}
        </div>`;
    }
  }

  function openMenu(mode) {
    if (menuMode === mode) {
      closeMenu();
      return;
    }
    menuMode = mode;
    renderMenu();
    els.menu.classList.add('open');
    wake(true);
  }

  function closeMenu() {
    if (!menuMode) return;
    menuMode = null;
    els.menu.classList.remove('open');
    wake();
  }

  /* ---------- audio ---------- */

  function syncVolumeUI() {
    const muted = video.muted || video.volume === 0;
    shell.classList.toggle('muted', muted);
    els.mute.innerHTML = icon(muted ? 'volume-mute' : 'volume');
    els.mute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    els.mute.title = muted ? 'Unmute (m)' : 'Mute (m)';
    els.volume.value = String(video.muted ? 0 : video.volume);
    els.volume.style.setProperty('--val', `${(video.muted ? 0 : video.volume) * 100}%`);
  }

  function setVolume(value) {
    autoMuted = false;
    const val = clamp(Math.round(value * 100) / 100, 0, 1);
    video.volume = val;
    video.muted = val === 0;
    wake();
  }

  function toggleMute() {
    autoMuted = false;
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 0.5;
    } else {
      video.muted = true;
    }
    wake();
  }

  /* ---------- playback control ---------- */

  async function attemptAutoplay() {
    try {
      await video.play();
    } catch (err) {
      if (destroyed) return;
      shell.classList.remove('buffering');
      // Browsers may block autoplay with sound. Gracefully fall back to muted
      // autoplay (without overwriting the user's saved sound preference).
      if (err && err.name === 'NotAllowedError' && !video.muted) {
        autoMuted = true;
        video.muted = true;
        try {
          await video.play();
        } catch {
          // User can press the big play button.
        }
      }
      paintPlayState();
      wake();
    }
  }

  async function play() {
    if (destroyed) return;
    if (shell.classList.contains('has-error')) {
      retryPlayback();
      return;
    }
    if (shell.classList.contains('ended') || video.ended) {
      replay();
      return;
    }
    try {
      await video.play();
    } catch (err) {
      if (err && err.name === 'NotAllowedError' && !video.muted) {
        autoMuted = true;
        video.muted = true;
        try {
          await video.play();
        } catch {
          // Ignore — the user can try again.
        }
      }
      shell.classList.remove('buffering');
      paintPlayState();
    }
  }

  function pause() {
    video.pause();
  }

  function togglePlay() {
    if (shell.classList.contains('iframe-mode')) return;
    if (shell.classList.contains('external-mode')) {
      if (externalUrl) openExternal();
      else toast('Resolving the stream…');
      wake();
      return;
    }
    if (video.paused || video.ended) play();
    else pause();
    wake();
  }

  function replay() {
    shell.classList.remove('ended', 'has-error');
    try {
      video.currentTime = 0;
    } catch {
      // ignore
    }
    play();
    wake();
  }

  /* ---------- sources ---------- */

  function updateSourceLabel() {
    const s = sources[sourceIndex];
    els.sourceLabel.textContent = `${movie.year ? `${movie.year} · ` : ''}${s.label}`;
  }

  function loadHlsLibrary() {
    return new Promise((resolve, reject) => {
      if (window.Hls) {
        resolve(window.Hls);
        return;
      }
      const script = document.createElement('script');
      script.src = '/vendor/hls.min.js';
      script.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js missing')));
      script.onerror = () => reject(new Error('hls.js failed to load'));
      document.head.appendChild(script);
    });
  }

  // Vercel's function egress gets an HTML 403 from tv.imgcdn.kim for the
  // master playlist, so the browser fetches the master itself (the host sends
  // CORS *), rewrites every URI to the same-origin URL-keyed proxy routes and
  // hands hls.js a blob manifest. Any failure falls back to the server route.
  async function clientMasterUrl(streamUrl) {
    const bootstrapUrl = streamUrl.replace('/sources/netmirror/stream/', '/sources/netmirror/bootstrap/');
    if (bootstrapUrl === streamUrl) return null;
    try {
      const infoRes = await fetch(bootstrapUrl, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!infoRes.ok) return null;
      const info = await infoRes.json();
      const masterUrl = String((info && info.url) || '');
      if (!/^https:\/\/tv\.imgcdn\.kim\//i.test(masterUrl)) return null;
      const masterRes = await fetch(masterUrl, { mode: 'cors', credentials: 'omit', cache: 'no-store' });
      if (!masterRes.ok) return null;
      const text = await masterRes.text();
      if (!text.startsWith('#EXTM3U')) return null;
      const base = new URL(masterUrl);
      const origin = window.location.origin;
      const proxyUrl = (raw) => {
        const resolved = new URL(raw, base).href;
        const encoded = btoa(resolved).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        // hls.js resolves relative URLs against the blob manifest base, so
        // the proxy links inside it must keep their origin.
        return `${origin}${withToken(`/api/v1/sources/netmirror/hls-url/${encoded}`)}`;
      };
      const rewritten = text
        .split(/\r?\n/)
        .map((line) => {
          const t = line.trim();
          if (!t) return line;
          if (t.startsWith('#')) {
            return line.replace(/URI="([^"]*)"/g, (match, raw) => {
              const uri = raw.trim();
              return uri ? `URI="${proxyUrl(uri)}"` : match;
            });
          }
          return proxyUrl(t);
        })
        .join('\n');
      return URL.createObjectURL(new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' }));
    } catch {
      return null;
    }
  }

  function isIframeSource(s) {
    return Boolean(s && s.playMode === 'iframe' && /^https:\/\//i.test(String(s.streamUrl || '')));
  }

  function isExternalSource(s) {
    return Boolean(s && (s.playMode === 'embed' || s.playMode === 'external' || s.playMode === 'magnet'));
  }

  function ensureIframeLayer() {
    if (iframeLayer) return iframeLayer;
    const wrap = document.createElement('div');
    wrap.className = 'p-iframe';
    wrap.id = 'p-iframe';
    wrap.innerHTML = `<iframe id="p-iframe-el" title="Backup video player" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
      <button type="button" class="p-iframe-open p-iframe-sources" id="p-iframe-sources" hidden>Change source</button>
      <a class="p-iframe-open" id="p-iframe-open" target="_blank" rel="noopener">Open in new tab</a>`;
    shell.appendChild(wrap);
    iframeLayer = wrap;
    iframeEl = wrap.querySelector('iframe');
    const sourcesBtn = wrap.querySelector('#p-iframe-sources');
    if (sourcesBtn) {
      sourcesBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openMenu('settings');
      });
    }
    return wrap;
  }

  function hideIframeMode() {
    if (!shell.classList.contains('iframe-mode') && !iframeEl) return;
    iframeSeq++;
    shell.classList.remove('iframe-mode');
    if (iframeEl) {
      try {
        iframeEl.src = 'about:blank';
      } catch {
        // ignore
      }
    }
  }

  // Backup sources are third-party embed players (resolved server-side when a
  // YoMovies page has no direct MP4 links). They run inside the same player
  // shell so the watch page stays self-contained, with a new-tab escape hatch.
  function showIframeSource(s) {
    hideExternalMode();
    hideIframeMode();
    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch {
        // ignore
      }
      hlsInstance = null;
    }
    if (hlsBlobUrl) {
      try {
        URL.revokeObjectURL(hlsBlobUrl);
      } catch {
        // ignore
      }
      hlsBlobUrl = '';
    }
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    shell.classList.remove('has-error', 'ended', 'is-playing', 'buffering', 'idle');
    shell.classList.add('iframe-mode');
    const wrap = ensureIframeLayer();
    const link = wrap.querySelector('#p-iframe-open');
    if (link) link.href = s.streamUrl;
    const sourcesBtn = wrap.querySelector('#p-iframe-sources');
    if (sourcesBtn) sourcesBtn.hidden = sources.length <= 1;
    if (iframeEl) {
      iframeEl.title = `${movie.title} — backup player`;
      if (iframeEl.src !== s.streamUrl) iframeEl.src = s.streamUrl;
    }
    iframeSeq = attachSeq + 1;
    updateSourceLabel();
  }

  function ensureExternalPanel() {
    if (externalPanel) return externalPanel;
    const el = document.createElement('div');
    el.className = 'p-external';
    el.id = 'p-external';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-live', 'polite');
    el.innerHTML = `<div class="p-external-kicker"></div>
      <h3 class="p-external-title"></h3>
      <p class="p-external-msg"></p>
      <div class="p-external-actions">
        <a class="btn btn-play btn-sm" id="p-external-open" target="_blank" rel="noopener" hidden></a>
      </div>
      <p class="p-external-note"></p>`;
    shell.appendChild(el);
    externalPanel = el;
    return el;
  }

  // External sources (AniPm embed sessions, YTS magnet links) cannot play in
  // the <video> element: the provider embed forbids iframing and torrents are
  // handed to the OS. The player resolves the source route to a URL and hands
  // it to a new tab / torrent client.
  function openExternal() {
    if (!externalUrl) return;
    const a = document.createElement('a');
    a.href = externalUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function hideExternalMode() {
    externalSeq++;
    externalUrl = '';
    shell.classList.remove('external-mode');
  }

  async function showExternalSource(s) {
    hideIframeMode();
    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch {
        // ignore
      }
      hlsInstance = null;
    }
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    shell.classList.add('external-mode');
    shell.classList.remove('has-error', 'ended', 'is-playing', 'buffering', 'idle');
    shell.classList.add('buffering');
    externalUrl = '';
    const panel = ensureExternalPanel();
    const kicker = panel.querySelector('.p-external-kicker');
    const titleEl = panel.querySelector('.p-external-title');
    const msg = panel.querySelector('.p-external-msg');
    const openLink = panel.querySelector('#p-external-open');
    const note = panel.querySelector('.p-external-note');
    panel.classList.remove('has-error');
    externalSeq++;
    const mySeq = externalSeq;
    kicker.textContent = s.playMode === 'embed' ? 'External player' : 'External source';
    titleEl.textContent = s.label || movie.title;
    msg.textContent = 'Resolving the stream…';
    note.textContent = '';
    openLink.hidden = true;
    openLink.removeAttribute('href');
    try {
      const res = await fetch(withToken(s.streamUrl), {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (destroyed || mySeq !== externalSeq) return;
      if (!res.ok || !data || !data.url) throw new Error((data && data.error) || 'Stream unavailable');
      externalUrl = String(data.url);
      const kind = String(data.type || 'external');
      if (kind === 'embed') {
        msg.textContent = 'This provider plays in its own secure player. Open it in a new tab to start watching.';
        openLink.innerHTML = `${icon('external')} Open player`;
        note.textContent = 'Opens on the provider’s site in a new tab — XstreamOne stays open here.';
      } else if (kind === 'magnet') {
        const bits = [data.quality, data.size ? fmtSize(data.size) : ''].filter(Boolean).join(' · ');
        msg.textContent = `Magnet link ready${bits ? ` — ${bits}` : ''}. Open it in your torrent client to download.`;
        openLink.innerHTML = `${icon('external')} Open magnet link`;
        note.textContent = 'Your browser hands magnet links to the torrent client installed on this device.';
      } else {
        msg.textContent = 'This source opens on the provider’s site.';
        openLink.innerHTML = `${icon('external')} Open source`;
        note.textContent = '';
      }
      openLink.href = externalUrl;
      openLink.hidden = false;
      shell.classList.remove('buffering');
      wake(true);
    } catch {
      if (destroyed || mySeq !== externalSeq) return;
      shell.classList.remove('buffering');
      panel.classList.add('has-error');
      msg.textContent = 'The provider did not return a playable link. Try again in a moment.';
      openLink.hidden = true;
      note.innerHTML = '<button type="button" class="btn btn-ghost btn-sm" id="p-external-retry">Retry</button>';
      const retryBtn = note.querySelector('#p-external-retry');
      if (retryBtn) {
        retryBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          loadSource(sourceIndex, { startAt: 0, autoplay: false });
        });
      }
    }
  }

  function nextHealthySource() {
    for (let step = 1; step <= sources.length; step++) {
      const idx = (sourceIndex + step) % sources.length;
      if (!failedSources.has(idx)) return idx;
    }
    return -1;
  }

  function showPlaybackError(message) {
    shell.classList.remove('buffering');
    shell.classList.add('has-error');
    paintPlayState();
    const s = sources[sourceIndex];
    els.errorMsg.textContent = message || `The ${s.label} stream didn’t load — the archive may be briefly unreachable. Retry, or switch to another source.`;
    els.nextSource.hidden = nextHealthySource() < 0;
    if (!errorNotified) {
      errorNotified = true;
      toast('Stream interrupted — retrying is usually enough', 'error', 'info');
    }
    wake();
  }

  // A dead source should not stall playback when another source is healthy:
  // mark it failed and move to the next untried one before showing the error.
  function handleSourceFailure() {
    failedSources.add(sourceIndex);
    const next = nextHealthySource();
    if (next >= 0) {
      errorNotified = false;
      shell.classList.remove('has-error');
      loadSource(next, { startAt: currentPlaybackTime(), autoplay: true });
      return;
    }
    showPlaybackError();
  }

  // NetMirror streams are HLS (m3u8). Chromium advertises canPlayType for HLS
  // even though its native pipeline cannot decode the stream, so hls.js is the
  // primary path whenever MSE is available; native HLS is only for iOS Safari.
  async function attachSource(url) {
    const seq = ++attachSeq;
    shell.classList.remove('external-mode');
    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch {
        // ignore
      }
      hlsInstance = null;
    }
    if (hlsBlobUrl) {
      try {
        URL.revokeObjectURL(hlsBlobUrl);
      } catch {
        // ignore
      }
      hlsBlobUrl = '';
    }
    const isHls = /\.m3u8($|\?)/i.test(url) || url.includes('/sources/netmirror/');
    if (isHls) {
      let Hls = null;
      try {
        Hls = await loadHlsLibrary();
      } catch {
        Hls = null;
      }
      if (destroyed || seq !== attachSeq) return;
      if (Hls && Hls.isSupported()) {
        let loadUrl = url;
        if (url.includes('/sources/netmirror/stream/')) {
          const blobUrl = await clientMasterUrl(url);
          if (destroyed || seq !== attachSeq) {
            if (blobUrl) {
              try {
                URL.revokeObjectURL(blobUrl);
              } catch {
                // ignore
              }
            }
            return;
          }
          if (blobUrl) {
            hlsBlobUrl = blobUrl;
            loadUrl = blobUrl;
          }
        }
        // Drop any native src left by a previous attach so MSE owns the element.
        video.removeAttribute('src');
        try {
          video.load();
        } catch {
          // ignore
        }
        const inst = new Hls({
          enableWorker: true,
          backBufferLength: 60,
          capLevelToPlayerSize: true,
        });
        hlsInstance = inst;
        let networkRetries = 0;
        let mediaRetries = 0;
        inst.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data || !data.fatal || destroyed || hlsInstance !== inst) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 3) {
            networkRetries += 1;
            setTimeout(() => {
              if (!destroyed && hlsInstance === inst) inst.startLoad();
            }, 500 * networkRetries);
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
            mediaRetries += 1;
            inst.recoverMediaError();
            return;
          }
          handleSourceFailure();
        });
        inst.loadSource(loadUrl);
        inst.attachMedia(video);
        return;
      }
    }
    video.src = url;
    video.load();
  }

  function loadSource(index, { startAt = 0, autoplay = false, resume = false } = {}) {
    if (destroyed) return;
    sourceIndex = clamp(index, 0, sources.length - 1);
    const s = sources[sourceIndex];
    lastKnownTime = Math.max(0, startAt || 0);
    pendingSeek = lastKnownTime > 1 ? lastKnownTime : 0;
    pendingResumeNotify = Boolean(resume && lastKnownTime > 0);
    shouldAutoPlay = Boolean(autoplay);
    shell.classList.remove('has-error', 'ended');
    shell.classList.add('buffering');
    updateSourceLabel();
    if (isIframeSource(s)) {
      showIframeSource(s);
      return;
    }
    hideIframeMode();
    if (isExternalSource(s)) {
      showExternalSource(s);
      return;
    }
    hideExternalMode();
    attachSource(withToken(s.streamUrl));
  }

  function currentPlaybackTime() {
    return Number.isFinite(video.currentTime) && video.currentTime > 1 ? video.currentTime : lastKnownTime;
  }

  function switchSource(index) {
    if (index === sourceIndex) return;
    const wasPlaying = shell.classList.contains('iframe-mode') || (!video.paused && !video.ended && !shell.classList.contains('has-error'));
    failedSources.delete(index);
    loadSource(index, { startAt: currentPlaybackTime(), autoplay: wasPlaying });
  }

  function retryPlayback() {
    shell.classList.remove('has-error');
    errorNotified = false;
    failedSources.delete(sourceIndex);
    loadSource(sourceIndex, { startAt: currentPlaybackTime(), autoplay: true });
  }

  function tryNextSource() {
    for (let step = 1; step <= sources.length; step++) {
      const idx = (sourceIndex + step) % sources.length;
      if (!failedSources.has(idx)) {
        shell.classList.remove('has-error');
        errorNotified = false;
        loadSource(idx, { startAt: currentPlaybackTime(), autoplay: true });
        return;
      }
    }
  }

  /* ---------- fullscreen & PiP ---------- */

  function isFullscreen() {
    return document.fullscreenElement === shell || document.webkitFullscreenElement === shell;
  }

  function syncFsUI() {
    const fs = isFullscreen();
    els.fs.innerHTML = icon(fs ? 'fullscreen-exit' : 'fullscreen');
    els.fs.setAttribute('aria-label', fs ? 'Exit fullscreen' : 'Fullscreen');
    els.fs.title = fs ? 'Exit fullscreen (f)' : 'Fullscreen (f)';
  }

  async function toggleFs() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (shell.requestFullscreen) await shell.requestFullscreen();
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    } catch {
      try {
        if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
      } catch {
        // Ignore — fullscreen may be blocked by the embedding context.
      }
    }
    syncFsUI();
    wake();
  }

  async function togglePip() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      toast('Picture-in-picture isn’t available right now', 'error');
    }
    wake();
  }

  /* ---------- media session ---------- */

  function setMediaState(state) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // ignore
    }
  }

  function updatePositionState() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
    if (!hasDuration()) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: video.duration,
        playbackRate: video.playbackRate || 1,
        position: Math.min(video.duration, Math.max(0, video.currentTime || 0)),
      });
    } catch {
      // ignore
    }
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: movie.title,
          artist: movie.director || 'XstreamOne',
          album: 'XstreamOne — public-domain cinema',
          artwork: [{ src: new URL(posterUrl(movie.id), location.origin).href, sizes: '600x900' }],
        });
      }
      const handlers = {
        play: () => play(),
        pause: () => pause(),
        seekbackward: (d) => seekBy(-(d.seekOffset || 10)),
        seekforward: (d) => seekBy(d.seekOffset || 10),
        seekto: (d) => {
          if (typeof d.seekTime === 'number') seekTo(d.seekTime);
        },
      };
      for (const [name, fn] of Object.entries(handlers)) {
        try {
          navigator.mediaSession.setActionHandler(name, fn);
        } catch {
          // Unsupported action in this browser.
        }
      }
    } catch {
      // Media Session is a progressive enhancement.
    }
  }

  /* ---------- endscreen ---------- */

  function renderEndScreen() {
    const related = Array.isArray(movie.related) ? movie.related.slice(0, 3) : [];
    els.endscreen.innerHTML = `
      <div class="eyebrow" style="margin:0">Up next</div>
      <h3>You finished ${esc(movie.title)}</h3>
      <p>Keep the marathon going with another pick from the catalogue.</p>
      <div class="p-endscreen-actions">
        <button type="button" class="btn btn-play btn-sm" id="p-replay">${icon('replay')} Watch again</button>
        <a class="btn btn-ghost btn-sm" href="/movie/${encodeURIComponent(movie.id)}" data-link>${icon('info')} Details</a>
      </div>
      ${related.length
        ? `<div class="p-endscreen-next">${related
            .map((r) => `<a class="end-mini" href="/watch/${encodeURIComponent(r.id)}" data-link><img src="${esc(posterUrl(r.id))}" alt="" loading="lazy"><span>${esc(r.title)}</span></a>`)
            .join('')}</div>`
        : ''}`;
  }

  /* ---------- media element events ---------- */

  function onLoadedMetadata() {
    if (destroyed) return;
    const d = video.duration;
    if (pendingSeek > 0 && Number.isFinite(d) && pendingSeek < d - 1) {
      try {
        video.currentTime = pendingSeek;
      } catch {
        // ignore
      }
      if (pendingResumeNotify) toast(`Resumed from ${fmtClock(pendingSeek)}`, '', 'clock');
    }
    pendingSeek = 0;
    pendingResumeNotify = false;
    if (currentTrack >= 0) applyTrackModes();
    updateTimeUI();
    updateBuffered();
    if (shouldAutoPlay) {
      shouldAutoPlay = false;
      attemptAutoplay();
    }
    wake();
  }

  function onTimeUpdate() {
    if (destroyed) return;
    lastKnownTime = video.currentTime || 0;
    if (!dragging) updateTimeUI();
    updateBuffered();
    updatePositionState();
    if (performance.now() - lastSaved > 4000) saveProgress();
  }

  function onPlay() {
    if (destroyed) return;
    paintPlayState();
    setMediaState('playing');
    wake();
  }

  function onPlaying() {
    if (destroyed) return;
    shell.classList.remove('buffering', 'has-error');
    errorNotified = false;
    paintPlayState();
    wake();
  }

  function onPause() {
    if (destroyed) return;
    shell.classList.remove('is-playing', 'idle');
    clearTimeout(idleTimer);
    paintPlayState();
    saveProgress();
    setMediaState(video.ended ? 'none' : 'paused');
  }

  function onWaiting() {
    if (destroyed || video.paused) return;
    shell.classList.add('buffering');
  }

  function onSeeking() {
    if (destroyed || video.paused) return;
    shell.classList.add('buffering');
  }

  function onSeeked() {
    if (destroyed) return;
    shell.classList.remove('buffering');
    updateTimeUI();
    updateBuffered();
  }

  function onEnded() {
    if (destroyed) return;
    clearProgressEntry(movie.id);
    shell.classList.remove('is-playing', 'buffering', 'idle');
    shell.classList.add('ended');
    paintPlayState();
    renderEndScreen();
    setMediaState('none');
    updateTimeUI();
  }

  function onError() {
    if (destroyed) return;
    if (!video.getAttribute('src')) return;
    handleSourceFailure();
  }

  video.addEventListener('loadedmetadata', onLoadedMetadata);
  video.addEventListener('durationchange', () => {
    if (destroyed) return;
    updateTimeUI();
    updateBuffered();
  });
  video.addEventListener('timeupdate', onTimeUpdate);
  video.addEventListener('progress', () => {
    if (!destroyed) updateBuffered();
  });
  video.addEventListener('play', onPlay);
  video.addEventListener('playing', onPlaying);
  video.addEventListener('pause', onPause);
  video.addEventListener('waiting', onWaiting);
  video.addEventListener('canplay', () => {
    if (!destroyed) shell.classList.remove('buffering');
  });
  video.addEventListener('seeking', onSeeking);
  video.addEventListener('seeked', onSeeked);
  video.addEventListener('ended', onEnded);
  video.addEventListener('error', onError);
  video.addEventListener('volumechange', () => {
    if (destroyed) return;
    syncVolumeUI();
    persistPrefs();
  });
  video.addEventListener('ratechange', () => {
    if (destroyed) return;
    persistPrefs();
    if (menuMode === 'settings') renderMenu();
  });

  /* ---------- progress bar pointer interaction ---------- */

  els.progress.addEventListener('pointerdown', (e) => {
    if (e.button != null && e.button !== 0) return;
    if (!hasDuration()) return;
    dragging = true;
    dragRatio = ratioFromEvent(e);
    els.progress.classList.add('scrubbing');
    try {
      els.progress.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setBar(dragRatio);
    showTooltip(dragRatio);
    els.cur.textContent = fmtClock(dragRatio * video.duration);
    e.preventDefault();
  });

  els.progress.addEventListener('pointermove', (e) => {
    const ratio = ratioFromEvent(e);
    showTooltip(ratio);
    if (!dragging) return;
    dragRatio = ratio;
    setBar(dragRatio);
    els.cur.textContent = fmtClock(dragRatio * (hasDuration() ? video.duration : Number(movie.runtime) || 0));
  });

  function endScrub(e, commit) {
    if (!dragging) return;
    dragging = false;
    els.progress.classList.remove('scrubbing');
    try {
      els.progress.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (commit && hasDuration()) seekTo(dragRatio * video.duration);
    else updateTimeUI();
    wake();
  }
  els.progress.addEventListener('pointerup', (e) => endScrub(e, true));
  els.progress.addEventListener('pointercancel', (e) => endScrub(e, false));
  els.progress.addEventListener('pointerleave', () => {
    if (!dragging) els.tooltip.style.opacity = '';
  });

  /* ---------- control buttons ---------- */

  els.play.addEventListener('click', togglePlay);
  els.bigPlay.addEventListener('click', togglePlay);
  els.back.addEventListener('click', () => seekBy(-10));
  els.fwd.addEventListener('click', () => seekBy(10));
  els.mute.addEventListener('click', toggleMute);
  els.volume.addEventListener('input', () => setVolume(Number(els.volume.value)));
  els.fs.addEventListener('click', toggleFs);
  els.pip.addEventListener('click', togglePip);

  if (!('pictureInPictureEnabled' in document) || !document.pictureInPictureEnabled || typeof video.requestPictureInPicture !== 'function') {
    els.pip.hidden = true;
  }

  els.cc.addEventListener('click', () => {
    if (!subtitles.length) {
      toast('No subtitles available for this film');
      return;
    }
    openMenu('captions');
  });
  els.settings.addEventListener('click', () => openMenu('settings'));

  els.menu.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = e.target.closest('[data-track], [data-speed], [data-source]');
    if (!item) return;
    if (item.dataset.track != null) {
      setTrack(Number(item.dataset.track));
      closeMenu();
    } else if (item.dataset.speed != null) {
      video.playbackRate = Number(item.dataset.speed);
      renderMenu();
      wake(true);
    } else if (item.dataset.source != null) {
      const idx = Number(item.dataset.source);
      switchSource(idx);
      closeMenu();
    }
  });

  els.endscreen.addEventListener('click', (e) => {
    if (e.target.closest('#p-replay')) {
      e.preventDefault();
      replay();
    }
  });
  els.retry.addEventListener('click', (e) => {
    e.stopPropagation();
    retryPlayback();
  });
  els.nextSource.addEventListener('click', (e) => {
    e.stopPropagation();
    tryNextSource();
  });

  /* ---------- shell interactions ---------- */

  const INTERACTIVE = 'button, a, input, select, .p-menu, .p-bottom, .p-top, .p-endscreen, .p-error';

  shell.addEventListener('click', (e) => {
    if (menuMode && !e.target.closest('.p-menu, #p-settings, #p-cc, #p-iframe-sources')) closeMenu();
    if (e.target.closest(INTERACTIVE)) return;
    if (shell.classList.contains('external-mode') || shell.classList.contains('iframe-mode')) return;
    togglePlay();
  });

  shell.addEventListener('dblclick', (e) => {
    if (e.target.closest(INTERACTIVE) || shell.classList.contains('iframe-mode')) return;
    toggleFs();
  });

  shell.addEventListener('pointermove', () => wake(), { passive: true });
  shell.addEventListener('pointerdown', () => wake(), { passive: true });
  shell.addEventListener('focusin', () => wake());
  shell.addEventListener('mouseleave', () => {
    if (!video.paused && !menuMode && !dragging && !shell.classList.contains('ended')) {
      clearTimeout(idleTimer);
      shell.classList.add('idle');
    }
  });

  /* ---------- keyboard shortcuts ---------- */

  function onKeyDown(e) {
    if (destroyed || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
    // Only respond while this watch page is actually on screen.
    if (!document.body.contains(shell)) return;
    if (shell.classList.contains('iframe-mode')) {
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFs();
        wake();
      }
      return;
    }

    switch (e.key) {
      case ' ':
      case 'k':
      case 'K':
        e.preventDefault();
        togglePlay();
        break;
      case 'ArrowRight':
      case 'l':
      case 'L':
        e.preventDefault();
        seekBy(10);
        break;
      case 'ArrowLeft':
      case 'j':
      case 'J':
        e.preventDefault();
        seekBy(-10);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setVolume((video.muted ? 0 : video.volume) + 0.05);
        toast(`Volume ${Math.round((video.muted ? 0 : video.volume) * 100)}%`, '', 'volume');
        break;
      case 'ArrowDown':
        e.preventDefault();
        setVolume((video.muted ? 0 : video.volume) - 0.05);
        toast(`Volume ${Math.round((video.muted ? 0 : video.volume) * 100)}%`, '', 'volume');
        break;
      case 'm':
      case 'M':
        e.preventDefault();
        toggleMute();
        toast(video.muted ? 'Muted' : 'Unmuted', '', video.muted ? 'volume-mute' : 'volume');
        break;
      case 'f':
      case 'F':
        e.preventDefault();
        toggleFs();
        break;
      case 'c':
      case 'C':
        e.preventDefault();
        toggleCaptions();
        break;
      case 'p':
      case 'P':
        if (!els.pip.hidden) {
          e.preventDefault();
          togglePip();
        }
        break;
      case 't':
      case 'T':
        e.preventDefault();
        openMenu('settings');
        break;
      case 'Escape':
        if (menuMode) closeMenu();
        break;
      default:
        if (/^[0-9]$/.test(e.key) && hasDuration()) {
          e.preventDefault();
          seekTo((Number(e.key) / 10) * video.duration);
        }
        break;
    }
    wake();
  }

  function onFullscreenChange() {
    if (!destroyed) syncFsUI();
  }

  function onVisibility() {
    if (document.hidden) saveProgress();
  }

  function onPageHide() {
    saveProgress();
  }

  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  /* ---------- teardown ---------- */

  addCleanup(() => {
    if (destroyed) return;
    saveProgress();
    destroyed = true;
    externalSeq++;
    externalUrl = '';
    hideIframeMode();
    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch {
        // ignore
      }
      hlsInstance = null;
    }
    if (hlsBlobUrl) {
      try {
        URL.revokeObjectURL(hlsBlobUrl);
      } catch {
        // ignore
      }
      hlsBlobUrl = '';
    }
    clearTimeout(idleTimer);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    try {
      if (document.fullscreenElement === shell) document.exitFullscreen().catch(() => {});
    } catch {
      // ignore
    }
    try {
      if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
    } catch {
      // ignore
    }
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = null;
      } catch {
        // ignore
      }
    }
  });

  /* ---------- boot ---------- */

  setupMediaSession();
  paintPlayState();
  syncVolumeUI();
  syncCcUI();
  syncFsUI();
  updateSourceLabel();
  updateTimeUI();
  updateBuffered();
  loadSource(sourceIndex, { startAt: resumeAt, autoplay: true, resume: true });
  wake();
}
