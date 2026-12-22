// Builds the data behind each page of the site from the performance record.
//
//   node pages.mjs build    write public/data/pages/
//
// Film and venue pages cover the whole record. The section pages (the film
// and venue indexes, Boroughs and Accessibility) are built once per period:
// the last 12 months, and each calendar year in the record, so that
// /london-cinemas and /2026/london-cinemas read from the same shapes.
//
// Inputs: data-record/ (record.mjs), data-static/ (borough outlines and ONS
// population), data-history/index.json (to know where the record ends) and,
// if present, data-combined/combined-data.json for what is on next.

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getMovieUrl } from "@clusterflick/catalogue/utils/get-movie-url";
import { getVenueUrl } from "@clusterflick/catalogue/utils/get-venue-url";
import {
  getLetterboxdRating,
  getImdbRating,
  getRottenTomatoesScore,
} from "@clusterflick/catalogue/utils/movie-ratings.mjs";
import {
  loadRecord,
  londonDay,
  londonHour,
  londonWeekday,
  londonMidnight,
  londonYear,
  dayToIso,
  isOlder,
  ageAt,
  isCaptioned,
  isForeignSubtitled,
  isOnFilm,
  A,
  O,
  OCCASIONS,
} from "./pages/record.mjs";
import { filmBlurb, venueBlurb, boroughsBlurb, accessibilityBlurb } from "./pages/blurbs.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RECORD_DIR = join(__dirname, "data-record");
const STATIC_DIR = join(__dirname, "data-static");
const INDEX_FILE = join(__dirname, "data-history", "index.json");
const COMBINED = join(__dirname, "data-combined", "combined-data.json");
const OUT_DIR = join(__dirname, "public", "data", "pages");

const DAY = 86_400_000;
const CLUSTERFLICK = "https://clusterflick.com";

// a film shown at this many venues or fewer counts as rare, for "programmed
// most like it": sharing blockbusters says nothing about two venues
const RARE_VENUES = 10;

