#!/usr/bin/env node
// Builds server/data/catalog.json from Internet Archive public-domain / Creative Commons films.
// Only items carrying an explicit public-domain or Creative Commons license are admitted.
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT = resolve(ROOT, 'server/data/catalog.json');

const SEARCH = 'https://archive.org/advancedsearch.php';
const META = 'https://archive.org/metadata/';
const LICENSE_QUERY =
  '(licenseurl:*publicdomain* OR licenseurl:*creativecommons*)';
const COLLECTION_QUERY =
  '(collection:feature_films OR collection:film_noir OR collection:SciFi_Horror OR ' +
  'collection:classic_cartoons OR collection:silent_films OR collection:animationandcartoons OR ' +
  'collection:more_animation OR collection:animation_unsorted OR collection:westerns OR ' +
  'collection:Western_Films OR collection:Comedy_Films OR collection:film_scifi OR ' +
  'collection:Horror_Films OR collection:mysteryandcrime OR collection:Film_Noir)';
const QUERY = `mediatype:movies AND format:(MPEG4) AND ${LICENSE_QUERY} AND ${COLLECTION_QUERY} AND avg_rating:[3.2 TO 5] AND -collection:prelinger AND -collection:avgeeks AND -collection:classic_tv`;

const TARGET = Number(process.env.CATALOG_TARGET || 240);
const PAGES = Number(process.env.CATALOG_PAGES || 8);
const ROWS = 100;

const CANONICAL_GENRES = [
  'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary',
  'Drama', 'Family', 'Fantasy', 'Film Noir', 'History', 'Horror', 'Music', 'Mystery',
  'Romance', 'Sci-Fi', 'Silent Film', 'Thriller', 'War', 'Western',
];

const GENRE_RULES = [
  ['Sci-Fi', /\b(sci[- ]?fi|science fiction|science-fiction|space opera|space travel|space exploration|outer space|alien|aliens|robot|robots|android|cyborg|time travel|dystopi(a|an|c)|futuristic|post-apocalyptic)\b/i],
  ['Horror', /\b(horror|monster|monsters|zombie|zombies|vampire|vampires|ghost|ghosts|haunted|slasher|gore|demons?|occult|werewolf)\b/i],
  ['Film Noir', /\b(film noir|noir)\b/i],
  ['Mystery', /\b(mystery|whodunit|whodunnit)\b/i],
  ['Thriller', /\b(thriller|suspense)\b/i],
  ['Crime', /\b(crime|gangster|gangsters|detective|private eye|murder|heist|police|prison|mafia|robbery|bank robbery)\b/i],
  ['Comedy', /\b(comedy|comedies|humou?r|slapstick|satire|parody|screwball|romantic comedy|romcom)\b/i],
  ['Romance', /\b(romance|romantic|love story)\b/i],
  ['Western', /\b(western|westerns|cowboy|cowboys|wild west|frontier)\b/i],
  ['Animation', /\b(animation|animated|cartoon|cartoons|anime|stop motion|puppets?|popeye|betty boop|looney tunes|merrie melodies)\b/i],
  ['Documentary', /\b(documentary|documentaries|newsreel|docu)\b/i],
  ['Action', /\b(action|martial arts|kung fu|swashbuckler|espionage|spy)\b/i],
  ['Adventure', /\b(adventure|adventures|expedition|treasure island)\b/i],
  ['Drama', /\b(drama|dramatic|tragedy|melodrama|coming of age)\b/i],
  ['Music', /\b(musical|musicals|music|concert|opera|jazz|rock|band|dance|singing)\b/i],
  ['Fantasy', /\b(fantasy|fairy tale|magic|myth|mythology)\b/i],
  ['Silent Film', /\b(silent film|silent films|silent era|silent movie|silent cinema)\b/i],
  ['Family', /\b(children|kids|family film|family-friendly|muppets?)\b/i],
  ['War', /\b(war|world war|wwii|ww2|civil war|battle)\b/i],
  ['History', /\b(history|historical|biography|biographical)\b/i],
];

