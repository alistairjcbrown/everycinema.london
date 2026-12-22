// Loads data-record/ into flat, typed columns that the page builders can scan
// quickly, and the shared definitions every page uses (what counts as an older
// film, as captioned, as shown on film).

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));

// --- London time -------------------------------------------------------------
// UK clocks go forward at 01:00 UTC on the last Sunday of March and back at
// 01:00 UTC on the last Sunday of October. Working it out directly is exact and
// far faster than Intl for a million rows.

const lastSunday = (year, month) => {
  const d = new Date(Date.UTC(year, month + 1, 0)); // last day of the month
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.getTime() + 3600_000; // 01:00 UTC
};
const dstCache = new Map();
const isBst = (ms) => {
  const year = new Date(ms).getUTCFullYear();
  if (!dstCache.has(year))
    dstCache.set(year, [lastSunday(year, 2), lastSunday(year, 9)]);
  const [start, end] = dstCache.get(year);
  return ms >= start && ms < end;
};
export const londonMs = (ms) => ms + (isBst(ms) ? 3600_000 : 0);

const DAY = 86_400_000;
/** Days since 1970-01-01, by London date. */
export const londonDay = (ms) => Math.floor(londonMs(ms) / DAY);
export const londonHour = (ms) => new Date(londonMs(ms)).getUTCHours();
/** 0 = Monday … 6 = Sunday. */
export const londonWeekday = (ms) => (new Date(londonMs(ms)).getUTCDay() + 6) % 7;
export const dayToIso = (day) => new Date(day * DAY).toISOString().slice(0, 10);
export const londonYear = (ms) => new Date(londonMs(ms)).getUTCFullYear();
/** Epoch ms of London midnight starting the given ISO date. */
export const londonMidnight = (iso) => {
  const utc = Date.parse(`${iso}T00:00:00Z`);
  return isBst(utc) ? utc - 3600_000 : utc;
};

// --- flags -----------------------------------------------------------------------

export const ACCESS = ["audioDescription", "babyFriendly", "dogFriendly", "hardOfHearing", "relaxed", "subtitled"];
export const OCCASIONS = ["guestAppearance", "inConversation", "intro", "liveScore", "panel", "premiere", "preview", "qAndA"];
export const FILM_SOURCES = new Set(["16mm", "35mm", "70mm", "imax-70mm"]);

const bit = (list) => Object.fromEntries(list.map((k, i) => [k, 1 << i]));
export const A = bit(ACCESS);
export const O = bit(OCCASIONS);

// --- loading ---------------------------------------------------------------------

export function loadRecord(dir) {
  const movieMeta = read(join(dir, "movies.json"));
  const { venues: venueMeta, aliases } = read(join(dir, "venues.json"));
  const ratings = existsSync(join(dir, "ratings.json"))
    ? read(join(dir, "ratings.json")).films
    : {};
  const state = read(join(dir, "state.json"));

  const movieIds = [];
  const movieIndex = new Map();
  const venueIds = [];
  const venueIndex = new Map();
  const formats = [null];
  const formatIndex = new Map([["null", 0]]);
  const idx = (list, map, key) => {
    if (!map.has(key)) {
      map.set(key, list.length);
      list.push(key);
    }
    return map.get(key);
  };

  const months = readdirSync(join(dir, "months"))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => read(join(dir, "months", f)));
  const n = months.reduce((s, m) => s + m.performances.length, 0);

  const cols = {
    time: new Float64Array(n),
    firstSeen: new Float64Array(n),
    movie: new Int32Array(n),
    venue: new Int32Array(n),
    access: new Uint16Array(n),
    occasions: new Uint16Array(n),
    format: new Uint8Array(n),
    soldOut: new Int8Array(n), // 1, 0, or -1 when unknown
  };

  let i = 0;
  for (const month of months) {
    const c = Object.fromEntries(month.columns.map((name, k) => [name, k]));
    const s = Object.fromEntries(month.showingColumns.map((name, k) => [name, k]));
    const showingMovie = month.showings.map((sh) => idx(movieIds, movieIndex, sh[s.movie]));
    const showingVenue = month.showings.map((sh) => {
      const id = aliases[sh[s.venue]] ?? sh[s.venue];
      return idx(venueIds, venueIndex, id);
    });
    for (const row of month.performances) {
      cols.time[i] = row[c.time];
      cols.firstSeen[i] = row[c.firstSeen];
      cols.movie[i] = showingMovie[row[c.showing]];
      cols.venue[i] = showingVenue[row[c.showing]];
      let a = 0;
      for (const k of row[c.accessibility] ?? []) a |= A[k] ?? 0;
      cols.access[i] = a;
      let o = 0;
      for (const k of row[c.occasions] ?? []) o |= O[k] ?? 0;
      cols.occasions[i] = o;
      const f = row[c.format];
      cols.format[i] = f ? idx(formats, formatIndex, JSON.stringify(f)) : 0;
      cols.soldOut[i] = row[c.soldOut] === true ? 1 : row[c.soldOut] === false ? 0 : -1;
      i++;
    }
  }

  const movies = movieIds.map((id) => ({ id, ...(movieMeta[id] ?? { title: id, isUnmatched: true }), ratings: ratings[id] ?? null }));
  const venues = venueIds.map((id) => ({ id, ...(venueMeta[id] ?? { name: id }) }));
  const formatList = formats.map((f) => (f ? JSON.parse(f) : null));

  return {
    n,
    cols,
    movies,
    venues,
    formats: formatList,
    floor: state.floor,
    progress: state.progress,
  };
}

// --- definitions -------------------------------------------------------------------

const YEAR = 365.25 * DAY;

/** Released two or more years before the screening. Null when unknown. */
export function isOlder(movie, time) {
  if (movie.releaseDate) return time - Date.parse(movie.releaseDate) >= 2 * YEAR;
  if (movie.year) return londonYear(time) - movie.year >= 2;
  return null;
}

/** Age in whole years at the screening, or null. */
export function ageAt(movie, time) {
  if (movie.releaseDate) return Math.floor((time - Date.parse(movie.releaseDate)) / YEAR);
  if (movie.year) return londonYear(time) - movie.year;
  return null;
}

/** An English-language film is one we could identify with no other original language. */
export const isEnglish = (movie) => !movie.isUnmatched && !movie.originalLanguage;

/**
 * Captioned for deaf and hard-of-hearing audiences. Venues label captions as
 * "subtitled" or "hard of hearing", so either counts on an English-language
 * film. Subtitles on a film in another language are counted separately.
 */
export function isCaptioned(movie, access) {
  if (access & A.hardOfHearing) return movie.isUnmatched || isEnglish(movie);
  if (access & A.subtitled) return isEnglish(movie);
  return false;
}
export const isForeignSubtitled = (movie, access) =>
  Boolean(access & A.subtitled) && !movie.isUnmatched && Boolean(movie.originalLanguage);

export const isOnFilm = (format) => Boolean(format && FILM_SOURCES.has(format.source));
