// Page blurbs, written by rules from computed facts.
//
// Each rule looks at the facts a page builder computed, and either passes with
// a sentence and a score or returns null. A page keeps its top two passing
// sentences, highest score first. Every number in a sentence comes straight
// from the facts, so a blurb can never say more than the data does: there is
// no "4K re-release" unless a fact says so.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const month = (iso) => MONTHS[Number(iso.slice(5, 7)) - 1];
const date = (iso) => `${Number(iso.slice(8, 10))} ${month(iso)}`;
const num = (n) => n.toLocaleString("en-GB");
const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const tenths = (share) => {
  const t = Math.round(share * 10);
  return t === 10 ? "Almost all" : `${WORDS[t][0].toUpperCase()}${WORDS[t].slice(1)} in ten`;
};
const ordinal = (n) => {
  if (n === 1) return "";
  const s = ["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10];
  return `${n}${s} `;
};

function pick(rules, facts, max = 2) {
  return rules
    .map((rule) => rule(facts))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((r) => r.text);
}

// --- films -----------------------------------------------------------------------

const filmRules = [
  // an older film that opened wide: a re-release
  (f) =>
    f.older && f.firstRun && f.firstRun.firstWeekVenues >= 20 && {
      score: 90,
      text: `Came back to London in ${month(f.firstRun.start)}, opening at ${num(f.firstRun.firstWeekVenues)} venues in its first week.`,
    },
  // a new film's opening
  (f) =>
    !f.older && f.firstRun && f.firstRun.firstWeekVenues >= 20 && {
      score: 80,
      text: `Opened on ${date(f.firstRun.start)} at ${num(f.firstRun.firstWeekVenues)} venues, and was shown for ${num(f.firstRun.weeks)} weeks.`,
    },
  // one venue carrying it after the rest let it go
  (f) =>
    f.keeper && {
      score: 85,
      text: `Since ${month(f.keeper.since)}, ${f.keeper.name} has kept it going almost alone.`,
    },
  // shown at a single venue
  (f) =>
    f.venues === 1 && {
      score: 70,
      text: `Shown only at ${f.onlyVenue}, ${f.screenings === 1 ? "once" : `${num(f.screenings)} times`}.`,
    },
  // comes and goes
  (f) =>
    f.runs >= 3 && {
      score: 60,
      text: `Came back ${num(f.runs - 1)} times, in ${num(f.runs)} separate runs.`,
    },
  // among the most screened
  (f) =>
    f.rank && f.rank <= 20 && {
      score: 75 - f.rank,
      text: `The ${ordinal(f.rank)}most-screened film in London in ${f.rankPeriod}.`,
    },
  // on film
  (f) =>
    f.onFilmShare >= 0.25 && f.screenings >= 5 && {
      score: 50,
      text: `${Math.round(f.onFilmShare * 100)}% of its screenings were on film prints.`,
    },
  // a fallback, so every film page says something
  (f) => ({
    score: 1,
    text: `${num(f.screenings)} ${f.screenings === 1 ? "screening" : "screenings"} at ${num(f.venues)} ${f.venues === 1 ? "venue" : "venues"}, between ${date(f.first)} and ${date(f.last)}.`,
  }),
];

export const filmBlurb = (facts) => pick(filmRules, facts);

// --- venues -----------------------------------------------------------------------

const venueRules = [
  (v) =>
    v.olderShare >= 0.6 && v.screenings >= 100 && {
      score: 90,
      text: `${tenths(v.olderShare)} of its screenings were older films, typically ${num(v.medianAge)} years old.`,
    },
  (v) =>
    v.onlyHere >= 20 && v.onlyHere / v.titles >= 0.2 && {
      score: 85,
      text: `${num(v.onlyHere)} of its ${num(v.titles)} titles played nowhere else in London.`,
    },
  (v) =>
    v.fullWeeks >= 8 && v.weekMin > 0 && v.weekMax / v.weekMin <= 1.5 && {
      score: 40,
      text: `Between ${num(v.weekMin)} and ${num(v.weekMax)} screenings in every full week.`,
    },
  (v) =>
    v.onFilmShare >= 0.05 && {
      score: 70,
      text: `${Math.round(v.onFilmShare * 100)}% of its screenings were on 35mm or 70mm film.`,
    },
  (v) =>
    v.captionedShare >= 0.05 && v.screenings >= 200 && {
      score: 65,
      text: `${Math.round(v.captionedShare * 100)}% of its screenings were captioned.`,
    },
  (v) =>
    v.topFilm && v.topFilm.share >= 0.1 && v.titles >= 10 && {
      score: 50,
      text: `Its busiest film, ${v.topFilm.title}, took ${Math.round(v.topFilm.share * 100)}% of its screenings.`,
    },
  (v) => ({
    score: 1,
    text: `${num(v.screenings)} ${v.screenings === 1 ? "screening" : "screenings"} of ${num(v.titles)} ${v.titles === 1 ? "film" : "films"}, between ${date(v.first)} and ${date(v.last)}.`,
  }),
];

export const venueBlurb = (facts) => pick(venueRules, facts);

// --- section pages -----------------------------------------------------------------

export function boroughsBlurb({ least, median }) {
  return [
    `${least.name}'s ${num(least.population)} residents had ${num(least.screenings)} ${least.screenings === 1 ? "screening" : "screenings"} in their borough, ${least.per1k} per 1,000 residents. The median borough had ${median}.`,
  ];
}

export function accessibilityBlurb({ captionedOneIn, weekendEvening }) {
  const out = [`One screening in ${num(captionedOneIn)} was captioned for deaf and hard-of-hearing audiences.`];
  if (weekendEvening.all - weekendEvening.captioned >= 0.04)
    out.push(
      `Friday and Saturday evenings held ${Math.round(weekendEvening.all * 100)}% of all screenings, but ${Math.round(weekendEvening.captioned * 100)}% of captioned ones.`
    );
  return out;
}