const COLLECTION_GENRES = {
  film_noir: ['Film Noir'],
  scifi_horror: ['Horror'],
  classic_cartoons: ['Animation'],
  animationandcartoons: ['Animation'],
  more_animation: ['Animation'],
  animation_unsorted: ['Animation'],
  silent_films: ['Silent Film'],
  western_films: ['Western'],
  westerns: ['Western'],
  comedy_films: ['Comedy'],
  film_scifi: ['Sci-Fi'],
  horror_films: ['Horror'],
  mysteryandcrime: ['Crime'],
  documentaries: ['Documentary'],
  documentary_films: ['Documentary'],
  musicals: ['Music'],
  romance: ['Romance'],
  action_adventure: ['Action', 'Adventure'],
  war: ['War'],
};

const BLOCK_TEXT =
  /\b(nudist|nudism|naturist|sexploitation|porn|xxx|erotic|erotica|snuff|holocaust|concentration camp|lynching|prostitution|venereal|abortion|miscarriage)\b/i;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getJson(url, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'XstreamOneCatalogBuilder/1.0 (+local demo)' },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      await sleep(500 * (i + 1));
    }
  }
  throw lastErr;
}

function asArray(v) {
  if (v == null) return [];
  return Array.isArray(v) ? v : [v];
}

function cleanText(raw) {
  if (raw == null) return '';
  let text = Array.isArray(raw) ? raw.join(' ') : String(raw);
  text = text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function parseRuntime(meta, file) {
  const candidates = [meta.runtime, file?.length];
  for (const raw of candidates) {
    if (raw == null) continue;
    const str = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(str)) {
      const secs = Math.round(Number(str));
      if (secs > 30) return secs;
    }
    const hms = str.match(/^(\d+):(\d{1,2}):(\d{1,2})$/);
    if (hms) {
      return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
    }
    const ms = str.match(/^(\d+):(\d{2})$/);
    if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  }
  const secs = Number(file?.length);
  return Number.isFinite(secs) && secs > 0 ? Math.round(secs) : null;
}

function parseYear(meta) {
  const raw = String(meta.year || meta.date || meta.publicdate || '').trim();
  const m = raw.match(/(1[89]\d{2}|20\d{2})/);
  return m ? Number(m[1]) : null;
}

