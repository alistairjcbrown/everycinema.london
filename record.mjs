// The performance record: every screening that ran, with what it was, where,
// how it was presented, and when it was first listed.
//
// It uses the same windows as history.mjs, and for the same reason: each
// Clusterflick release is a snapshot of *future* performances, so the release
// published at A is the authority for showtimes in [A, B), where B is the next
// release. A performance that was cancelled before its window's release was cut
// is absent from that release and never recorded. history.mjs keeps only hourly
// counts per film; this keeps the performances themselves.
//
// Two things need more than one release, so they are carried between runs in
// data-record/state.json:
//
//   firstSeen  when a performance (showing id + time) first appeared in any
//              release. Tracked for every future performance in every release,
//              and moved into the record when its window is written. Anything
//              already listed in the first indexed release gets that release's
//              date, so a firstSeen equal to state.floor means "on or before".
//   progress   the last release whose window has been written. Releases must be
//              processed in publish order for firstSeen to be right, so a run
//              always resumes from here.
//
// Outputs, all in data-record/:
//
//   months/YYYY-MM.json  performances whose showtime falls in that London month
//   movies.json          last-known metadata for every film in the record
//   venues.json          last-known details for every venue in the record, plus
//                        aliases from the pre-27 Jan 2026 hashed venue ids
//   state.json           see above
//   ratings.json         the latest rating each source gave every film in the
//                        record, from clusterflick/data-matched
//
//   node record.mjs update [--to DATE] [--limit N]   write pending windows, in order
//   node record.mjs meta                             fill film metadata (original
//                                                    language) from departed-movies
//   node record.mjs ratings [--limit N]              apply data-matched releases
//                                                    not yet in ratings.json
//   node record.mjs stats                            sizes and counts, for checking
//
// The release index comes from history.mjs; run "node history.mjs index" first.

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  createWriteStream,
} from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_FILE = join(__dirname, "data-history", "index.json");
const RELEASES_DIR = join(__dirname, "data-releases", "record");

const argv = process.argv.slice(2);
const command = argv[0];
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
};

const OUT_DIR = flag("out", join(__dirname, "data-record"));
const MONTHS_DIR = join(OUT_DIR, "months");
const STATE_FILE = join(OUT_DIR, "state.json");
const MOVIES_FILE = join(OUT_DIR, "movies.json");
const VENUES_FILE = join(OUT_DIR, "venues.json");
const RATINGS_FILE = join(OUT_DIR, "ratings.json");

const REPO = "clusterflick/data-combined";

// Column order for a month's performance rows. Kept in each file so a reader
// never has to guess.
const COLUMNS = [
  "time", // epoch ms
  "showing", // index into the month's showings
  "screen",
  "format", // { source, presentation, dimension } or null
  "accessibility", // sorted list of flags that were true, or null
  "occasions", // sorted list of flags that were true, or null
  "soldOut", // true, false, or null when the venue doesn't say
  "firstSeen", // epoch ms of the first release that listed it
  "notes", // index into the month's notes, or null
];
const SHOWING_COLUMNS = ["id", "movie", "venue", "title", "url", "category"];

// --- helpers ---------------------------------------------------------------

function warn(message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${message}`);
  else console.warn(`Warning: ${message}`);
}

async function withRetry(label, work, attempts = 5) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt >= attempts) throw new Error(`${label}: ${err.message}`);
      const wait = 2 ** attempt * 500;
      console.warn(`  ${label} failed (${err.message}); retrying in ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

const readJson = (file, fallback) =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;

// write-then-rename, so an interrupted run never leaves a half-written file
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  renameSync(tmp, file);
}

const londonMonth = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
});
const monthOf = (ms) => londonMonth.format(ms).slice(0, 7);

const trueKeys = (obj) => {
  if (!obj) return null;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] === true)
    .sort();
  return keys.length ? keys : null;
};

const compactFormat = (format) => {
  if (!format) return null;
  const out = {};
  for (const k of ["source", "presentation", "dimension"])
    if (format[k]) out[k] = format[k];
  return Object.keys(out).length ? out : null;
};