function warn(message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::warning::${message}`);
  else console.warn(`Warning: ${message}`);
}

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
let bytesWritten = 0;
let filesWritten = 0;
function write(dir, path, value) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  const text = JSON.stringify(value);
  writeFileSync(file, text);
  bytesWritten += text.length;
  filesWritten++;
}

const round = (x, places = 3) => (x === null || Number.isNaN(x) ? null : Number(x.toFixed(places)));
const share = (part, whole) => (whole ? round(part / whole) : null);
const median = (values) => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mondayOf = (day) => day - ((day + 3) % 7); // 1970-01-01 was a Thursday
const slugOf = (path) => path.split("/").pop();

// --- groupings ---------------------------------------------------------------------

/** Row indices grouped by a column, in time order: a counting sort. */
function groupBy(column, size) {
  const counts = new Int32Array(size + 1);
  for (let i = 0; i < column.length; i++) counts[column[i] + 1]++;
  for (let k = 1; k <= size; k++) counts[k] += counts[k - 1];
  const offsets = counts.slice();
  const rows = new Int32Array(column.length);
  for (let i = 0; i < column.length; i++) rows[offsets[column[i]]++] = i;
  return (k) => rows.subarray(counts[k], counts[k + 1]);
}

// --- boroughs ---------------------------------------------------------------------

function loadBoroughs() {
  const { boroughs: shapes } = read(join(STATIC_DIR, "london-borough-boundaries.json"));
  const lines = readFileSync(join(STATIC_DIR, "borough-population.csv"), "utf8").trim().split("\n").slice(1);
  const population = {};
  for (const line of lines) {
    const [name, code, year, value] = line.split(",").map((s) => s.replace(/"/g, ""));
    const slug = name.toLowerCase().replace(/ /g, "-");
    population[slug] = { name, code, year, population: Number(value) };
  }
  const boroughs = Object.entries(shapes).map(([slug, geometry]) => {
    if (!population[slug]) throw new Error(`No population for borough ${slug}`);
    return { slug, ...population[slug], geometry };
  });
  return boroughs;
}

const inRing = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
function boroughAt(boroughs, geo) {
  if (!geo) return null;
  for (const b of boroughs) {
    const polygons = b.geometry.type === "Polygon" ? [b.geometry.coordinates] : b.geometry.coordinates;
    for (const [outer, ...holes] of polygons)
      if (inRing(geo.lon, geo.lat, outer) && !holes.some((h) => inRing(geo.lon, geo.lat, h))) return b;
  }
  return null;
}

// --- what's on next ---------------------------------------------------------------

// From the latest combined release, if the build has one: the performances
// after the record ends, by film and by venue, so a page can say "back on".
function loadUpcoming(end, venueByAnyId) {
  const byFilm = new Map();
  const byVenue = new Map();
  if (!existsSync(COMBINED)) return { byFilm, byVenue, available: false };
  const data = read(COMBINED);
  for (const movie of Object.values(data.movies ?? {})) {
    for (const perf of movie.performances ?? []) {
      if (perf.time < end) continue;
      const venueId = movie.showings?.[perf.showingId]?.venueId;
      const entry = { time: perf.time, film: movie.id, venue: venueByAnyId(venueId, data.venues?.[venueId]), bookingUrl: perf.bookingUrl ?? null };
      if (!byFilm.has(movie.id)) byFilm.set(movie.id, []);
      byFilm.get(movie.id).push(entry);
      if (entry.venue) {
        if (!byVenue.has(entry.venue.slug)) byVenue.set(entry.venue.slug, []);
        byVenue.get(entry.venue.slug).push(entry);
      }
    }
  }
  for (const list of [...byFilm.values(), ...byVenue.values()]) list.sort((a, b) => a.time - b.time);
  return { byFilm, byVenue, available: true, release: data.generatedAt ?? null };
}

// --- build ------------------------------------------------------------------------

function recordEnd(progress) {
  const { releases } = read(INDEX_FILE);
  const i = releases.findIndex((r) => r.tag === progress);
  if (i === -1 || !releases[i + 1]) throw new Error(`Cannot find the release after ${progress} in the index`);
  return Date.parse(releases[i + 1].publishedAt);
}

function periodsFor(start, end) {
  const periods = [{ key: "rolling", label: "the last 12 months", start: Math.max(start, end - 365 * DAY), end }];
  for (let year = londonYear(start); year <= londonYear(end - 1); year++) {
    const from = Math.max(start, londonMidnight(`${year}-01-01`));
    const to = Math.min(end, londonMidnight(`${year + 1}-01-01`));
    periods.push({ key: String(year), label: String(year), start: from, end: to, complete: to === londonMidnight(`${year + 1}-01-01`) });
  }
  return periods;
}

function build() {
  const started = Date.now();
  const rec = loadRecord(RECORD_DIR);
  const { cols, movies, venues, formats } = rec;
  const start = cols.time[0];
  const end = recordEnd(rec.progress);
  const periods = periodsFor(start, end);
  const boroughs = loadBoroughs();
  console.log(`Pages: ${rec.n} performances, ${movies.length} films, ${venues.length} venues, ${dayToIso(londonDay(start))} to ${dayToIso(londonDay(end - 1))}`);

  // --- venues: slugs and boroughs
  // Clusterflick sometimes gives a venue a new id (The Common Press became part
  // of a group in August 2026, for one). Two ids with the same name at the same
  // address are one venue: its screenings go to whichever id was used last.
  const lastShown = new Float64Array(venues.length);
  for (let i = 0; i < rec.n; i++) lastShown[cols.venue[i]] = Math.max(lastShown[cols.venue[i]], cols.time[i]);
  const sameVenue = new Map();
  const merged = new Map(); // venue index -> index it was merged into
  for (let k = 0; k < venues.length; k++) {
    const key = `${venues[k].name}|${venues[k].address ?? ""}`;
    const other = sameVenue.get(key);
    if (other === undefined) {
      sameVenue.set(key, k);
      continue;
    }
    const [keep, drop] = lastShown[k] > lastShown[other] ? [k, other] : [other, k];
    merged.set(drop, keep);
    sameVenue.set(key, keep);
  }
  if (merged.size) {
    for (let i = 0; i < rec.n; i++) if (merged.has(cols.venue[i])) cols.venue[i] = merged.get(cols.venue[i]);
    console.log(`  merged ${merged.size} venue id(s) into a newer id for the same venue`);
  }

  const venuePaths = new Map();
  for (const [k, v] of venues.entries()) {
    if (merged.has(k)) continue;
    let path = getVenueUrl({ name: v.name });
    if (venuePaths.has(path)) {
      warn(`Two different venues share the URL ${path}: ${venuePaths.get(path).id} and ${v.id}; using the id for the second`);
      path = `/venues/${v.id}`;
    }
    venuePaths.set(path, v);
    v.path = path;
    v.slug = slugOf(path);
    const b = boroughAt(boroughs, v.geo);
    v.borough = b ? { slug: b.slug, name: b.name } : null;
  }
  const live = (k) => venues[merged.get(k) ?? k];
  const venueById = new Map(venues.map((v, k) => [v.id, live(k)]));
  const venueByName = new Map(venues.map((v, k) => [v.name, live(k)]));

  // --- films: urls and ratings
  for (const m of movies) {
    m.path = m.isUnmatched ? null : getMovieUrl({ id: m.id, title: m.title });
    m.rating = m.ratings
      ? {
          letterboxd: ratingOf(getLetterboxdRating({ letterboxd: m.ratings.letterboxd }), m.ratings.letterboxd),
          imdb: ratingOf(getImdbRating({ imdb: m.ratings.imdb }), m.ratings.imdb),
          rottenTomatoes: ratingOf(getRottenTomatoesScore({ rottenTomatoes: m.ratings.rottentomatoes }), m.ratings.rottentomatoes),
        }
      : null;
  }

  const upcoming = loadUpcoming(end, (id, live) => venueById.get(id) ?? (live ? venueByName.get(live.name) : null) ?? null);
  if (!upcoming.available) console.log("  no data-combined/combined-data.json: pages will have no upcoming showings");

  // written to a sibling folder and swapped in at the end, so a failed build
  // leaves the previous pages in place
  const tmp = `${OUT_DIR}.tmp`;
  rmSync(tmp, { recursive: true, force: true });

  const byFilm = groupBy(cols.movie, movies.length);
  const byVenue = groupBy(cols.venue, venues.length);

  // venues each film was shown at, across the whole record
  const filmVenues = movies.map((_, k) => new Set(Array.from(byFilm(k), (i) => cols.venue[i])));

  const latestYear = periods.filter((p) => p.key !== "rolling").at(-1);
  const yearRank = rankFilms(cols, movies, latestYear);

  const recordWeek0 = mondayOf(londonDay(start));
  const recordWeeks = Math.floor((londonDay(end - 1) - recordWeek0) / 7) + 1;
  const weekIndex = (t) => Math.floor((londonDay(t) - recordWeek0) / 7);

  // --- film pages
  let filmPages = 0;
  for (let k = 0; k < movies.length; k++) {
    const m = movies[k];
    if (m.isUnmatched) continue;
    const rows = byFilm(k);
    if (!rows.length) continue;
    write(tmp, `films/${m.id}.json`, filmPage(m, rows, { cols, venues, formats, filmVenues: filmVenues[k], weekIndex, recordWeeks, recordWeek0, yearRank, latestYear, upcoming }));
    filmPages++;
  }

  // --- venue pages
  const similar = similarVenues(cols, movies, venues, byFilm, filmVenues);
  for (let k = 0; k < venues.length; k++) {
    const rows = byVenue(k);
    if (!rows.length) continue;
    const v = venues[k];
    const { page, programme } = venuePage(v, rows, { cols, movies, formats, filmVenues, weekIndex, recordWeeks, recordWeek0, start, end, similar: similar.get(k) ?? [], venues, upcoming });
    write(tmp, `venues/${v.slug}.json`, page);
    write(tmp, `venues/${v.slug}.programme.json`, programme);
  }

  // --- section pages, per period
  for (const period of periods) {
    const rows = [];
    for (let i = 0; i < rec.n; i++) if (cols.time[i] >= period.start && cols.time[i] < period.end) rows.push(i);
    const meta = { key: period.key, label: period.label, start: dayToIso(londonDay(period.start)), end: dayToIso(londonDay(period.end - 1)), complete: period.complete ?? null };
    write(tmp, `${period.key}/films.json`, { period: meta, ...filmIndex(rows, cols, movies, filmVenues) });
    write(tmp, `${period.key}/venues.json`, { period: meta, ...venueIndex(rows, cols, movies, venues) });
    write(tmp, `${period.key}/boroughs.json`, { period: meta, ...boroughsPage(rows, cols, movies, venues, boroughs) });
    write(tmp, `${period.key}/accessibility.json`, { period: meta, ...accessibilityPage(rows, cols, movies, venues) });
  }

  write(tmp, "boroughs-geo.json", {
    source: "Borough outlines from Clusterflick; residents from ONS mid-year population estimates",
    boroughs: Object.fromEntries(boroughs.map((b) => [b.slug, { name: b.name, geometry: b.geometry }])),
  });
  write(tmp, "meta.json", {
    record: { start: dayToIso(londonDay(start)), end: dayToIso(londonDay(end - 1)), endsAt: end, performances: rec.n, firstSeenFloor: rec.floor },
    periods: periods.map((p) => ({ key: p.key, label: p.label, start: dayToIso(londonDay(p.start)), end: dayToIso(londonDay(p.end - 1)), complete: p.complete ?? null })),
    upcomingFrom: upcoming.release ?? null,
  });

  rmSync(OUT_DIR, { recursive: true, force: true });
  renameSync(tmp, OUT_DIR);
  console.log(`  ${filmPages} film pages, ${venues.filter((_, k) => byVenue(k).length).length} venue pages, ${periods.length} periods`);
  console.log(`  ${filesWritten} files, ${(bytesWritten / 1e6).toFixed(1)} MB, in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

const ratingOf = (value, source) => (value === null || value === undefined ? null : { value, url: source?.url ?? null });

function rankFilms(cols, movies, period) {
  if (!period) return new Map();
  const counts = new Map();
  for (let i = 0; i < cols.time.length; i++)
    if (cols.time[i] >= period.start && cols.time[i] < period.end && !movies[cols.movie[i]].isUnmatched)
      counts.set(cols.movie[i], (counts.get(cols.movie[i]) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return new Map(ranked.map(([k], r) => [k, r + 1]));
}

// --- film page ---------------------------------------------------------------------

function filmPage(m, rows, ctx) {
  const { cols, venues, formats, weekIndex, recordWeeks, recordWeek0 } = ctx;
  const weeks = new Array(recordWeeks).fill(0);
  const perVenue = new Map();
  const days = new Set();
  let captioned = 0, foreign = 0, ad = 0, relaxed = 0, baby = 0, onFilm = 0, soldOut = 0;
  const occasionCounts = {};
  const formatCounts = {};
  for (const i of rows) {
    const t = cols.time[i];
    weeks[weekIndex(t)]++;
    days.add(londonDay(t));
    const v = cols.venue[i];
    const pv = perVenue.get(v) ?? { screenings: 0, first: t, last: t };
    pv.screenings++;
    pv.last = t;
    perVenue.set(v, pv);
    const a = cols.access[i];
    if (isCaptioned(m, a)) captioned++;
    if (isForeignSubtitled(m, a)) foreign++;
    if (a & A.audioDescription) ad++;
    if (a & A.relaxed) relaxed++;
    if (a & A.babyFriendly) baby++;
    const f = formats[cols.format[i]];
    if (isOnFilm(f)) onFilm++;
    if (f) for (const val of [f.source, f.presentation, f.dimension]) if (val) formatCounts[val] = (formatCounts[val] ?? 0) + 1;
    for (const o of OCCASIONS) if (cols.occasions[i] & O[o]) occasionCounts[o] = (occasionCounts[o] ?? 0) + 1;
    if (cols.soldOut[i] === 1) soldOut++;
  }
  const n = rows.length;
  const first = cols.time[rows[0]];
  const last = cols.time[rows[n - 1]];
  const runs = findRuns(rows, cols);
  const keeper = findKeeper(rows, cols, venues, perVenue.size);

  const venueList = [...perVenue.entries()]
    .map(([v, s]) => ({ slug: venues[v].slug, name: venues[v].name, screenings: s.screenings, first: dayToIso(londonDay(s.first)), last: dayToIso(londonDay(s.last)) }))
    .sort((a, b) => b.screenings - a.screenings || a.name.localeCompare(b.name));

  const older = isOlder(m, first);
  const rank = ctx.yearRank.get(cols.movie[rows[0]]) ?? null;
  const facts = {
    screenings: n,
    venues: perVenue.size,
    first: dayToIso(londonDay(first)),
    last: dayToIso(londonDay(last)),
    older,
    runs: runs.length,
    firstRun: runs[0] ?? null,
    keeper,
    onlyVenue: perVenue.size === 1 ? venueList[0].name : null,
    rank,
    rankPeriod: ctx.latestYear?.label ?? null,
    onFilmShare: n ? onFilm / n : 0,
  };

  const next = (ctx.upcoming.byFilm.get(m.id) ?? []).slice(0, 5).map((u) => ({
    time: u.time,
    venue: u.venue ? { slug: u.venue.slug, name: u.venue.name } : null,
    bookingUrl: u.bookingUrl,
  }));

  // trim the weekly series to the film's own span, with a week either side
  const w0 = Math.max(0, weekIndex(first) - 1);
  const w1 = Math.min(recordWeeks, weekIndex(last) + 2);

  return {
    id: m.id,
    path: m.path,
    title: m.title,
    year: m.year ?? null,
    releaseDate: m.releaseDate ?? null,
    duration: m.duration ?? null,
    classification: m.classification ?? null,
    genres: m.genres ?? [],
    directors: m.directors ?? [],
    originalLanguage: m.originalLanguage ?? null,
    older,
    blurb: filmBlurb(facts),
    totals: { screenings: n, venues: perVenue.size, days: days.size, first: facts.first, last: facts.last, soldOut },
    weeks: { start: dayToIso(recordWeek0 + w0 * 7), counts: weeks.slice(w0, w1) },
    runs,
    venues: venueList,
    shown: {
      captioned: share(captioned, n),
      subtitledNotEnglish: share(foreign, n),
      audioDescription: share(ad, n),
      relaxed: share(relaxed, n),
      babyFriendly: share(baby, n),
      onFilm: share(onFilm, n),
      formats: Object.fromEntries(Object.entries(formatCounts).map(([k, c]) => [k, share(c, n)])),
      occasions: occasionCounts,
    },
    ratings: m.rating,
    upcoming: next,
    clusterflickUrl: next.length ? `${CLUSTERFLICK}${m.path}` : null,
  };
}

// A run is a stretch of weeks with screenings, allowing up to three empty
// weeks inside it.
function findRuns(rows, cols) {
  const GAP = 3 * 7 * DAY + DAY;
  const runs = [];
  let cur = null;
  for (const i of rows) {
    const t = cols.time[i];
    if (!cur || t - cur.lastTime > GAP) {
      cur = { startTime: t, lastTime: t, screenings: 0, venues: new Set(), firstWeek: new Set() };
      runs.push(cur);
    }
    cur.lastTime = t;
    cur.screenings++;
    cur.venues.add(cols.venue[i]);
    if (t - cur.startTime < 7 * DAY) cur.firstWeek.add(cols.venue[i]);
  }
  return runs.map((r) => ({
    start: dayToIso(londonDay(r.startTime)),
    end: dayToIso(londonDay(r.lastTime)),
    weeks: Math.floor((londonDay(r.lastTime) - londonDay(r.startTime)) / 7) + 1,
    screenings: r.screenings,
    venues: r.venues.size,
    firstWeekVenues: r.firstWeek.size,
  }));
}

// One venue carrying a film that was once widely shown: from some point on,
// at least 85% of at least ten screenings over two months or more were there.
function findKeeper(rows, cols, venues, venueCount) {
  if (venueCount < 10 || rows.length < 20) return null;
  const tail = rows.subarray(Math.floor(rows.length * 0.8));
  const counts = new Map();
  for (const i of tail) counts.set(cols.venue[i], (counts.get(cols.venue[i]) ?? 0) + 1);
  const [keeper] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  let at = 0, total = 0, since = null;
  for (let j = rows.length - 1; j >= 0; j--) {
    const i = rows[j];
    total++;
    if (cols.venue[i] === keeper) at++;
    if (at >= 10 && at / total >= 0.85) since = j;
  }
  if (since === null) return null;
  const sinceTime = cols.time[rows[since]];
  const lastTime = cols.time[rows[rows.length - 1]];
  if (lastTime - sinceTime < 60 * DAY || since < rows.length * 0.2) return null;
  return { slug: venues[keeper].slug, name: venues[keeper].name, since: dayToIso(londonDay(sinceTime)) };
}

// --- venue page ---------------------------------------------------------------------

function similarVenues(cols, movies, venues, byFilm, filmVenues) {
  const rareCount = new Map(); // venue -> number of rare films it showed
  const shared = new Map(); // "a|b" -> count
  for (let k = 0; k < movies.length; k++) {
    if (movies[k].isUnmatched) continue;
    const set = filmVenues[k];
    if (set.size < 2 || set.size > RARE_VENUES) {
      if (set.size === 1) for (const v of set) rareCount.set(v, (rareCount.get(v) ?? 0) + 1);
      continue;
    }
    const list = [...set];
    for (const v of list) rareCount.set(v, (rareCount.get(v) ?? 0) + 1);
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++) {
        const key = list[x] < list[y] ? `${list[x]}|${list[y]}` : `${list[y]}|${list[x]}`;
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
  }
  const out = new Map();
  for (const [key, count] of shared) {
    if (count < 5) continue;
    const [a, b] = key.split("|").map(Number);
    const jaccard = count / (rareCount.get(a) + rareCount.get(b) - count);
    for (const [self, other] of [[a, b], [b, a]]) {
      if (!out.has(self)) out.set(self, []);
      out.get(self).push({ slug: venues[other].slug, name: venues[other].name, shared: count, score: round(jaccard) });
    }
  }
  for (const [k, list] of out) out.set(k, list.sort((x, y) => y.score - x.score).slice(0, 5));
  return out;
}

function venuePage(v, rows, ctx) {
  const { cols, movies, formats, filmVenues, weekIndex, recordWeeks, recordWeek0, start, end } = ctx;
  const n = rows.length;
  const weeks = new Array(recordWeeks).fill(0);
  const perFilm = new Map();
  const ages = [];
  const decades = {};
  let older = 0, knownAge = 0, onFilm = 0, captioned = 0, ad = 0, relaxed = 0, baby = 0;
  const programme = [];
  const filmTable = new Map();
  for (const i of rows) {
    const t = cols.time[i];
    const k = cols.movie[i];
    const m = movies[k];
    weeks[weekIndex(t)]++;
    const pf = perFilm.get(k) ?? { screenings: 0, last: t };
    pf.screenings++;
    pf.last = t;
    perFilm.set(k, pf);
    const o = isOlder(m, t);
    if (o !== null) {
      knownAge++;
      if (o) older++;
      ages.push(ageAt(m, t));
    }
    if (m.year) {
      const d = Math.floor(m.year / 10) * 10;
      decades[d] = (decades[d] ?? 0) + 1;
    }
    const a = cols.access[i];
    if (isCaptioned(m, a)) captioned++;
    if (a & A.audioDescription) ad++;
    if (a & A.relaxed) relaxed++;
    if (a & A.babyFriendly) baby++;
    const f = formats[cols.format[i]];
    if (isOnFilm(f)) onFilm++;

    if (!filmTable.has(k)) filmTable.set(k, filmTable.size);
    programme.push([
      t,
      filmTable.get(k),
      flagList(a, A),
      flagList(cols.occasions[i], O),
      f,
      cols.soldOut[i] === -1 ? null : cols.soldOut[i] === 1,
    ]);
  }

  const first = cols.time[rows[0]];
  const last = cols.time[rows[n - 1]];
  // full weeks: inside both the record and the venue's own span
  const wStart = Math.max(weekIndex(first) + 1, weekIndex(start) + 1);
  const wEnd = Math.min(weekIndex(last) - 1, weekIndex(end - 1) - 1);
  const full = wEnd >= wStart ? weeks.slice(wStart, wEnd + 1) : [];

  const films = [...perFilm.entries()]
    .map(([k, s]) => ({ id: movies[k].id, path: movies[k].path, title: movies[k].title, year: movies[k].year ?? null, screenings: s.screenings, last: dayToIso(londonDay(s.last)), onlyHere: !movies[k].isUnmatched && filmVenues[k].size === 1 }))
    .sort((a, b) => b.screenings - a.screenings || a.title.localeCompare(b.title));
  const onlyHere = films.filter((f) => f.onlyHere);
  const top = films[0];

  const facts = {
    screenings: n,
    titles: films.length,
    first: dayToIso(londonDay(first)),
    last: dayToIso(londonDay(last)),
    olderShare: knownAge ? older / knownAge : 0,
    medianAge: median(ages),
    onlyHere: onlyHere.length,
    fullWeeks: full.length,
    weekMin: full.length ? Math.min(...full) : 0,
    weekMax: full.length ? Math.max(...full) : 0,
    onFilmShare: onFilm / n,
    captionedShare: captioned / n,
    topFilm: top ? { title: top.title, share: top.screenings / n } : null,
  };

  const w0 = Math.max(0, weekIndex(first));
  const w1 = Math.min(recordWeeks, weekIndex(last) + 1);
  const next = ctx.upcoming.byVenue.get(v.slug) ?? [];

  const page = {
    id: v.id,
    slug: v.slug,
    path: v.path,
    name: v.name,
    address: v.address ?? null,
    geo: v.geo ?? null,
    type: v.type ?? null,
    structure: v.structure ?? null,
    programming: v.programming ?? null,
    groupName: v.groupName ?? null,
    url: v.url ?? null,
    borough: v.borough,
    blurb: venueBlurb(facts),
    totals: {
      screenings: n,
      titles: films.length,
      first: facts.first,
      last: facts.last,
      perWeek: full.length ? round(full.reduce((s, x) => s + x, 0) / full.length, 1) : null,
      fullWeeks: full.length ? { min: facts.weekMin, max: facts.weekMax } : null,
    },
    older: { share: round(facts.olderShare), medianAge: facts.medianAge },
    onlyHere: onlyHere.length,
    shown: { captioned: share(captioned, n), audioDescription: share(ad, n), relaxed: share(relaxed, n), babyFriendly: share(baby, n), onFilm: share(onFilm, n) },
    decades,
    weeks: { start: dayToIso(recordWeek0 + w0 * 7), counts: weeks.slice(w0, w1) },
    films: films.slice(0, 50),
    onlyHereFilms: onlyHere.slice(0, 50),
    similar: ctx.similar,
    upcoming: next.length,
    clusterflickUrl: next.length ? `${CLUSTERFLICK}${v.path}` : null,
  };

  return {
    page,
    programme: {
      columns: ["time", "film", "accessibility", "occasions", "format", "soldOut"],
      films: [...filmTable.keys()].map((k) => [movies[k].id, movies[k].title, movies[k].year ?? null, movies[k].path]),
      performances: programme,
    },
  };
}

const flagList = (bits, table) => {
  const out = [];
  for (const [k, b] of Object.entries(table)) if (bits & b) out.push(k);
  return out.length ? out : null;
};

// --- section pages -------------------------------------------------------------------

function filmIndex(rows, cols, movies, filmVenues) {
  const per = new Map();
  let unmatched = 0;
  for (const i of rows) {
    const k = cols.movie[i];
    if (movies[k].isUnmatched) {
      unmatched++;
      continue;
    }
    const p = per.get(k) ?? { screenings: 0, venues: new Set(), first: cols.time[i], last: cols.time[i] };
    p.screenings++;
    p.venues.add(cols.venue[i]);
    p.last = cols.time[i];
    per.set(k, p);
  }
  const films = [...per.entries()]
    .map(([k, p]) => {
      const m = movies[k];
      return [m.id, m.path, m.title, m.year ?? null, p.screenings, p.venues.size, dayToIso(londonDay(p.first)), dayToIso(londonDay(p.last)), isOlder(m, p.first)];
    })
    .sort((a, b) => b[4] - a[4]);
  return {
    totals: { screenings: rows.length, films: films.length, unmatchedScreenings: unmatched },
    columns: ["id", "path", "title", "year", "screenings", "venues", "first", "last", "older"],
    films,
  };
}

function venueIndex(rows, cols, movies, venues) {
  const per = new Map();
  for (const i of rows) {
    const v = cols.venue[i];
    const p = per.get(v) ?? { screenings: 0, films: new Set(), older: 0, known: 0 };
    p.screenings++;
    p.films.add(cols.movie[i]);
    const o = isOlder(movies[cols.movie[i]], cols.time[i]);
    if (o !== null) {
      p.known++;
      if (o) p.older++;
    }
    per.set(v, p);
  }
  const list = [...per.entries()]
    .map(([k, p]) => {
      const v = venues[k];
      return [v.slug, v.name, v.borough?.slug ?? null, v.type ?? null, v.groupName ?? null, p.screenings, p.films.size, share(p.older, p.known)];
    })
    .sort((a, b) => b[5] - a[5]);
  return {
    totals: { screenings: rows.length, venues: list.length },
    columns: ["slug", "name", "borough", "type", "group", "screenings", "films", "olderShare"],
    venues: list,
  };
}

function boroughsPage(rows, cols, movies, venues, boroughs) {
  const per = new Map(boroughs.map((b) => [b.slug, { screenings: 0, films: new Set(), venues: new Map(), older: 0, known: 0, captioned: 0 }]));
  let outside = 0;
  for (const i of rows) {
    const v = venues[cols.venue[i]];
    const p = v.borough && per.get(v.borough.slug);
    if (!p) {
      outside++;
      continue;
    }
    const m = movies[cols.movie[i]];
    p.screenings++;
    p.films.add(cols.movie[i]);
    p.venues.set(cols.venue[i], (p.venues.get(cols.venue[i]) ?? 0) + 1);
    const o = isOlder(m, cols.time[i]);
    if (o !== null) {
      p.known++;
      if (o) p.older++;
    }
    if (isCaptioned(m, cols.access[i])) p.captioned++;
  }
  const list = boroughs.map((b) => {
    const p = per.get(b.slug);
    return {
      slug: b.slug,
      name: b.name,
      population: b.population,
      screenings: p.screenings,
      films: p.films.size,
      venueCount: p.venues.size,
      per1k: round((p.screenings / b.population) * 1000, 1),
      olderShare: share(p.older, p.known),
      captioned: p.captioned,
      captionedPer100k: round((p.captioned / b.population) * 1e5, 1),
      venues: [...p.venues.entries()].sort((x, y) => y[1] - x[1]).map(([k, c]) => ({ slug: venues[k].slug, name: venues[k].name, screenings: c })),
    };
  });
  const sorted = [...list].sort((a, b) => a.per1k - b.per1k);
  const least = sorted[0];
  const med = median(list.map((b) => b.per1k));
  return {
    blurb: boroughsBlurb({ least, median: Math.round(med) }),
    populationYear: boroughs[0].year,
    totals: { screenings: rows.length, outsideBoroughs: outside },
    median: { per1k: round(med, 1) },
    boroughs: list,
  };
}

function accessibilityPage(rows, cols, movies, venues) {
  const grid = () => Array.from({ length: 7 }, () => new Array(24).fill(0));
  const grids = { all: grid(), captioned: grid(), relaxed: grid() };
  const totals = { screenings: 0, captioned: 0, subtitledNotEnglish: 0, audioDescription: 0, relaxed: 0, babyFriendly: 0, dogFriendly: 0 };
  const months = new Map();
  const groups = new Map();
  const perVenue = new Map();
  const weekday = Array.from({ length: 7 }, () => [0, 0]);
  let weekendEveningAll = 0, weekendEveningCap = 0;
  for (const i of rows) {
    const m = movies[cols.movie[i]];
    const a = cols.access[i];
    const t = cols.time[i];
    const cap = isCaptioned(m, a);
    const d = londonWeekday(t);
    const h = londonHour(t);
    totals.screenings++;
    grids.all[d][h]++;
    weekday[d][0]++;
    if (cap) {
      totals.captioned++;
      grids.captioned[d][h]++;
      weekday[d][1]++;
    }
    if (isForeignSubtitled(m, a)) totals.subtitledNotEnglish++;
    if (a & A.audioDescription) totals.audioDescription++;
    if (a & A.relaxed) {
      totals.relaxed++;
      grids.relaxed[d][h]++;
    }
    if (a & A.babyFriendly) totals.babyFriendly++;
    if (a & A.dogFriendly) totals.dogFriendly++;
    if ((d === 4 || d === 5) && h >= 17) {
      weekendEveningAll++;
      if (cap) weekendEveningCap++;
    }
    const month = dayToIso(londonDay(t)).slice(0, 7);
    const mo = months.get(month) ?? { screenings: 0, captioned: 0, relaxed: 0, babyFriendly: 0 };
    mo.screenings++;
    if (cap) mo.captioned++;
    if (a & A.relaxed) mo.relaxed++;
    if (a & A.babyFriendly) mo.babyFriendly++;
    months.set(month, mo);
    const v = venues[cols.venue[i]];
    const g = v.groupName ?? (v.structure === "solo" ? "Independents" : "Other");
    const gr = groups.get(g) ?? { screenings: 0, captioned: 0, venues: new Set() };
    gr.screenings++;
    gr.venues.add(cols.venue[i]);
    if (cap) gr.captioned++;
    groups.set(g, gr);
    const pv = perVenue.get(cols.venue[i]) ?? { screenings: 0, captioned: 0 };
    pv.screenings++;
    if (cap) pv.captioned++;
    perVenue.set(cols.venue[i], pv);
  }
  const n = totals.screenings;
  const relaxedEvening = grids.relaxed.reduce((s, row) => s + row.slice(18, 22).reduce((x, y) => x + y, 0), 0);
  const allEvening = grids.all.reduce((s, row) => s + row.slice(18, 22).reduce((x, y) => x + y, 0), 0);
  const weekendEvening = { all: share(weekendEveningAll, n), captioned: share(weekendEveningCap, totals.captioned) };
  return {
    blurb: accessibilityBlurb({ captionedOneIn: Math.round(n / Math.max(1, totals.captioned)), weekendEvening }),
    totals,
    shares: Object.fromEntries(Object.entries(totals).filter(([k]) => k !== "screenings").map(([k, c]) => [k, share(c, n)])),
    timing: {
      weekendEvening,
      eveningPeak: { all: share(allEvening, n), relaxed: share(relaxedEvening, totals.relaxed) },
      captionedByWeekday: weekday.map(([all, cap]) => share(cap, all)),
    },
    grids,
    months: [...months.entries()].sort().map(([month, mo]) => ({ month, captioned: share(mo.captioned, mo.screenings), relaxed: share(mo.relaxed, mo.screenings), babyFriendly: share(mo.babyFriendly, mo.screenings) })),
    groups: [...groups.entries()]
      .filter(([, g]) => g.screenings >= 5000)
      .map(([name, g]) => ({ name, venues: g.venues.size, screenings: g.screenings, captioned: share(g.captioned, g.screenings) }))
      .sort((a, b) => b.captioned - a.captioned),
    // the venues doing the most, never the least: see the structure doc
    mostCaptioned: [...perVenue.entries()]
      .filter(([, p]) => p.screenings >= 2000)
      .sort((a, b) => b[1].captioned - a[1].captioned)
      .slice(0, 10)
      .map(([k, p]) => ({ slug: venues[k].slug, name: venues[k].name, captioned: p.captioned, share: share(p.captioned, p.screenings) })),
  };
}

// --- cli -------------------------------------------------------------------------------

const commands = { build };
const command = process.argv[2];
if (!commands[command]) {
  console.error(`Usage: node pages.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(1);
}
commands[command]();