function humanize(s) {
  return String(s)
    .replace(/[_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function classifyGenres(meta, subjects, collections) {
  const out = [];
  const push = (g) => {
    if (g && !out.includes(g) && CANONICAL_GENRES.includes(g)) out.push(g);
  };

  for (const c of collections) {
    const mapped = COLLECTION_GENRES[String(c).toLowerCase()];
    if (mapped) for (const g of mapped) push(g);
  }
  const subjectText = subjects.join(' | ');
  for (const [genre, re] of GENRE_RULES) {
    if (re.test(subjectText)) push(genre);
  }
  if (out.length === 0) push('Drama');
  return out.slice(0, 4);
}

function pickLicense(url) {
  const u = String(url || '');
  if (/publicdomain|public-domain|cc0/i.test(u)) {
    return { name: 'Public Domain', url: u };
  }
  if (/creativecommons/i.test(u)) {
    const m = u.match(/licenses\/([a-z-]+)\/([\d.]+)/i);
    const name = m ? `CC ${m[1].toUpperCase()} ${m[2]}` : 'Creative Commons';
    return { name, url: u };
  }
  return { name: 'Public Domain / Creative Commons', url: u };
}

function pickSources(meta) {
  const files = meta.files || [];
  const videos = [];
  for (const f of files) {
    const name = String(f.name || '');
    const fmt = String(f.format || '').toLowerCase();
    if (!/\.mp4$/i.test(name)) continue;
    if (!/(h\.?264|mpeg4|mp4)/.test(fmt)) continue;
    if (/sample|trailer|preview/i.test(name)) continue;
    const size = Number(f.size) || 0;
    if (size < 2_000_000) continue;
    const height = Number(f.height) || 0;
    const width = Number(f.width) || 0;
    videos.push({
      label: height >= 1080 ? '1080p' : height >= 720 ? '720p' : height >= 480 ? '480p' : height ? `${height}p` : 'SD',
      height: height || 0,
      width: width || 0,
      size,
      length: Number(f.length) || null,
      name,
      url: `https://archive.org/download/${encodeURIComponent(meta.metadata.identifier)}/${encodeURIComponent(name).replace(/%2F/g, '/')}`,
      fileName: name,
    });
  }
  // De-duplicate and keep the best quality ladder (max 3 sources).
  videos.sort((a, b) => b.height - a.height || b.size - a.size);
  const seen = new Set();
  const ladder = [];
  for (const v of videos) {
    const key = `${v.height}:${v.size}`;
    if (seen.has(key)) continue;
    if (ladder.some((x) => x.height === v.height)) continue;
    seen.add(key);
    ladder.push(v);
    if (ladder.length >= 3) break;
  }
  return ladder;
}

function pickSubtitles(meta) {
  const files = meta.files || [];
  const out = [];
  for (const f of files) {
    const name = String(f.name || '');
    if (/\.(srt|vtt)$/i.test(name) && !/thumbs\//i.test(name)) {
      out.push({
        fileName: name,
        language: /spanish|es\b/i.test(name) ? 'Spanish' : /french|fr\b/i.test(name) ? 'French' : 'English',
        format: /\.vtt$/i.test(name) ? 'vtt' : 'srt',
        url: `https://archive.org/download/${encodeURIComponent(meta.metadata.identifier)}/${encodeURIComponent(name)}`,
      });
    }
    if (out.length >= 2) break;
  }
  return out;
}

function pickImages(meta) {
  const id = encodeURIComponent(meta.metadata.identifier);
  const poster = `https://archive.org/services/img/${id}`;
  // The archive's item image is the only consistent thumbnail across items;
  // the UI layers its own typographic poster treatment over it.
  return { poster, backdrop: poster };
}

async function buildMovie(id, doc = {}) {
  let meta;
  try {
    meta = await getJson(META + encodeURIComponent(id));
  } catch {
    return null;
  }
  if (!meta || !meta.metadata) return null;
  const m = meta.metadata;
  if (m.mediatype && m.mediatype !== 'movies') return null;
  const licenseUrl = asArray(m.licenseurl).join(' ');
  if (!/publicdomain|public-domain|creativecommons|cc0/i.test(licenseUrl)) return null;

  const sources = pickSources(meta);
  if (!sources.length) return null;
  const best = sources[0];
  const runtime = parseRuntime(m, meta.files?.find((f) => f.name === best.fileName));
  if (!runtime || runtime < 45) return null;

  const title = cleanText(m.title) || humanize(id);
  const year = parseYear(m);
  const subjects = asArray(m.subject)
    .flatMap((s) => String(s).split(/[;,]/))
    .map((s) => s.trim())
    .filter(Boolean);
  const collections = asArray(m.collection).flatMap((c) => String(c).split(/[;,]/));
  const genres = classifyGenres(m, subjects, collections);
  const downloads = Number(doc.downloads ?? m.downloads) || 0;
  const rawRating = Number(doc.avg_rating ?? m.avg_rating);
  const rating = Number.isFinite(rawRating) && rawRating > 0 ? Math.round(rawRating * 10) / 10 : null;
  const { poster, backdrop } = pickImages(meta);
  if (!year || year < 1888 || year > 2026) return null;
  const rawDescription = cleanText(m.description);
  if (BLOCK_TEXT.test(title) || BLOCK_TEXT.test(subjects.join(' ')) || BLOCK_TEXT.test(rawDescription.slice(0, 300))) {
    return null;
  }
  if (/^three stooges/i.test(title) && /episodes/i.test(title)) return null;
  const description = rawDescription.length > 1400 ? rawDescription.slice(0, 1400).replace(/\s+\S*$/, '') + '…' : rawDescription;
  const director = cleanText(m.director || m.creator) || null;

  return {
    id: String(m.identifier),
    title,
    year,
    genres,
    synopsis: description || `${title}${year ? ` (${year})` : ''} — a public-domain film from the Internet Archive.`,
    director,
    runtime,
    rating,
    downloads,
    poster,
    backdrop,
    sources: sources.map(({ label, height, width, size, url, fileName }) => ({
      label,
      height,
      width,
      size,
      url,
      fileName,
    })),
    subtitles: pickSubtitles(meta),
    license: pickLicense(licenseUrl),
    sourceUrl: `https://archive.org/details/${encodeURIComponent(String(m.identifier))}`,
    added: String(m.publicdate || m.addeddate || '').slice(0, 10) || null,
  };
}

async function searchPage(page) {
  const params = new URLSearchParams();
  params.set('q', QUERY);
  for (const f of ['identifier', 'title', 'year', 'downloads', 'avg_rating', 'licenseurl']) {
    params.append('fl[]', f);
  }
  params.set('sort[]', 'downloads desc');
  params.set('rows', String(ROWS));
  params.set('page', String(page));
  params.set('output', 'json');
  const data = await getJson(`${SEARCH}?${params}`);
  return data?.response?.docs || [];
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const i = index++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        console.error(`  ! ${items[i]?.identifier || i}: ${err.message}`);
        results[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

async function main() {
  console.log(`Searching Internet Archive for public-domain / CC films…`);
  const candidates = [];
  const seen = new Set();
  for (let page = 1; page <= PAGES; page++) {
    const docs = await searchPage(page);
    if (!docs.length) break;
    for (const doc of docs) {
      if (!doc.identifier || seen.has(doc.identifier)) continue;
      seen.add(doc.identifier);
      candidates.push(doc);
    }
    console.log(`  page ${page}: +${docs.length} (${candidates.length} candidates)`);
  }

  console.log(`Fetching metadata for ${candidates.length} candidates…`);
  let done = 0;
  let builtCount = 0;
  const built = await mapLimit(candidates, 8, async (doc) => {
    const movie = await buildMovie(doc.identifier, doc);
    done++;
    if (movie) builtCount++;
    if (done % 50 === 0) console.log(`  checked ${done}/${candidates.length} → kept ${builtCount}`);
    return movie;
  });
  const movies = built.filter(Boolean);

  // De-duplicate by normalised title+year, keep the most downloaded copy.
  const byTitle = new Map();
  for (const m of movies) {
    const key = `${m.title.toLowerCase().replace(/[^a-z0-9]+/g, '')}|${m.year || ''}`;
    const prev = byTitle.get(key);
    if (!prev || m.downloads > prev.downloads) byTitle.set(key, m);
  }
  let list = [...byTitle.values()].sort((a, b) => b.downloads - a.downloads || (b.rating || 0) - (a.rating || 0));
  if (list.length > TARGET) list = list.slice(0, TARGET);

  const genres = new Map();
  for (const m of list) for (const g of m.genres) genres.set(g, (genres.get(g) || 0) + 1);

  const catalog = {
    meta: {
      name: 'XstreamOne',
      builtAt: new Date().toISOString(),
      count: list.length,
      source: 'Internet Archive (public-domain and Creative Commons licensed films)',
      licensePolicy:
        'Only items with an explicit public-domain or Creative Commons license URL are included.',
    },
    movies: list,
  };

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`\nWrote ${list.length} movies → ${OUT} (${(JSON.stringify(catalog).length / 1024).toFixed(1)} KB)`);
  console.log('Top genres:', [...genres.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([g, c]) => `${g}:${c}`).join(', '));
  console.log('Sample:', list.slice(0, 8).map((m) => `${m.title} (${m.year}) [${m.genres.join('/')}]`).join(' | '));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