async function download(release) {
  mkdirSync(RELEASES_DIR, { recursive: true });
  const file = join(RELEASES_DIR, `${release.tag}.json`);
  if (existsSync(file) && statSync(file).size === release.size) return file;
  await withRetry(release.tag, async () => {
    const res = await fetch(release.url, {
      headers: { "User-Agent": "everycinema.london" },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${file}.part`));
    renameSync(`${file}.part`, file);
  });
  return file;
}

// --- metadata ----------------------------------------------------------------

// Only what the site uses, with ids resolved to names so movies.json stands on
// its own. Cast is left out: it is large, and nothing planned needs it.
function movieMeta(movie, data) {
  const name = (table, id) => data[table]?.[id]?.name ?? null;
  const meta = {
    title: movie.title,
    year: movie.year ? Number(movie.year) : null,
    releaseDate: movie.releaseDate ?? null,
    duration: movie.duration ? Math.round(movie.duration / 60000) : null,
    classification: movie.classification ?? null,
    genres: (movie.genres ?? []).map((id) => name("genres", id)).filter(Boolean),
    directors: (movie.directors ?? [])
      .map((id) => name("people", id))
      .filter(Boolean),
    originalLanguage: movie.originalLanguage ?? null,
    originalTitle: movie.originalTitle ?? null,
    imdbId: movie.imdbId ?? null,
    collectionId: movie.collectionId ?? null,
    isUnmatched: movie.isUnmatched === true,
  };
  return meta;
}

// Keeps any value a later release has dropped (originalLanguage only exists
// from September 2026, for example), but lets a later release correct one.
function mergeMeta(previous, next) {
  if (!previous) return next;
  const out = { ...previous };
  for (const [k, v] of Object.entries(next)) {
    const empty = v === null || (Array.isArray(v) && v.length === 0);
    if (!empty || !(k in out)) out[k] = v;
  }
  return out;
}

function venueMeta(venue) {
  return {
    name: venue.name,
    address: venue.address ?? null,
    geo: venue.geo ?? null,
    type: venue.type ?? null,
    structure: venue.structure ?? null,
    programming: venue.programming ?? null,
    groupName: venue.groupName ?? null,
    url: venue.url ?? null,
  };
}

// Before 27 Jan 2026 venue ids were a hash of the name (8 hex characters);
// after, a domain, which always has a dot.
const isHashedId = (id) => /^[0-9a-f]{8}$/.test(id);

// --- update ------------------------------------------------------------------

function pendingReleases(releases, state) {
  const to = flag("to", null);
  const limit = Number(flag("limit", Infinity));
  const start = state.progress
    ? releases.findIndex((r) => r.tag === state.progress) + 1
    : 0;
  if (state.progress && start === 0)
    throw new Error(`state.progress ${state.progress} is not in the index`);
  const pending = [];
  // the newest release has no successor yet, so its window is still open
  for (let i = start; i < releases.length - 1 && pending.length < limit; i++) {
    if (to && releases[i].publishedAt >= to) break;
    pending.push([releases[i], releases[i + 1]]);
  }
  return pending;
}

// Showings and notes repeat across thousands of rows, so each month keeps one
// list of each and rows refer to them by index. The lookups are rebuilt on
// load and never written.
const lookups = new WeakMap();

function loadMonth(cache, month) {
  if (!cache.has(month)) {
    const data = readJson(join(MONTHS_DIR, `${month}.json`), {
      month,
      columns: COLUMNS,
      showingColumns: SHOWING_COLUMNS,
      releases: [],
      showings: [],
      notes: [],
      performances: [],
    });
    lookups.set(data, {
      showings: new Map(data.showings.map((s, i) => [s[0], i])),
      notes: new Map(data.notes.map((n, i) => [n, i])),
    });
    cache.set(month, data);
  }
  return cache.get(month);
}

function intern(month, table, key, make) {
  const index = lookups.get(month)[table];
  if (!index.has(key)) {
    index.set(key, month[table].length);
    month[table].push(make());
  }
  return index.get(key);
}

function processRelease(release, next, data, state, months, movies, venues) {
  const from = Date.parse(release.publishedAt);
  const to = Date.parse(next.publishedAt);
  let written = 0;

  for (const venue of Object.values(data.venues ?? {}))
    venues.venues[venue.id] = venueMeta(venue);

  for (const movie of Object.values(data.movies ?? {})) {
    let meta = null;
    for (const perf of movie.performances ?? []) {
      if (perf.time < from) continue;
      const key = `${perf.showingId}|${perf.time}`;
      state.firstSeen[key] ??= from;
      if (perf.time >= to) continue;

      // inside this release's window: it ran, as far as anyone can tell
      const showing = movie.showings?.[perf.showingId];
      if (!showing) {
        warn(`${release.tag}: performance with unknown showing ${perf.showingId}`);
        continue;
      }
      const month = loadMonth(months, monthOf(perf.time));
      if (month.releases.includes(release.tag)) continue; // already written
      const showingIndex = intern(month, "showings", perf.showingId, () => [
        perf.showingId,
        movie.id,
        showing.venueId,
        showing.title ?? null,
        showing.url ?? null,
        showing.category ?? null,
      ]);
      const notesIndex = perf.notes
        ? intern(month, "notes", perf.notes, () => perf.notes)
        : null;
      month.performances.push([
        perf.time,
        showingIndex,
        perf.screen ?? null,
        compactFormat(perf.format),
        trueKeys(perf.accessibility),
        trueKeys(perf.occasions),
        typeof perf.status?.soldOut === "boolean" ? perf.status.soldOut : null,
        state.firstSeen[key],
        notesIndex,
      ]);
      written++;
      meta ??= movieMeta(movie, data);
    }
    if (meta) movies[movie.id] = mergeMeta(movies[movie.id], meta);
  }

  // Everything before the next release's date is settled: written, or gone.
  for (const key of Object.keys(state.firstSeen))
    if (Number(key.slice(key.lastIndexOf("|") + 1)) < to)
      delete state.firstSeen[key];

  for (const month of months.values())
    if (!month.releases.includes(release.tag)) {
      // mark every month this window reached, even those that got no rows
      const touched = month.performances.some((p) => p[0] >= from && p[0] < to);
      if (touched) month.releases.push(release.tag);
    }

  state.progress = release.tag;
  state.floor ??= from;
  return written;
}

// Hashed ids map to the domain id of the venue with the same name. Built from
// whatever is known, so it fills in as soon as a post-change release is read.
function buildAliases(venues) {
  const byName = new Map();
  for (const [id, v] of Object.entries(venues.venues))
    if (!isHashedId(id)) byName.set(v.name, id);
  for (const [id, v] of Object.entries(venues.venues)) {
    if (!isHashedId(id)) continue;
    const domain = byName.get(v.name);
    if (domain) {
      venues.aliases[id] = domain;
      delete venues.venues[id];
    }
  }
}

function flush(months, state, movies, venues) {
  for (const month of months.values()) {
    month.performances.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    writeJson(join(MONTHS_DIR, `${month.month}.json`), month);
  }
  writeJson(MOVIES_FILE, sortKeys(movies));
  writeJson(VENUES_FILE, {
    venues: sortKeys(venues.venues),
    aliases: sortKeys(venues.aliases),
  });
  writeJson(STATE_FILE, state);
}

const sortKeys = (obj) =>
  Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : 1)));

async function update() {
  const { releases } = readJson(INDEX_FILE, null) ?? {};
  if (!releases) throw new Error(`No ${INDEX_FILE}; run "node history.mjs index".`);
  const state = readJson(STATE_FILE, { progress: null, floor: null, firstSeen: {} });
  const movies = readJson(MOVIES_FILE, {});
  const venues = readJson(VENUES_FILE, { venues: {}, aliases: {} });
  const pending = pendingReleases(releases, state);
  console.log(`Record: ${pending.length} window(s) to write`);

  // Months stay cached for the run; a window only reaches the next month or so.
  const months = new Map();
  for (const [release, next] of pending) {
    const file = await download(release);
    const data = JSON.parse(readFileSync(file, "utf8"));
    const written = processRelease(release, next, data, state, months, movies, venues);
    buildAliases(venues);
    flush(months, state, movies, venues);
    rmSync(file);
    console.log(`  ${release.tag}: ${written} performances`);
    // drop months the remaining windows can no longer reach
    for (const key of months.keys())
      if (key < monthOf(Date.parse(next.publishedAt))) months.delete(key);
  }
}

// --- ratings -------------------------------------------------------------------

// data-matched publishes, about once a day, the ratings of the films listed at
// the time, keyed by TMDB id. A film that stopped being listed keeps the rating
// of the last release it was in, so ratings.json is built by applying every
// release in order, from the oldest not yet applied. Only films in the record
// are kept, and only the fields that @clusterflick/catalogue's rating helpers
// and the attribution links need.
const RATINGS_REPO = "clusterflick/data-matched";
const RATING_SOURCES = {
  letterboxd: (r) => ({ rating: r.rating, reviews: r.reviews, url: r.url }),
  imdb: (r) => ({ rating: r.rating, reviews: r.reviews, url: r.url }),
  rottentomatoes: (r) => ({
    critics: { all: { score: r.critics?.all?.score ?? null, reviews: r.critics?.all?.reviews ?? null } },
    audience: { all: { score: r.audience?.all?.score ?? null } },
    url: r.url,
  }),
  metacritic: (r) => ({
    critics: { rating: r.critics?.rating ?? null, reviews: r.critics?.reviews ?? null },
    url: r.url,
  }),
  moviedb: (r) => ({ rating: r.rating, reviews: r.reviews, url: r.url }),
  bechdel: (r) => ({ rating: r.rating, dubious: r.dubious ?? null, url: r.url }),
};

async function ratingReleases() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "everycinema.london",
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const all = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${RATINGS_REPO}/releases?per_page=100&page=${page}`;
    const batch = await withRetry(url, async () => {
      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return res.json();
    });
    if (!batch.length) break;
    for (const r of batch)
      if (!r.draft && !r.prerelease)
        all.push({
          tag: r.tag_name,
          publishedAt: r.published_at,
          assets: Object.fromEntries(r.assets.map((a) => [a.name, a.browser_download_url])),
        });
  }
  return all.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}

async function ratings() {
  const limit = Number(flag("limit", Infinity));
  const movies = readJson(MOVIES_FILE, {});
  const store = readJson(RATINGS_FILE, { release: null, films: {} });
  const releases = await ratingReleases();
  const start = store.release
    ? releases.findIndex((r) => r.tag === store.release) + 1
    : 0;
  const pending = releases.slice(start, start + limit);
  console.log(`Ratings: ${pending.length} release(s) to apply`);
  for (const release of pending) {
    let applied = 0;
    for (const [source, pick] of Object.entries(RATING_SOURCES)) {
      const url = release.assets[`${source}.json`];
      if (!url) continue;
      const data = await withRetry(`${release.tag}/${source}`, async () => {
        const res = await fetch(url, { headers: { "User-Agent": "everycinema.london" } });
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        return res.json();
      });
      for (const [id, value] of Object.entries(data)) {
        if (!movies[id] || !value) continue;
        (store.films[id] ??= {})[source] = pick(value);
        applied++;
      }
    }
    store.release = release.tag;
    store.films = sortKeys(store.films);
    writeJson(RATINGS_FILE, store);
    console.log(`  ${release.tag}: ${applied} rating(s)`);
  }
}

// --- meta ----------------------------------------------------------------------

// Films that left Clusterflick before originalLanguage existed only have it in
// departed-movies.json, the registry of films no longer listed.
async function meta() {
  const { releases } = readJson(INDEX_FILE, null);
  const latest = releases.at(-1);
  const url = latest.url.replace(/combined-data\.json$/, "departed-movies.json");
  const res = await withRetry("departed-movies", () =>
    fetch(url, { headers: { "User-Agent": "everycinema.london" } }).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
      return r.json();
    })
  );
  const movies = readJson(MOVIES_FILE, {});
  let filled = 0;
  for (const [id, m] of Object.entries(movies)) {
    const departed = res.movies?.[id];
    if (!departed) continue;
    const before = JSON.stringify(m);
    movies[id] = mergeMeta(movieMeta(departed, res), m);
    if (JSON.stringify(movies[id]) !== before) filled++;
  }
  writeJson(MOVIES_FILE, sortKeys(movies));
  console.log(`Meta: updated ${filled} film(s) from ${latest.tag} departed-movies.json`);
}

// --- stats ---------------------------------------------------------------------

function stats() {
  const size = (file) => {
    const buf = readFileSync(file);
    return `${(buf.length / 1e6).toFixed(1)} MB (${(gzipSync(buf).length / 1e6).toFixed(1)} MB gzipped)`;
  };
  if (!existsSync(MONTHS_DIR)) return console.log("No record yet.");
  for (const f of readdirSync(MONTHS_DIR).filter((f) => f.endsWith(".json")).sort()) {
    const m = readJson(join(MONTHS_DIR, f));
    console.log(
      `${m.month}: ${m.performances.length} performances, ${m.showings.length} showings, ${m.releases.length} releases, ${size(join(MONTHS_DIR, f))}`
    );
  }
  for (const f of [MOVIES_FILE, VENUES_FILE, STATE_FILE, RATINGS_FILE])
    if (existsSync(f)) console.log(`${f.replace(OUT_DIR + "/", "")}: ${size(f)}`);
}

const commands = { update, meta, ratings, stats };
if (!commands[command]) {
  console.error(`Usage: node record.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(1);
}
await commands[command]();
