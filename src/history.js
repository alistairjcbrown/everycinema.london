// Screening-history charts.
//
// Two data sources, loaded in that order so the headline charts paint first:
//   public/data/history-summary.json  (~9 KB)  daily totals + hour x weekday
//   public/data/history.json          (~2.3 MB) per-movie hour buckets
// Both are produced by history.mjs. See its header for how windows are sliced.

import {
  AgCharts,
  ModuleRegistry as ChartModuleRegistry,
  AllCommunityModule as AllChartModules,
} from "ag-charts-community";
// Heatmap is an AG Charts Enterprise series. Hour x weekday is a grid of
// magnitudes, which is what a heatmap is for — seven overlaid lines would be at
// the palette's ceiling and far harder to read the structure out of.
import {
  HeatmapSeriesModule,
  GradientLegendModule,
} from "ag-charts-enterprise";
import {
  createGrid,
  ModuleRegistry,
  themeQuartz,
  colorSchemeDark,
  ClientSideRowModelModule,
  TextFilterModule,
  NumberFilterModule,
  DateFilterModule, // agDateColumnFilter, for the Opening column
  RowSelectionModule, // select films to compare their runs
  TooltipModule, // headerTooltip on the Week 2 column
  enableDevValidations,
} from "ag-grid-community";

if (import.meta.env.DEV) enableDevValidations();

ModuleRegistry.registerModules([
  ClientSideRowModelModule,
  TextFilterModule, // agTextColumnFilter + its floating filter
  NumberFilterModule, // agNumberColumnFilter + its floating filter
  DateFilterModule, // agDateColumnFilter + its floating filter
  RowSelectionModule,
  TooltipModule, // agColumnHeader's tooltip, for the one column that needs a gloss
]);
ChartModuleRegistry.registerModules([
  ...AllChartModules,
  HeatmapSeriesModule,
  GradientLegendModule,
]);

// Validated against this page's actual surface (#18181b), not the palette
// default: all eight slots pass every check for line charts (worst adjacent CVD
// ΔE 8.4, normal-vision 19.3, all >= 3:1 contrast). Slot 1 is the site accent,
// so one blue serves the daily chart and the first compared film.
// Order is the CVD-safety mechanism — do not reorder without re-validating.
const SERIES = [
  "#3b82f6", // blue (site accent)
  "#d95926", // orange
  "#199e70", // aqua
  "#c98500", // yellow
  "#d55181", // magenta
  "#008300", // green
  "#9085e9", // violet
  "#e66767", // red
];
const SURFACE = "#1c1c20"; // the .card background these charts sit on
// Annotation, not data: school-holiday bands on the daily chart. Warm, so it
// reads as a different KIND of thing from the blue series, and only ever used at
// low opacity across a wide area. Fill and edge share one opacity so the band
// cannot grow a visible outline — see holidayCrossLines.
const HOLIDAY_WASH = "#c98500";
const HOLIDAY_WASH_OPACITY = 0.08;
// Weekend bands on the same chart. Neutral rather than warm — a second hue would
// read as a second KIND of event competing with the holidays, and these are only
// ever a backdrop. Fainter than the holiday wash too: there are ~30 of them
// across the axis where there are five holidays, so at equal weight the chart
// becomes a stripe pattern with a series somewhere behind it. Where a weekend
// falls inside a holiday the two washes stack, which is correct — it is both.
const WEEKEND_WASH = "#9aa4b2";
const WEEKEND_WASH_OPACITY = 0.06;
// Release markers on the concentration chart. Deliberately NOT the holiday warm:
// these mark a different kind of event, and a shared colour would imply otherwise.
// A neutral hairline, a couple of shades up from the gridlines so it reads as
// deliberate without competing with the series.
const OPENING_INK = "#52525b";

// Sequential ramp for magnitude — one hue, from the same blue family as slot 1,
// running from the card surface up to the lightest blue so an hour with nothing
// on simply is not there, and heat reads as light.
//
// Stops are fractions of the busiest cell rather than fixed values, so the ramp
// re-fits itself as the data grows. The second stop sits low deliberately: cell
// values are bimodal (55 of 168 are under 100, 100 are over 1,000), so without it
// every genuinely-quiet-but-not-empty hour would be indistinguishable from empty.
const RAMP = [
  [0, SURFACE],
  [0.025, "#0d366b"],
  [0.3, "#2a78d6"],
  [0.65, "#9ec5f4"],
  [1, "#cde2fb"],
];
// not a design cap on comparisons — just the point past which the run chart is
// unreadable and slow enough to freeze the page
const MAX_SERIES = 100;
const AXIS_INK = "#a1a1aa";
const GRID_INK = "#2e2e34";

const chartBase = {
  background: { fill: SURFACE },
  // top room so the highest y-axis tick label is not clipped by the plot edge
  padding: { top: 16, right: 16, bottom: 0, left: 4 },
  theme: {
    baseTheme: "ag-default-dark",
    overrides: {
      common: {
        axes: {
          number: {
            label: { color: AXIS_INK },
            gridLine: { style: [{ stroke: GRID_INK }] },
            line: { enabled: false },
          },
          time: {
            label: { color: AXIS_INK },
            gridLine: { enabled: false },
            line: { stroke: GRID_INK },
          },
        },
      },
    },
  },
};

// Set at the top level of each chart rather than through theme.overrides, so the
// spacing definitely lands: the default packs adjacent keys almost against each
// other, and `item.padding` is the gap between whole legend items while
// `marker.padding` separates each swatch from its own label.
const legendBase = {
  position: "bottom",
  spacing: 32,
  item: {
    padding: { left: 8, right: 44, top: 6, bottom: 6 },
    marker: { size: 10, padding: 10 },
    label: { color: "#e4e4e7", fontSize: 12 },
  },
};

const fmtInt = new Intl.NumberFormat("en-GB");
const fmtDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
// No weekday: a grid column, not a chart tooltip, so it stays narrow.
const fmtDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
// The note compares months, and the chart's axis already carries the year.
const fmtMonth = new Intl.DateTimeFormat("en-GB", { month: "long" });
const asDate = (iso) => new Date(`${iso}T12:00:00Z`); // midday avoids DST edges
const DAY_MS = 86400000;
const addDays = (iso, n) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS)
    .toISOString()
    .slice(0, 10);
const dayGap = (a, b) =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS,
  );
const el = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// School holidays
// ---------------------------------------------------------------------------

// Term dates are what the daily series is mostly made of. Measured against the
// term-time weekdays within a fortnight either side, holiday weekdays run 13-23%
// busier (Feb half term +20%, Easter +23%, May half term +14%), and essentially
// the whole lift is in the morning: 09:00-13:00 roughly doubles (+63% to +98%)
// while evenings do not move at all. That is the signature of a school holiday
// rather than of a big release, which would lift evenings too. Without the bands
// the spikes look like unexplained noise.
//
// London state-school dates, taken from the Royal Borough of Greenwich, which
// follows the standard London pattern — academies and voluntary-aided schools set
// their own, so these are representative rather than universal. Spans are the
// published holiday dates, end-INCLUSIVE.
//
// EXTEND THIS when the data rolls past the last entry: the calendar starts on
// 1 January of the current year, so a new academic year needs its dates adding
// from royalgreenwich.gov.uk/schools-and-education/school-term-dates
const SCHOOL_HOLIDAYS = [
  ["Christmas", "2026-01-01", "2026-01-04"],
  ["Feb half term", "2026-02-16", "2026-02-20"],
  ["Easter", "2026-03-30", "2026-04-10"],
  ["May half term", "2026-05-25", "2026-05-29"],
  ["Summer", "2026-07-21", "2026-09-01"],
  ["Oct half term", "2026-10-26", "2026-10-30"],
  ["Christmas", "2026-12-21", "2027-01-01"],
];

const holidayOn = (iso) =>
  SCHOOL_HOLIDAYS.find(([, start, end]) => iso >= start && iso <= end)?.[0] ??
  null;

// Bands span whole days: the series plots each day at midday, so a band running
// midday-to-midday would visibly cut its own first and last day in half. Ranges
// therefore run from 00:00 on the first day to 00:00 on the day AFTER the last.
const startOfDay = (iso) => new Date(`${iso}T00:00:00Z`);
const startOfNextDay = (iso) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + DAY_MS);

// Breathing room past the last day plotted, so a series ending hard against the
// axis reads as finished rather than as cut off — which matters most on the daily
// chart, where the line that reaches the edge is the dashed one and being cut off
// is a thing it could plausibly be. A week: visible at a glance, and nothing
// beside the two months the axis rounds out to when left to nice its own domain.
const AXIS_TAIL_DAYS = 7;
const axisEnd = (iso) => startOfNextDay(addDays(iso, AXIS_TAIL_DAYS));

// Clamped to the plotted range, and dropped entirely when they fall outside it:
// an unclamped band would stretch the axis domain into empty space (the summer
// holiday runs weeks past the last day there is data for) and leave the series
// squashed into part of the plot.
function holidayCrossLines(from, to) {
  return SCHOOL_HOLIDAYS.filter(
    ([, start, end]) => end >= from && start <= to,
  ).map(([name, start, end]) => ({
    type: "range",
    range: [
      startOfDay(start < from ? from : start),
      startOfNextDay(end > to ? to : end),
    ],
    // A wide wash rather than a saturated block, and a warm hue so it cannot be
    // mistaken for the blue the data is drawn in. The label wears axis ink, not
    // the band colour — it is chrome, not a series.
    fill: HOLIDAY_WASH,
    fillOpacity: HOLIDAY_WASH_OPACITY,
    // A range cross line strokes its own two edges in a bright contrasting
    // colour by default, which puts a pair of vertical rules on the plot per
    // holiday — louder than the data itself. Matching the edges to the fill, at
    // the same opacity, makes the boundary read as where the wash stops rather
    // than as a rule drawn over the chart.
    stroke: HOLIDAY_WASH,
    strokeOpacity: HOLIDAY_WASH_OPACITY,
    strokeWidth: 1,
    label: {
      text: name,
      // Above the plot, not inside: the half-term bands are only ~1% of a
      // seven-month axis, far too narrow to hold their own text, and the nearest
      // neighbouring band is six weeks away so centred labels do not collide.
      position: "top",
      color: AXIS_INK,
      fontSize: 11,
    },
  }));
}

// ---------------------------------------------------------------------------
// Weekends
// ---------------------------------------------------------------------------

// Saturday-and-Sunday as one band rather than two, so the pair reads as a single
// weekend and no hairline appears down the middle of it where two adjacent
// ranges meet. Same whole-day convention as the holiday bands: 00:00 on the
// Saturday to 00:00 on the Monday.
//
// A Sunday only opens a band of its own when it is the first day plotted — every
// other Sunday is already covered by the Saturday before it. Both ends are
// clamped to the plotted range for the same reason the holidays are: an
// overhanging band would stretch the axis into empty space.
function weekendCrossLines(from, to) {
  const first = Date.parse(`${from}T00:00:00Z`);
  const last = Date.parse(`${to}T00:00:00Z`);
  const bands = [];
  for (let t = first; t <= last; t += DAY_MS) {
    const weekday = new Date(t).getUTCDay(); // 0 Sun, 6 Sat
    if (weekday !== 6 && (weekday !== 0 || t !== first)) continue;
    const end = Math.min(t + (weekday === 6 ? 2 : 1) * DAY_MS, last + DAY_MS);
    bands.push({
      type: "range",
      range: [new Date(t), new Date(end)],
      fill: WEEKEND_WASH,
      fillOpacity: WEEKEND_WASH_OPACITY,
      // edges matched to the fill for the same reason as the holiday bands, and
      // more so here: 30-odd default-stroked ranges would be 60 vertical rules
      stroke: WEEKEND_WASH,
      strokeOpacity: WEEKEND_WASH_OPACITY,
      strokeWidth: 1,
    });
  }
  return bands;
}

// Weekends first so the holiday bands and their labels draw over the top, and so
// a holiday reads as the louder of the two where they overlap.
function dailyCrossLines(from, to) {
  return [
    ...(el("dailyWeekends").checked ? weekendCrossLines(from, to) : []),
    ...(el("dailyHolidays").checked ? holidayCrossLines(from, to) : []),
  ];
}

// ---------------------------------------------------------------------------
// Daily totals
// ---------------------------------------------------------------------------

// The provisional window is "what is currently listed", not a forecast: cinemas
// publish detailed schedules only ~4-5 days out, so its daily totals fall off a
// cliff (2,800 -> 700 overnight in the data as of writing). Drawing the full
// tail would render that listing horizon as a collapse in cinema-going, so the
// series is clipped where it stops being comparable to recent finalized days.
//
// Listings are close to all-or-nothing. Measured against what ran, from one
// morning release a week from February to December 2026: 1-3 days out ~100% of
// a day's screenings were already listed, and from 4-8 days out 10-55% were.
// The exception is a chain publishing next week's schedule in bulk, which leaves
// a multi-day shelf until it lands (observed 11 Aug 2026: the 14th-20th listed
// at 66-77% of normal in the morning and in full by that evening), and the floor
// has to stay above that, or a week of missing screenings reads as a collapse.
//
// Each day is held against the same weekday, the median of its last four in the
// finalized days, not against the median of every recent day. Weekends lift that
// median, so a quiet weekday was cut though fully listed: a floor at 90% of it
// cut 44 of 194 complete days in the sample, mostly in quiet spells like the
// fortnight after the summer holidays. Against the same weekday the lowest
// complete day was 84%, the shelf peaked at 73% and every other incomplete day
// was under 62%, so 80% sits in the gap.
const LISTED_FLOOR = 0.8;
const FLOOR_WEEKS = 4;

// The floor still cannot tell a day that is low because its listings are not out
// yet from one that is genuinely quiet: before Christmas 2026 the dashed line
// stopped on the 24th, and the dip (516 screenings against ~2,800 either side)
// only appeared once the day had passed. The difference is what comes after. The
// listing horizon does not recover, since every day past it is listed less fully
// still, while a quiet day is followed by normal ones. So a day under the floor
// is drawn when the day after it clears the floor again. One day only: a run of
// low days is how the horizon and the shelf look, and the line stops before it.
function clipProvisional(days, finalizedDays, boundary) {
  const first = Object.keys(finalizedDays).sort()[0];
  // a day more than a week out has listed days, not finalized ones, a week
  // before it, so walk back past those to the finalized days
  const sameWeekday = (date) => {
    const seen = [];
    for (let d = addDays(date, -7); d >= first; d = addDays(d, -7)) {
      if (d in finalizedDays) seen.push(finalizedDays[d]);
      if (seen.length === FLOOR_WEEKS) break;
    }
    if (!seen.length) return null;
    seen.sort((a, b) => a - b);
    const mid = Math.floor(seen.length / 2);
    return seen.length % 2 ? seen[mid] : (seen[mid - 1] + seen[mid]) / 2;
  };
  const clears = (date) => {
    const reference = sameWeekday(date);
    return reference !== null && (days[date] ?? 0) >= reference * LISTED_FLOOR;
  };
  const out = [];
  for (const date of Object.keys(days).sort()) {
    // the boundary day is only a part-day of listings and is charted separately;
    // testing it here would trip the cutoff before the full days are reached
    if (date <= boundary) continue;
    if (!clears(date) && !clears(addDays(date, 1))) break;
    out.push(date);
  }
  return out;
}

function renderDaily(summary) {
  const { finalized, provisional } = summary;
  const finalizedDays = { ...finalized.days };

  // The finalized/provisional boundary falls mid-day, so the last finalized day
  // is only partly measured. Its true total is the measured part plus what is
  // still listed for the rest of that day — so combine, and hand the day to the
  // provisional series rather than letting it read as a real fall.
  const boundary = finalized.partialDay;
  const boundaryTotal =
    (finalizedDays[boundary] || 0) + ((provisional?.days || {})[boundary] || 0);
  delete finalizedDays[boundary];

  const dates = Object.keys(finalizedDays).sort();
  const ranData = dates.map((date) => ({
    date: asDate(date),
    value: finalizedDays[date],
  }));

  // Each series carries its OWN data. With one shared dataset every datum would
  // hold both keys — one of them empty — and the shared tooltip would render the
  // empty one as "NaN" on every historical day.
  // The listed series repeats the last measured day so the dashed line continues
  // the solid one instead of floating free. That point is nudged a few hours later
  // so the two series never share an x: the tooltip gathers every series with a
  // datum at the hovered position, and on a 214-day axis a few hours is sub-pixel,
  // so the join still looks continuous while only one series can report it.
  // Each point carries its own tooltip rows, so a day that has already happened is
  // never described as "listed".
  const listedData = [];
  if (provisional) {
    const last = dates.at(-1);
    if (last) {
      const value = finalizedDays[last];
      listedData.push({
        date: new Date(asDate(last).getTime() + 6 * 3600 * 1000),
        value,
        rows: [{ label: "Screenings", value: fmtInt.format(value) }],
      });
    }
    // the boundary day is genuinely both — show the split rather than filing a
    // mostly-elapsed day under "listed"
    listedData.push({
      date: asDate(boundary),
      value: boundaryTotal,
      rows: [
        {
          label: "Already ran",
          value: fmtInt.format(finalized.days[boundary] || 0),
        },
        {
          label: "Still listed",
          value: fmtInt.format(provisional.days[boundary] || 0),
        },
      ],
    });
    for (const date of clipProvisional(
      provisional.days,
      finalizedDays,
      boundary,
    ))
      listedData.push({ date: asDate(date), value: provisional.days[date] });
  }

  const line = (data, yName, unit, extra) => ({
    type: "line",
    data,
    xKey: "date",
    yKey: "value",
    yName,
    stroke: SERIES[0],
    strokeWidth: 2,
    marker: { enabled: false, size: 8 },
    tooltip: {
      // renderer params carry `title`/`datum` but not the series key, so read the
      // value from the closure rather than a yKey that isn't there
      renderer: ({ datum }) => {
        const rows = datum.rows ?? [
          { label: unit, value: fmtInt.format(datum.value) },
        ];
        // Naming the holiday per day is what the bands cannot do: they are only
        // wide enough to carry one label each, and on the narrow ones that label
        // sits over the band rather than in it.
        const holiday = holidayOn(datum.date.toISOString().slice(0, 10));
        return {
          title: fmtDay.format(datum.date),
          data: holiday
            ? [...rows, { label: "School holiday", value: holiday }]
            : rows,
        };
      },
    },
    ...extra,
  });

  // the plotted span: the finalized days plus however many listed days survived
  // clipping, which is what the holiday and weekend bands are clamped to
  const plottedTo = (listedData.at(-1)?.date ?? asDate(dates.at(-1)))
    .toISOString()
    .slice(0, 10);

  // Kept on the module so the band toggles can swap the cross lines and hand the
  // same options back to update(), rather than re-running this whole render
  dailySpan = [dates[0], plottedTo];
  dailyOptions = {
    ...chartBase,
    // more top room than the other charts: the holiday band labels sit above the
    // plot, and the default 16px is only enough for the y-axis tick label
    padding: { ...chartBase.padding, top: 30 },
    container: el("dailyChart"),
    series: [
      line(ranData, "Screenings that ran", "Screenings"),
      line(listedData, "Listed, not yet run", "Screenings listed", {
        lineDash: [5, 4],
      }),
    ],
    axes: {
      x: {
        type: "time",
        position: "bottom",
        // Same as the concentration chart: pin the domain to the plotted span so
        // the axis cannot round out to the next two-month tick and leave weeks
        // of empty plot on the right. Whole days, matching the bands.
        nice: false,
        min: startOfDay(dailySpan[0]),
        max: axisEnd(dailySpan[1]),
        crossLines: dailyCrossLines(...dailySpan),
      },
      y: {
        type: "number",
        position: "left",
        min: 0,
        title: { enabled: false },
        label: { formatter: ({ value }) => fmtInt.format(value) },
      },
    },
    legend: legendBase,
  };
  dailyChart?.destroy();
  dailyChart = AgCharts.create(dailyOptions);

  const totals = Object.values(finalized.days);
  const busiest = Object.entries(finalized.days).sort((a, b) => b[1] - a[1])[0];
  el("stats").innerHTML = [
    ["Screenings recorded", fmtInt.format(finalized.performances)],
    ["Films", fmtInt.format(finalized.movies)],
    ["Days covered", fmtInt.format(totals.length)],
    [
      "Busiest day",
      `${fmtInt.format(busiest[1])}`,
      fmtDay.format(asDate(busiest[0])),
    ],
  ]
    .map(
      ([k, v, sub]) =>
        `<div class="stat"><span class="v">${v}</span><span class="k">${k}${
          sub ? ` · ${sub}` : ""
        }</span></div>`,
    )
    .join("");

  el("dailySub").textContent =
    `Every recorded screening across London's cinemas, ${fmtDay.format(
      asDate(Object.keys(finalized.days)[0]),
    )} to ${fmtDay.format(asDate(boundary))}.`;
  el("dailyNote").textContent = dailyNote();
  el("meta").textContent =
    `${fmtInt.format(finalized.performances)} screenings · ${
      finalized.windows
    } windows`;
}

// Only describe the bands that are actually drawn, and name them by colour once
// both can be on at the same time — "shaded" stops being enough to tell the
// reader which sentence is about which band.
function dailyNote() {
  const both = el("dailyHolidays").checked && el("dailyWeekends").checked;
  return [
    "Solid line: screenings that actually ran, taken from the release that was " +
      "current at the time. Dashed: what is currently listed for the days ahead — " +
      "cinemas publish schedules only a few days out, so it is shown only while it " +
      "stays comparable, and is not a forecast.",
    el("dailyHolidays").checked &&
      `${both ? "Amber bands" : "Shaded"}: London school holidays, which ` +
        "account for every spike in the series — half-term and Easter weekdays " +
        "run 14-23% busier than the term weeks either side, and almost all of " +
        "the extra screenings are morning ones.",
    el("dailyWeekends").checked &&
      `${both ? "Grey bands" : "Shaded"}: weekends, Saturday and Sunday.`,
  ]
    .filter(Boolean)
    .join(" ");
}

// Only the bands change, so the chart is updated rather than rebuilt. update()
// replaces the chart's options wholesale, so it is handed the stored options with
// the cross lines swapped — a partial object would drop the series with them.
function redrawDailyBands() {
  if (!dailyChart) return;
  dailyOptions.axes.x.crossLines = dailyCrossLines(...dailySpan);
  dailyChart.update(dailyOptions);
  el("dailyNote").textContent = dailyNote();
}

// ---------------------------------------------------------------------------
// When London goes to the cinema
// ---------------------------------------------------------------------------

// Monday first so the weekend sits together at the bottom of the grid
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Square cells mean the plot area has to hold cols:rows exactly. AG Charts has no
// aspect-ratio option for cartesian charts and `seriesArea` only controls padding,
// so the container is sized here instead. These constants are the room the axis
// labels and gradient legend take up around the plot — tune them if that chrome
// changes, since they are what the squareness rides on.
const HOURS_CHROME_X = 56;
const HOURS_CHROME_Y = 88;
const HOURS_MAX_CELL = 64; // past this the grid just becomes a wall of colour
// how much taller the daily chart sits than the heatmap it is sized against
const DAILY_EXTRA_HEIGHT = 90;

function fitSquareCells(container, cols, rows, matchHeight = []) {
  // Measure the PARENT, not the container. Setting max-width on the container
  // caps its own measurement, so once it had been narrowed it could never report
  // a wider box again and the grid could only ever shrink.
  const host = container.parentElement;
  const apply = () => {
    const style = getComputedStyle(host);
    const width =
      host.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    if (!width || width < 0) return;
    // Cap the cell rather than the height: capping height on a wide screen would
    // stretch cells into rectangles, so instead the grid stops growing and centres.
    const cell = Math.min((width - HOURS_CHROME_X) / cols, HOURS_MAX_CELL);
    const height = `${Math.round(cell * rows + HOURS_CHROME_Y)}px`;
    const maxWidth = `${Math.round(cell * cols + HOURS_CHROME_X)}px`;
    // only write when it actually changes, so the observer cannot retrigger
    // itself on its own mutation
    if (container.style.height !== height) container.style.height = height;
    if (container.style.maxWidth !== maxWidth)
      container.style.maxWidth = maxWidth;
    // Charts that only need to match the height, not the aspect ratio — they get
    // no max-width, so they still span the full card. Each entry may carry extra
    // pixels on top, for a chart that should track the grid as the window resizes
    // while sitting taller than it.
    for (const [other, extra = 0] of matchHeight) {
      const own = `${Math.round(cell * rows + HOURS_CHROME_Y + extra)}px`;
      if (other.style.height !== own) other.style.height = own;
    }
  };
  apply();
  new ResizeObserver(apply).observe(host);
}

function renderHours(summary) {
  const matrix = summary.hourWeekday;
  const data = [];
  for (const day of WEEK)
    for (let hour = 0; hour < 24; hour++)
      data.push({
        day,
        hour: String(hour).padStart(2, "0"),
        screenings: matrix[day][hour],
      });
  const busiest = Math.max(...data.map((d) => d.screenings));
  // Round the top of the scale up to a whole step so the gradient legend can tick
  // evenly and label its own maximum. Left at the raw 9,998 the ticks fall on the
  // colour stops instead — which are deliberately uneven, so they bunch up.
  const step = 2000;
  const ceiling = Math.ceil(busiest / step) * step;
  // Size before creating the chart so the first paint is square too. The other two
  // charts are matched to this height so the cards scale together, but the daily
  // chart gets extra: it is the headline series and the one carrying the most in a
  // single plot — 223 days, two series and the holiday bands — so it earns the room.
  fitSquareCells(el("hoursChart"), 24, WEEK.length, [
    [el("dailyChart"), DAILY_EXTRA_HEIGHT],
    [el("shareChart")],
  ]);

  AgCharts.create({
    ...chartBase,
    container: el("hoursChart"),
    data,
    series: [
      {
        type: "heatmap",
        xKey: "hour",
        yKey: "day",
        colorKey: "screenings",
        colorName: "Screenings",
        itemPadding: 1,
        colorScale: {
          // pin the domain to 0 so an empty hour lands exactly on the surface
          // colour, rather than on whatever the lowest cell happens to be
          domain: [0, ceiling],
          fills: RAMP.map(([at, color]) => ({ color, stop: at * ceiling })),
        },
        tooltip: {
          renderer: ({ datum }) => ({
            title: `${datum.day} ${datum.hour}:00`,
            data: [
              { label: "Screenings", value: fmtInt.format(datum.screenings) },
            ],
          }),
        },
      },
    ],
    axes: {
      x: { type: "category", position: "bottom", label: { color: AXIS_INK } },
      y: { type: "category", position: "left", label: { color: AXIS_INK } },
    },
    gradientLegend: {
      enabled: true,
      position: "bottom",
      // The bar defaults to a length that six ticks do not fit along: the top two
      // labels collided ("8k10k"). The card is ~1,100px wide, so there is room to
      // lengthen it rather than thin the ticks out — a longer ramp also reads more
      // like a scale, which is the job it is doing.
      gradient: { preferredLength: 260 },
      scale: {
        interval: { step },
        label: {
          color: AXIS_INK,
          fontSize: 12,
          minSpacing: 12,
          // "2k" rather than "2,000" — abbreviated so the ticks stay clear of each
          // other even on a narrow card, where the bar shrinks to fit
          formatter: ({ value }) =>
            value >= 1000
              ? `${+(value / 1000).toFixed(1)}k`
              : fmtInt.format(value),
        },
      },
    },
  });

  // the finding worth stating: every day peaks at 20:00, so the weekend is not a
  // different evening — it is a different morning
  const share = (day) => {
    const arr = matrix[day];
    const total = arr.reduce((a, b) => a + b, 0);
    return (100 * arr.slice(9, 12).reduce((a, b) => a + b, 0)) / total;
  };
  const weekend = (share("Sat") + share("Sun")) / 2;
  const week =
    ["Mon", "Tue", "Wed", "Thu"].reduce((a, d) => a + share(d), 0) / 4;
  el("hoursNote").textContent =
    `Every day of the week peaks at 20:00. The weekend difference is the morning: ` +
    `${weekend.toFixed(0)}% of weekend screenings start between 09:00 and 12:00, ` +
    `against ${week.toFixed(0)}% Monday to Thursday.`;
}

// ---------------------------------------------------------------------------
// Concentration
// ---------------------------------------------------------------------------

const TOP_N = 8;

// What counts as going wide: the share of one day's screenings a film has to take
// for that day to be its opening. This threshold is the only thing selecting which
// films get marked — every film that clears it and opened inside the window is
// drawn (12 of them so far this year), so it is also the dial for how busy the
// chart gets.
const OPENING_SHARE = 20;

// A wide release re-cuts the whole city's schedule overnight — on its first day a
// tentpole can take a third of every screening in London — and that is exactly
// what the steps in this series are. Marking them turns unexplained jumps into the
// story of the year's releases.
//
// Derived from the data rather than a hardcoded list of titles, so it stays true as
// the year goes on. A film's own opening is the first day it clears the threshold,
// which is NOT the same as the day it peaks: Spider-Man: Brand New Day opened at
// 24% and only reached 43% a day later. Results come back ordered by that peak, so
// the caller can name the year's most dominant film without re-deriving it.
function wideOpenings(byDay, movies) {
  const dates = Object.keys(byDay).sort();
  const films = new Map();

  for (const date of dates) {
    const counts = Object.values(byDay[date]);
    const total = counts.reduce((a, b) => a + b, 0);
    for (const [id, n] of Object.entries(byDay[date])) {
      const share = (100 * n) / total;
      const film = films.get(id) ?? { peak: 0, opened: null };
      if (share > film.peak) film.peak = share;
      // dates are walked in order, so the first one to clear the bar is the open
      if (film.opened === null && share >= OPENING_SHARE) film.opened = date;
      films.set(id, film);
    }
  }

  return (
    [...films]
      // An opening cannot be observed on the first day of the data. A film already
      // clearing the bar on day one was at that size before the window started, and
      // there is no earlier day here to have opened from — the test that finds every
      // other opening, "the first day it crosses the threshold", degenerates into
      // "it was already big" at the boundary. Avatar: Fire and Ash is the case: it
      // takes 20% of 1 January because it opened the previous December, and the
      // chart marked that as the year's first wide opening.
      .filter(([, film]) => film.opened !== null && film.opened !== dates[0])
      .sort((a, b) => b[1].peak - a[1].peak)
      .map(([id, film]) => ({
        title: movies[id]?.t ?? id,
        date: film.opened,
        peak: film.peak,
      }))
  );
}

// A stacked area of the top films' market share does not work on this data: the
// eight biggest films of the whole period account for only 26% of screenings, so
// the chart would be three-quarters "Other". Films turn over too fast. What is
// actually concentrated is any single DAY — its own top eight take a median 73% —
// so the honest measure is that share plotted over time: one series, no
// categorical palette, and it answers the same question.
// Per day, per film: how many screenings. Both the concentration chart and the
// changeover card are about how one day's screenings were divided up, so they
// share the roll-up rather than each walking the hour buckets themselves.
//
// The finalized/provisional boundary falls mid-day, so the last finalized day
// holds only the hours before it — a handful of late-night screenings when the
// boundary lands in the early morning. A part-day is not a day either question
// can be asked of: eight films out of five is trivially 100% concentration, and
// every film on it looks like it collapsed overnight. So complete the day from
// the provisional window (the same split renderDaily makes, and safe from double
// counting because the provisional window opens exactly where the finalized one
// closes), or drop the day when there is nothing to complete it with.
function dailyByFilm(blob, boundary) {
  const byDay = {};
  const add = (counts, onlyDay = null) => {
    for (const [id, hours] of Object.entries(counts))
      for (const [bucket, n] of Object.entries(hours)) {
        const day = bucket.slice(0, 10);
        if (onlyDay !== null && day !== onlyDay) continue;
        const into = (byDay[day] ||= {});
        into[id] = (into[id] || 0) + n;
      }
  };
  add(blob.finalized.counts);
  if (blob.provisional) add(blob.provisional.counts, boundary);
  else delete byDay[boundary];
  return byDay;
}

function renderShare(byDay, movies) {
  const dates = Object.keys(byDay).sort();
  const data = dates.map((date) => {
    const counts = Object.values(byDay[date]).sort((a, b) => b - a);
    const total = counts.reduce((a, b) => a + b, 0);
    const top = counts.slice(0, TOP_N).reduce((a, b) => a + b, 0);
    return {
      date: asDate(date),
      share: (100 * top) / total,
      films: counts.length,
      total,
    };
  });

  const openings = wideOpenings(byDay, movies);
  // more than one film can go wide on the same day, so a date maps to a list
  const openedOn = new Map();
  for (const { date, title } of openings)
    openedOn.set(date, [...(openedOn.get(date) ?? []), title]);

  shareChart?.destroy();
  shareChart = AgCharts.create({
    ...chartBase,
    container: el("shareChart"),
    series: [
      {
        type: "line",
        data,
        xKey: "date",
        yKey: "share",
        yName: `Top ${TOP_N} share`,
        stroke: SERIES[0],
        strokeWidth: 2,
        marker: { enabled: false, size: 8 },
        tooltip: {
          renderer: ({ datum }) => {
            const opened = openedOn.get(datum.date.toISOString().slice(0, 10));
            return {
              title: fmtDay.format(datum.date),
              data: [
                {
                  label: `Top ${TOP_N} films`,
                  value: `${datum.share.toFixed(0)}%`,
                },
                { label: "Films screening", value: fmtInt.format(datum.films) },
                { label: "Screenings", value: fmtInt.format(datum.total) },
                ...(opened
                  ? [{ label: "Opened wide", value: opened.join(", ") }]
                  : []),
              ],
            };
          },
        },
      },
    ],
    axes: {
      x: {
        type: "time",
        position: "bottom",
        // Pinned to the days plotted rather than left to the axis. A time axis
        // rounds its domain out to the next TICK, and the ticks here are two
        // months apart, so the series ending at midday on the 1st of a tick
        // month (where asDate puts every point) buys two months of empty plot.
        // Whole days, so the edges land on the same 00:00 the bands elsewhere
        // use, and the tick labels still fall on month boundaries.
        nice: false,
        min: startOfDay(dates[0]),
        max: axisEnd(dates.at(-1)),
        crossLines: openings.map(({ title, date }) => ({
          type: "line",
          value: asDate(date), // midday, where the day's own point sits
          stroke: OPENING_INK,
          strokeWidth: 1,
          label: {
            text: title,
            // Rotated and anchored to the bottom of the plot: the series never
            // goes below 49%, so the lower half is empty and a vertical label has
            // room to run its full title there without being truncated or
            // crossing the line it belongs to.
            position: "inside-bottom",
            rotation: -90,
            color: AXIS_INK,
            fontSize: 11,
          },
        })),
      },
      y: {
        type: "number",
        position: "left",
        min: 0,
        max: 100,
        title: { enabled: false },
        label: { formatter: ({ value }) => `${value}%` },
      },
    },
    legend: { enabled: false },
  });

  const shares = data.map((d) => d.share).sort((a, b) => a - b);
  const films = data.map((d) => d.films).sort((a, b) => a - b);
  // named from the data, not written in, so the example cannot go stale
  const biggest = openings[0];
  el("shareNote").textContent =
    `On a typical day the eight biggest films take ${shares[
      Math.floor(shares.length / 2)
    ].toFixed(
      0,
    )}% of all screenings, ranging from ${shares[0].toFixed(0)}% to ` +
    `${shares.at(-1).toFixed(0)}%. A median of ${films[Math.floor(films.length / 2)]} ` +
    `films screen somewhere in London on any given day, so the long tail is wide ` +
    `but thin. Vertical lines mark the year's widest openings, and each one steps ` +
    `the whole city up overnight` +
    (biggest
      ? `: ${biggest.title} reached ${biggest.peak.toFixed(0)}% of every ` +
        `screening in London.`
      : `.`);
}

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------
//
// The concentration chart above is about the shape of a day's programming; this
// one is about what arrives to shape it. Every release is one mark, placed on the
// day it opened and at the share of that day's screenings it took, so the card
// answers "what opened, and how big" without the reader having to infer either
// from a line that moved.
//
// The two facts it is built to show sit on top of each other. The floor is flat:
// a median release takes about 2% of its opening day, every month of the year,
// because London always has a dozen small films arriving. What moves is the
// ceiling, and it moves seasonally.

// What counts as a release rather than an event. Below this a film is a one-off
// booking, a preview evening or a single cinema's run — 6,189 films have screened
// this year and 308 cleared this bar, which is about the number of releases a year
// actually has.
const RELEASE_MIN = 20;

let releaseChart = null;

// Which of the candidate releases can actually carry their name, given how much
// room the chart has. AG Charts draws every label it is given and lets them
// overprint, and long film titles on a year-wide axis collide readily: at the
// page's full width "The Super Mario Galaxy Movie" and "The Devil Wears Prada 2"
// open a month apart at almost the same share and their labels touch; at phone
// width most of the year's names land on top of each other.
//
// So the labels are chosen against the plot's measured size rather than a rule
// picked to look right on a desktop. Latest first, because a reader coming to
// this card is asking what is opening NOW: the newest month always keeps its
// name, and it is the earlier ones that give way when the chart is narrow.
//
// The geometry is estimated, not measured — the chart does not exist yet, and the
// axes size themselves to the data. A label is a text box centred on its mark, so
// two of them clash only when they overlap on BOTH axes, which is what lets a
// tentpole and a small opening in the same fortnight both keep their names.
const LABEL_FONT_PX = 11;
// Mean glyph width for the label font at that size, near enough. Titles are mixed
// case and this errs wide, which is the safe direction: an overestimate drops a
// borderline label, an underestimate prints two on top of each other.
const LABEL_CHAR_PX = 6;
// Clear air between two labels, and the gap that counts as vertically clear.
const LABEL_GAP_PX = 10;

function labelWhatFits(candidates, releases, container) {
  const byDate = [...candidates].sort((a, b) => b.date - a.date);
  // The axis spans every release, not just the ones up for a label. Measuring the
  // span across the candidates instead put the newest of them at the plot's right
  // edge by construction, where the overhang test below threw its label away —
  // and the newest month is the one this card most needs to name.
  const start = releases[0].date;
  const end = releases.at(-1).date;
  // What the axes will take out of the container: the y-axis labels and their
  // tick marks on the left, the x-axis labels underneath, plus chartBase's own
  // padding. Approximate on purpose — LABEL_GAP_PX covers the slack.
  const plotWidth = Math.max(container.clientWidth - 70, 1);
  const plotHeight = Math.max(container.clientHeight - 46, 1);
  const days = (end - start) / DAY_MS || 1;
  const pxPerDay = plotWidth / days;
  // The y-axis runs from zero to a round number above the biggest opening
  const top = Math.ceil(Math.max(...releases.map((r) => r.share)) / 10) * 10;
  const pxPerShare = plotHeight / top;

  const placed = [];
  for (const release of byDate) {
    const halfWidth = (release.title.length * LABEL_CHAR_PX) / 2;
    const x = ((release.date - start) / DAY_MS) * pxPerDay;
    const y = release.share * pxPerShare;
    // A label centred on a mark at the very edge of the plot hangs off it and
    // lands on the axis. That is the whole of January's problem, and the mark
    // does not move, so it would stand for the rest of the year.
    if (x < halfWidth || x > plotWidth - halfWidth) continue;
    const clashes = placed.some(
      (other) =>
        Math.abs(x - other.x) < halfWidth + other.halfWidth + LABEL_GAP_PX &&
        Math.abs(y - other.y) < LABEL_FONT_PX + LABEL_GAP_PX,
    );
    if (clashes) continue;
    placed.push({ x, y, halfWidth });
    release.label = release.title;
  }
}

const releaseDay = (release) => release.date.toISOString().slice(0, 10);

function renderReleases(byDay, movies) {
  // Transposed from the same roll-up the concentration and changeover cards use
  // rather than walking the hour buckets again — that roll-up is also where the
  // part-measured boundary day is already resolved, and a film's opening is
  // exactly the kind of thing a half-counted day would put on the wrong date.
  const byFilm = {};
  const cityDay = {};
  for (const [date, films] of Object.entries(byDay)) {
    let total = 0;
    for (const [id, n] of Object.entries(films)) {
      (byFilm[id] ||= {})[date] = n;
      total += n;
    }
    cityDay[date] = total;
  }
  const firstDay = Object.keys(byDay).sort()[0];

  const releases = [];
  for (const [id, days] of Object.entries(byFilm)) {
    // A film already screening on the first day of the data opened before the
    // window did — there is no day here for it to have opened on, and dating it
    // to 1 January would put December's releases in this year's new year.
    if (days[firstDay] !== undefined) continue;
    // openingDay walks day by day from a film's first screening, so running it on
    // all 6,189 is most of a second of work to reject titles that never played
    // enough in one day to be a release however you date them.
    if (Math.max(...Object.values(days)) < RELEASE_MIN) continue;
    // The day it OPENED, not the day it was first shown anywhere: previews and
    // sparse lead-ins would otherwise date a summer tentpole to a Tuesday evening
    // in May and size it at the twelve screenings that ran that night.
    const opening = openingDay(days);
    const screenings = days[opening] || 0;
    if (screenings < RELEASE_MIN) continue;
    const share = (100 * screenings) / cityDay[opening];
    releases.push({
      date: asDate(opening),
      share,
      screenings,
      title: movies[id]?.t ?? id,
      label: "",
    });
  }
  releases.sort((a, b) => a.date - b.date);

  // The biggest opening of each month is the candidate to be named on the chart.
  // A share threshold was the obvious rule and the wrong one: it named nine films
  // and none of them in the month the chart is most worth reading, because a month
  // whose ceiling has dropped is exactly a month with nothing left over the bar.
  const byMonth = {};
  for (const r of releases) {
    const month = r.date.toISOString().slice(0, 7);
    if (!byMonth[month] || r.share > byMonth[month].share) byMonth[month] = r;
  }
  labelWhatFits(Object.values(byMonth), releases, el("releaseChart"));

  releaseChart?.destroy();
  releaseChart = AgCharts.create({
    ...chartBase,
    container: el("releaseChart"),
    series: [
      {
        // A dot plot, drawn as a line series with no line. `scatter` is what this
        // wants to be, but scatter and bubble both come out blank against a TIME
        // axis in this version of AG Charts — no error, no warning, an empty plot
        // and a missing x-axis — while the same series against a number axis draws
        // fine. A strokeless line series with its markers on is the same picture
        // and keeps the time axis. It is why `releases` is sorted by date: a line
        // series joins its points in data order, and the join has to be invisible.
        type: "line",
        data: releases,
        xKey: "date",
        yKey: "share",
        strokeWidth: 0,
        marker: {
          enabled: true,
          size: 8,
          fill: SERIES[0],
          // The floor is a hundred-odd marks in a narrow band a few percent high,
          // so they overlap however small they are drawn. Translucent, they read
          // as the density they are — a busy week is visibly darker than a quiet
          // one — where opaque they would read as one bar with a ragged top.
          fillOpacity: 0.55,
          stroke: SURFACE,
          strokeWidth: 1,
        },
        label: {
          enabled: true,
          fontSize: 11,
          color: AXIS_INK,
          // Labels do not thin themselves out when they collide, so which releases
          // get named is decided in the data, by RELEASE_LABEL_SHARE
          formatter: ({ datum }) => datum.label,
        },
        tooltip: {
          renderer: ({ datum }) => ({
            title: datum.title,
            data: [
              { label: "Opened", value: fmtDay.format(datum.date) },
              {
                label: "Screenings that day",
                value: fmtInt.format(datum.screenings),
              },
              {
                label: "Share of the day",
                value: `${datum.share.toFixed(1)}%`,
              },
            ],
          }),
        },
      },
    ],
    axes: {
      x: {
        type: "time",
        position: "bottom",
        // Pinned for the same reason as the daily and concentration charts: left
        // to itself the axis rounds out to the next two-month tick, and the last
        // opening lands months short of it. `releases` is sorted by date, and
        // asDate puts every point at midday, so the ends recover their own day
        // the same way the month grouping above does.
        nice: false,
        min: startOfDay(releaseDay(releases[0])),
        max: axisEnd(releaseDay(releases.at(-1))),
      },
      y: {
        type: "number",
        position: "left",
        min: 0,
        title: { enabled: false },
        label: { formatter: ({ value }) => `${value}%` },
      },
    },
    legend: { enabled: false },
  });

  // The floor is a median and the ceiling is a monthly maximum, because that is
  // how the card reads: a flat band of small releases with the big ones on top.
  // Both films the sentence names are labelled on the chart at full width, and
  // neither is at phone width — a title centred on a mark in the last weeks of
  // the axis has nowhere to sit — so the prose has to carry them.
  const months = Object.keys(byMonth).sort();
  const latest = byMonth[months.at(-1)];
  const peak = months
    .map((m) => byMonth[m])
    .reduce((a, b) => (b.share > a.share ? b : a));
  const lowest = months.every((m) => byMonth[m].share >= latest.share);
  el("releaseNote").textContent =
    `${fmtInt.format(releases.length)} films opened in London this year, a ` +
    `median of ${median(releases.map((r) => r.share)).toFixed(1)}% of their ` +
    `opening day's screenings. That floor barely moves; the ceiling is ` +
    `seasonal.` +
    // With one month of data the ceiling has not gone anywhere yet
    (months.length > 1
      ? ` It reached ${peak.share.toFixed(0)}% for ${peak.title} in ` +
        `${fmtMonth.format(peak.date)}, against ` +
        `${latest.share.toFixed(0)}% for ${latest.title} in ` +
        `${fmtMonth.format(latest.date)}` +
        (lowest ? `, the smallest month of the year so far.` : `.`)
      : ``);
}

// ---------------------------------------------------------------------------
// The changeover
// ---------------------------------------------------------------------------
//
// London's schedule holds a near-constant number of screenings a day — the daily
// chart's whole point — so a film that picks up screens is very largely being
// handed them by films that lost them. This card shows that handover on the day
// it happens.
//
// It is accounting, not a model. For any two consecutive days, the screenings
// gained by rising films minus those given up by falling ones IS the change in
// the day's total, exactly, on every day pair in this data. So "gains minus
// growth came off the existing slate" is arithmetic, and needs no assumption
// about why anybody was dropped. It is also how the card generalises: across
// every wide opening the page detects, that share sits in a narrow band, which
// says more plainly than any correlation would that this is what an opening
// does rather than what one opening did.
//
// Two things it deliberately does not do. It does not say which film took which
// screen — two films opening the same Friday are indistinguishable claimants on
// the same freed slots — so it names both sides and their sizes and stops there
// rather than drawing arrows it cannot support. And it does not assert that the
// opening caused the drop; the run chart puts the fortnight either side of the
// day on screen and lets the reader see whether the fall breaks the trend or
// continues it. On most openings it breaks it. On a few it does not, and the
// chart shows that too.

// Gain and loss are a polarity, so they take the documented diverging pair
// (blue <-> red) rather than two categorical slots. The sign of the bar and its
// label carry the distinction too — the colour is never doing it alone.
const GAIN_INK = SERIES[0];
const LOSS_INK = SERIES[7];
// Films shown each way. Enough to see that a big opening is funded by the whole
// slate rather than one victim, few enough that every title still gets a
// readable row.
const FLOW_ROWS = 8;
// What puts a film in this card's picker: picking up more than this share of a
// day's screenings in a single night.
//
// It is deliberately NOT the concentration chart's OPENING_SHARE, and an earlier
// version of this card reusing that was a bug. That threshold asks whether a film
// is now DOMINANT — the right question for marking the share chart, where the
// series is a level. This card is about the overnight CHANGE, and a film can
// cross a level threshold on a night it barely moved. Supergirl opened on
// Thursday 25 June with 547 screenings, 19.8% of the day, and drifted to 20.2%
// the following afternoon: on the share test it "opened" on the Friday, a day it
// gained 61 screenings, and the changeover that actually cost the slate 547 was
// on a day the card never offered. Asking the question the card is about gets
// the right night by construction, and names the right film with it.
const MOVE_SHARE = 10;
// The run chart traces the film that moved against the films that gave
// up the most that day, for this many days either side. Two weeks is enough to
// establish what the incumbents were doing before — the whole point of showing
// time at all — without running so far past the opening that the lines have all
// converged on the axis.
const RUN_WINDOW = 14;
const RUN_CAST = 4;

// One day against the day before it, film by film. Sorted so the biggest gain is
// first and the biggest loss last, which is also the order the chart draws.
function flowOn(byDay, previous, date) {
  const before = byDay[previous] ?? {};
  const after = byDay[date] ?? {};
  const rows = [];
  let gains = 0;
  let losses = 0;
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = before[id] || 0;
    const now = after[id] || 0;
    if (was === now) continue;
    if (now > was) gains += now - was;
    else losses += was - now;
    rows.push({ id, was, now, delta: now - was });
  }
  return { rows: rows.sort((a, b) => b.delta - a.delta), gains, losses };
}

// Every film's single biggest overnight gain, where that gain clears MOVE_SHARE
// of the day it landed on. One entry per film — a film that opens and then
// expands again is offered on whichever night it moved hardest, so the picker
// reads as a list of films rather than a list of a few films several times. Two
// films CAN share a night (Wuthering Heights and GOAT both moved on 13 February)
// and each keeps its own entry, which is the whole reason the panels below take
// a film and not just a date: on a shared night, "the day's biggest riser" is the
// other one.
function bigMoves(byDay) {
  const dates = Object.keys(byDay).sort();
  const best = new Map();
  for (let i = 1; i < dates.length; i++) {
    const previous = dates[i - 1];
    const date = dates[i];
    if (dayGap(previous, date) !== 1) continue;
    const before = byDay[previous];
    const after = byDay[date];
    const total = Object.values(after).reduce((a, b) => a + b, 0);
    if (!total) continue;
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const was = before[id] || 0;
      const now = after[id] || 0;
      const delta = now - was;
      if (delta <= 0 || (100 * delta) / total < MOVE_SHARE) continue;
      const held = best.get(id);
      if (!held || delta > held.delta)
        best.set(id, { id, date, previous, was, now, delta });
    }
  }
  return [...best.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// The share of a day's gains that came off films already playing. Losses is
// what the falling films actually gave up, and gains is what the rising ones
// took, so the smaller of the two is how much of the handover was funded by the
// existing slate rather than by the schedule growing — which is the whole claim,
// in one number, per opening.
const fundedBySlate = ({ gains, losses }) =>
  gains ? (100 * Math.min(gains, losses)) / gains : 0;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

let flowChart = null;
let runOpeningChart = null;

// The fortnight either side of an opening: the day's biggest riser against the
// films that gave up the most to it. This is the panel that earns the card's
// claim — the flow bars can only ever show two days, so on their own they cannot
// tell a film being evicted from a film that was already sliding. Here the run
// before the vertical rule is on screen, and the reader decides.
function renderOpeningRun(byDay, movies, { id, previous, date }) {
  const { rows } = flowOn(byDay, previous, date);
  const name = (movieId) => movies[movieId]?.t ?? movieId;
  const dates = Object.keys(byDay).sort();
  // The film the picker names leads, NOT whoever rose most that night. On a
  // night two films move, those are different films, and tracing the other one
  // would answer a question nobody asked.
  const mover = rows.find((r) => r.id === id);
  const cast = [
    mover,
    ...rows
      .filter((r) => r.delta < 0)
      .slice(-RUN_CAST)
      .reverse(),
  ].filter(Boolean);

  const window = dates.filter(
    (d) => dayGap(d, date) <= RUN_WINDOW && dayGap(date, d) <= RUN_WINDOW,
  );
  // One shared dataset rather than one per series: every film has a value on
  // every day in the window — zero where it was not playing, which is a fact
  // about the film and not a gap — so the shared tooltip can report the whole
  // cast on the hovered day without any series contributing an empty key.
  const data = window.map((d) => {
    const point = { date: asDate(d) };
    for (const r of cast) point[r.id] = byDay[d]?.[r.id] ?? 0;
    return point;
  });

  runOpeningChart?.destroy();
  runOpeningChart = AgCharts.create({
    ...chartBase,
    container: el("openingRunChart"),
    data,
    // Colour here is IDENTITY — which film is this line — where the bars beside
    // it colour by polarity, gained against gave up. Different questions, so
    // different jobs for colour, and each panel carries its own legend rather
    // than implying one shared key.
    series: cast.map((r, i) => ({
      type: "line",
      xKey: "date",
      yKey: r.id,
      yName: name(r.id),
      stroke: SERIES[i],
      strokeWidth: i === 0 ? 2.5 : 2,
      marker: { enabled: false, size: 8 },
      tooltip: {
        renderer: ({ datum, yKey }) => ({
          title: name(yKey),
          data: [
            {
              label: fmtDay.format(datum.date),
              value: fmtInt.format(datum[yKey]),
            },
          ],
        }),
      },
    })),
    axes: {
      x: {
        type: "time",
        position: "bottom",
        // The rule the whole panel is about. Declared through the object axes
        // form, as the concentration chart's opening markers are: the array form
        // drops crossLines here without saying so.
        crossLines: [
          {
            type: "line",
            value: asDate(date),
            stroke: AXIS_INK,
            strokeWidth: 1,
            lineDash: [4, 4],
            label: {
              // a film already playing did not "open" — Toy Story 5's biggest
              // night was its expansion, from 394 screenings to 1,102
              text: mover?.was ? "expands" : "opens",
              position: "top",
              color: AXIS_INK,
              fontSize: 11,
            },
          },
        ],
      },
      y: {
        type: "number",
        position: "left",
        min: 0,
        title: { enabled: false },
        label: {
          color: AXIS_INK,
          formatter: ({ value }) => fmtInt.format(value),
        },
      },
    },
    legend: { ...legendBase },
  });

  // Descriptive, deliberately. An earlier version scored the night against the
  // cast's own prior week and pronounced "a break in the trend" or not, which was
  // unsound twice over. It compared magnitudes without signs, so a cast that rose
  // 31% over the week and then fell 15% was reported as continuing a slide it was
  // never in. And more fundamentally the cast is SELECTED for having fallen
  // hardest that night, so a large drop on the night is true by construction:
  // control for it by asking what these same films did on their worst other night
  // in the fortnight and the opening night stops being remarkable — on 19 June
  // they lost 36% to Toy Story 5 and 42% a week later to something else. A test
  // that cannot fail is not a test, so the card states what happened and leaves
  // the reading to the chart, which is what the fortnight is on screen for.
  const eve = cast.slice(1).reduce((total, r) => total + r.was, 0);
  const after = cast.slice(1).reduce((total, r) => total + r.now, 0);
  el("openingRunNote").textContent = mover
    ? `${name(mover.id)} against the ${cast.length - 1} films that gave up the ` +
      `most that night: between them ${fmtInt.format(eve)} screenings on ` +
      `${fmtDate.format(asDate(previous))}, ${fmtInt.format(after)} on ` +
      `${fmtDate.format(asDate(date))}. They are picked for falling hardest, so ` +
      `the drop itself is not the evidence — the fortnight either side is, and ` +
      `what it shows differs from one night to the next.`
    : "";
}

function renderFlow(byDay, movies, { id, previous, date }) {
  const { rows, gains, losses } = flowOn(byDay, previous, date);
  const name = (id) => movies[id]?.t ?? id;
  const up = rows.filter((r) => r.delta > 0).slice(0, FLOW_ROWS);
  const down = rows.filter((r) => r.delta < 0).slice(-FLOW_ROWS);
  // Truncated here rather than in the axis label formatter: the category axis
  // clips to the room it has and does it from the LEFT, which loses exactly the
  // start of the title you need to recognise the film.
  const data = [...up, ...down].map((r) => ({
    ...r,
    title: name(r.id),
    label: name(r.id).length > 24 ? `${name(r.id).slice(0, 23)}…` : name(r.id),
  }));
  const grew = gains - losses;

  el("changeStats").innerHTML = [
    [
      "Screenings picked up",
      fmtInt.format(gains),
      `by ${fmtInt.format(rows.filter((r) => r.delta > 0).length)} films`,
    ],
    [
      "The schedule grew by",
      grew >= 0 ? `+${fmtInt.format(grew)}` : fmtInt.format(grew),
    ],
    [
      "Came off films already playing",
      fmtInt.format(Math.min(gains, losses)),
      `${((100 * Math.min(gains, losses)) / (gains || 1)).toFixed(0)}% of the gains`,
    ],
  ]
    .map(
      ([k, v, sub]) =>
        `<div class="stat"><span class="v">${v}</span><span class="k">${k}${
          sub ? ` · ${sub}` : ""
        }</span></div>`,
    )
    .join("");

  flowChart?.destroy();
  flowChart = AgCharts.create({
    ...chartBase,
    container: el("flowChart"),
    data,
    series: [
      {
        type: "bar",
        direction: "horizontal",
        xKey: "label",
        yKey: "delta",
        yName: "Change",
        cornerRadius: 3,
        itemStyler: ({ datum }) => ({
          fill: datum.delta > 0 ? GAIN_INK : LOSS_INK,
        }),
        tooltip: {
          renderer: ({ datum }) => ({
            title: datum.title,
            data: [
              {
                label: fmtDate.format(asDate(previous)),
                value: fmtInt.format(datum.was),
              },
              {
                label: fmtDate.format(asDate(date)),
                value: fmtInt.format(datum.now),
              },
              {
                label: datum.delta > 0 ? "Picked up" : "Gave up",
                value: fmtInt.format(Math.abs(datum.delta)),
              },
            ],
          }),
        },
      },
    ],
    // Object form, keyed by the series' own x and y — the bars are horizontal, so
    // the category axis (xKey) is the one on the LEFT. The array form is not
    // accepted here: AG Charts rejects the whole block and falls back to default
    // axes, which is where the run chart's note about dropped crossLines comes
    // from. Same trap, louder: everything below was being ignored.
    axes: {
      x: {
        type: "category",
        position: "left",
        label: { color: AXIS_INK, fontSize: 11 },
        line: { stroke: GRID_INK },
        gridLine: { enabled: false },
      },
      y: {
        type: "number",
        position: "bottom",
        title: { enabled: false },
        label: {
          color: AXIS_INK,
          formatter: ({ value }) => fmtInt.format(value),
        },
        gridLine: { style: [{ stroke: GRID_INK }] },
      },
    },
    legend: { enabled: false },
  });

  // The bars are the day's whole ledger and stay in size order, but the sentence
  // under them is about the film the picker names — which is not always the one
  // that rose most.
  const biggest = rows.find((r) => r.id === id) ?? up[0];
  const hit = down.at(-1); // rows run high to low, so the biggest loss is last
  // Two scales in one sentence, kept apart: what this film did, then what the
  // whole night did. Running them together with a "so" made one film's gain look
  // like the cause of the night's entire reallocation — plainly wrong on a night
  // two films moved.
  el("flowNote").textContent = biggest
    ? `${name(biggest.id)} picked up ${fmtInt.format(biggest.delta)} screenings ` +
      `overnight${biggest.was ? ` (${fmtInt.format(biggest.was)} to ${fmtInt.format(biggest.now)})` : ""}. ` +
      `Across the whole night rising films took ${fmtInt.format(gains)} while the ` +
      `schedule ${grew >= 0 ? `grew by ${fmtInt.format(grew)}` : `shrank by ${fmtInt.format(-grew)}`}, ` +
      `so ${fmtInt.format(Math.min(gains, losses))} came off films that were already playing` +
      (hit
        ? ` — ${name(hit.id)} hardest, down ${fmtInt.format(-hit.delta)} from ${fmtInt.format(hit.was)}.`
        : ".")
    : "Nothing gained screenings on this night.";
}

function renderChangeover(byDay, movies) {
  const name = (id) => movies[id]?.t ?? id;
  const events = bigMoves(byDay).map((move) => {
    const flow = flowOn(byDay, move.previous, move.date);
    return { ...move, flow, funded: fundedBySlate(flow) };
  });

  const picker = el("changeDay");
  picker.innerHTML = events
    .map(
      (event, i) =>
        `<option value="${i}">${fmtDate.format(asDate(event.date))} · ${name(event.id)}</option>`,
    )
    .join("");

  const draw = () => {
    const event = events[Number(picker.value)];
    if (!event) return;
    renderOpeningRun(byDay, movies, event);
    renderFlow(byDay, movies, event);
  };
  picker.addEventListener("change", draw);
  // Land on the changeover that cost the existing slate the most, which is this
  // card's own subject — rather than the biggest opening, which is the
  // concentration chart's. They are usually but not always the same night.
  const costliest = events.reduce(
    (worst, event, i) =>
      Math.min(event.flow.gains, event.flow.losses) > worst.cost
        ? { i, cost: Math.min(event.flow.gains, event.flow.losses) }
        : worst,
    { i: 0, cost: -1 },
  );
  picker.value = String(costliest.i);
  draw();

  // The generalisation, and the reason there is no scatter here. Correlating
  // every day pair in the year sounds stronger and is much weaker: the drop for
  // films already playing carries a large day-of-week term — a Friday sheds
  // about 16% whatever opens, a Saturday gains — so a pooled correlation is
  // mostly measuring the calendar, and splitting it out asks a reader of a
  // cinema listings site to follow a fixed-effects argument. This says the same
  // thing with the arithmetic the rest of the card already runs on.
  //
  // Deduplicated by night before the median: two films moving on one Friday is
  // one changeover, and counting it twice would weight that night double for no
  // reason other than how many films happened to be in it.
  const nights = new Map(events.map((e) => [e.date, e.funded]));
  const shares = [...nights.values()];
  const absorbed = shares.filter((share) => share < 50).length;
  el("changeSummary").textContent = shares.length
    ? `Across the ${shares.length} nights a film picked up more than ` +
      `${MOVE_SHARE}% of London's screenings this year, a median ` +
      `${median(shares).toFixed(0)}% of that night's gains came off films that ` +
      `were already playing, and the lowest was ` +
      `${Math.min(...shares).toFixed(0)}%. The schedule absorbs the rest — on ` +
      `${absorbed === 0 ? "no night did it absorb the larger half" : `${absorbed} of them it absorbed the larger half`}.`
    : "";
}

// ---------------------------------------------------------------------------
// Per-film runs
// ---------------------------------------------------------------------------

function dailyForFilm(hours) {
  const days = {};
  for (const [bucket, n] of Object.entries(hours)) {
    const date = bucket.slice(0, 10);
    days[date] = (days[date] || 0) + n;
  }
  return days;
}

let runChart = null;
let runAligned = null;
let runProjected = null;
// Last day the history covers, so a week cut short by the boundary can be told
// apart from a week a film genuinely gave up on. Set once the films are built.
let dataEnd = null;
let dailyChart = null;
// The daily chart's own options and the range they were built for, kept so the
// band toggles can swap the cross lines without re-deriving the series.
let dailyOptions = null;
let dailySpan = null;
let shareChart = null;

// Show the panel instead of the plot. The chart is destroyed rather than hidden:
// a hidden container measures zero, and a chart built or updated against it comes
// back sized wrong.
function showRunPanel(title, body) {
  el("runChart").hidden = true;
  el("runEmpty").hidden = false;
  el("runEmptyTitle").textContent = title;
  el("runEmptyBody").textContent = body;
  el("runSub").innerHTML = "&nbsp;";
  el("runNote").textContent = "";
  runChart?.destroy();
  runChart = null;
}

// ---------------------------------------------------------------------------
// Decline projection
// ---------------------------------------------------------------------------
//
// Films leave cinemas by exponential decay. Across the completed wide releases
// in this data the median week-on-week retention is 0.55 — a film roughly halves
// every week — so fitting log(weekly screenings) against week number from the
// peak, then reading off where that line crosses a "run over" threshold, dates
// the end of a run.
//
// Backtested by refitting each finished film on only its first four, five and
// six weeks and comparing against where its run actually ended: median error
// 1.1, 0.9 and 0.7 weeks respectively; within one week for 46%, 58% and 64% of
// films, and within two for 67%, 74% and 78%.
//
// The fit is per-film and deliberately unshrunk toward that population median.
// Films do not only fade, they get evicted: on Friday 13 February 2026 Wuthering
// Heights opened into Valentine's weekend alongside two expansions, some 9,200
// screenings of new demand into a market that grew by 2,600, and every incumbent
// lost screens at once — Hamnet down 921 in a week, Send Help 841, Marty Supreme
// 720. Nothing in a film's own curve anticipates that. Pulling each slope toward
// the median would hide the honest reading — that this projects a decline and
// nothing else — behind a number biased to be right on average. The band, taken
// from the film's own residuals, is where that uncertainty belongs — and where
// it shows up: the band is a 95% interval on the fitted slope, but on the same
// backtest it contains the real end date only about three times in four. That
// shortfall is not sampling noise the interval got wrong, it is films losing
// screens rather than fading, and no interval drawn from a film's own curve can
// account for it. Said plainly on the chart rather than papered over.

const PROJECTION_END_SHARE = 0.05; // "run over" = a week below 5% of the peak week
const PROJECTION_MIN_PEAK = 50; // below this a weekly total is noise, not a curve
const PROJECTION_MIN_WEEKS = 3; // fewer points than this fits nothing worth drawing
const PROJECTION_MAX_WEEKS = 26; // draw at most six months on; slow fades run away
// Past this much spread between the early and late end of the fit, a single
// projected date is not worth stating — leading with a midpoint would claim a
// precision the range beside it takes straight back. With the retention ceiling
// below holding the late edge in, spread runs from about 4 to 15 weeks, and
// everything above 13 is a fit on the bare minimum three weeks. So this is the
// line between "we have a date" and "we have a quarter".
const PROJECTION_VAGUE_WEEKS = 13;
// The shallowest weekly decline a theatrical run actually shows. Two jobs, both
// resting on the same fact — that no real release in this data holds more than
// about 85% of its screenings week to week.
//
// It excludes what is not a declining run at all. Zog and the Flying Doctors
// goes 145, 129, 88, 83, 97, 83, 85, 79: a kids title on a standing weekend
// matinee, flat rather than falling, and a line through it fits 93% retention
// and projects into 2028. That is not a slow decline, it is a different thing
// being measured, and the honest answer is to say nothing about it.
//
// And it bounds the slow end of the interval. The crossing point goes to
// infinity as the slope goes to zero, so a fit on four weeks puts a late edge
// months out on the strength of a slope that is merely uncertain — The Odyssey
// reached June 2027. Only the slow side is clamped: the fast side is where
// eviction risk lives, and that tail is real. Backtested, the clamp cuts the
// median interval from 11.0 to 7.6 weeks at four weeks of data while coverage
// goes UP, 72% to 74% — the width it removes is width that was never right.
const PROJECTION_MAX_RETENTION = 0.85;
// ...but only as grounds for exclusion once the fit has this many weeks behind
// it. The ceiling was calibrated on completed runs, and a film part-way through
// one has not shown its hand yet: The Housemaid looked like a 95% holder at
// three weeks and finished at 73%, and 28 of 57 confirmed runs decline faster
// than their first four weeks suggested. Applied ungated it rejects a real
// release about one time in fifteen at three weeks — including Spider-Man:
// Brand New Day, holding 88% in week three of a perfectly ordinary blockbuster
// run. Flatness only tells you anything once there has been time for a decline
// to show up, and by six weeks that misfire is down to 1 in 57.
//
// Size is not a substitute here: excluding these titles by peak week instead
// would need a floor of 200, which drops 105 of 243 films, among them plainly
// real declines like Five Nights at Freddy's 2. What sets Zog apart is that it
// is flat, not that it is small.
const PROJECTION_FLAT_WEEKS = 6;
// A film's first recorded screening is very often a preview: Wuthering Heights
// has one show on 13 June and then nothing for the eight weeks to the end of the
// data. Anchoring week 0 there would slide every weekly bucket off the Friday
// the film actually opened on, mixing an opening Friday into the tail of a dying
// week. Anchor on the first day that reaches a fifth of the film's best day
// instead, which is the opening in every ordinary case — and in the two cases
// where it is not, on the previews the two constants below pick out.
const PROJECTION_OPENING_SHARE = 0.2;
// A part-day preview clears a fifth of the peak on its own. Toy Story 5 ran 394
// screenings on 18 June — evening previews only — then 1,102, 1,290 and 1,238
// once it opened on the 19th. Anchored on the 18th, the run opens on a day that
// reads as a collapse the film immediately recovered from, and the trim the
// anchor exists to drive leaves the previews on the chart. What separates a
// preview from an opening is not its size against the peak but its size against
// the days either side of it: a preview evening is a fraction of the level the
// release settles at within a day, where an opening day is already at that
// level — even an opening Friday is rarely half again smaller than its own
// Saturday. Across films with more than 500 screenings, day-on-day growth
// inside an established run passes 1.57x once in a hundred days.
const PREVIEW_DAY_SHARE = 0.6;
// ...measured against the busiest of the next few days rather than tomorrow
// alone, so one quiet day cannot end the walk early.
const PREVIEW_LOOKAHEAD = 3;
// The other shape is a preview weekend, and nothing about its level gives it
// away: Hoppers ran 455 and 425 on 28 February and 1 March, went dark for four
// days, and opened on the 6th at 416 before peaking at 610 the next day. The
// previews are the same size as the run. The dark days are the tell — cinemas
// do not drop a film for half a week in the middle of a release — so a gap this
// long before the peak marks previews off from the run that follows.
const PREVIEW_GAP_DAYS = 3;
// The gap is counted in quiet days rather than empty ones, because a single
// booking is enough to bridge it otherwise: Project Hail Mary previewed on 14
// and 15 March, was dark on the 16th, ran ONE screening on the 17th, was dark
// again on the 18th and opened on the 19th at 466 on its way to 675. Three days
// of nothing, with one show in the middle of them, and that one show is enough
// to leave the previews looking continuous with the release. A day at a
// twentieth of the film's best is a one-off booking, not a film in release —
// the same yardstick closingDay and projectRun use at the other end of a run.
const PREVIEW_QUIET_SHARE = 0.05;
// Two-sided 95% t quantiles by degrees of freedom, for the slope interval. A fit
// on four weekly points has 2 degrees of freedom, where t is 4.30 against the
// normal's 1.96 — using the normal here would draw a band less than half the
// width it should be, on exactly the films with the least data behind them.
const T95 = [
  12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.2, 2.18, 2.16,
  2.14, 2.13,
];
const t95 = (df) => (df < 1 ? T95[0] : (T95[df - 1] ?? 1.96));

// Second week against the first, which is the shape of a release in one number.
// The projection below leans on the same quantity: across the completed wide
// releases here the median is 0.55, a film roughly halves every week. What the
// column adds is the spread around it — under a quarter is a title being pulled
// rather than fading, and over 100% is a platform release still widening, which
// is a different animal from a hit.
//
// A share of the WHOLE run would be the more natural way to say "front-loaded",
// and is the wrong measure here: two thirds of the films in this list are still
// playing, so their run is not over to take a share of, and every one of them
// would read as more front-loaded than it turns out to be. Week two against week
// one is settled the moment both weeks are in.
//
// Below this many screenings in the opening week the ratio is arithmetic on
// noise — a title with two bookings then one reads as a perfectly ordinary 50%
// decline — so it is left blank rather than sorted in among the releases it
// means something for.
const RETENTION_MIN_WEEK = 25;

// Weekly totals from the film's opening. A trailing week the data boundary cuts
// short is dropped rather than plotted: a four-day week reads as a collapse, and
// for a film still showing that is always the most recent week — exactly the one
// the fit would lean on hardest.
function weeklyTotals(days, opening, dataEnd) {
  const weeks = [];
  for (let w = 0; addDays(opening, w * 7 + 6) <= dataEnd; w++) {
    let total = 0;
    for (let d = 0; d < 7; d++) total += days[addDays(opening, w * 7 + d)] || 0;
    weeks.push(total);
  }
  while (weeks.length && weeks.at(-1) === 0) weeks.pop(); // after the run, not in it
  return weeks;
}

// The level a film is playing at once a given day is behind it: the busiest of
// the few days that follow. Both preview tests below are really the same
// question asked twice — is this day part of the run, or in front of it — and
// the run is what comes next, not what this one day happens to hold.
function levelAfter(days, date) {
  let level = 0;
  for (let d = 1; d <= PREVIEW_LOOKAHEAD; d++)
    level = Math.max(level, days[addDays(date, d)] || 0);
  return level;
}

// The day the film opened, as against the day it was first shown anywhere.
function openingDay(days) {
  const dates = Object.keys(days).sort();
  const best = Math.max(...Object.values(days));
  const peak = dates.find((date) => days[date] === best);
  let opening = dates.find(
    (date) => days[date] >= best * PROJECTION_OPENING_SHARE,
  );

  // A preview weekend cut off from the run by quiet days. The peak day is in
  // scope: for a film that platforms, the opening IS the peak — The Stranger
  // trickled 1 to 11 screenings a day from 16 March, then went quiet for a week
  // and opened on 10 April at 45, holding 45, 45, 43, 42 from there. What keeps
  // that from dragging every sparse title forward to its busiest afternoon is
  // the second half of the test: a gap only marks an opening when a run
  // follows it, not a single booking. Eternity's busiest day is an isolated
  // spike in April with nothing either side, so its opening stays in January.
  let quiet = 0;
  for (let date = dates[0]; date <= peak; date = addDays(date, 1)) {
    const screenings = days[date] || 0;
    if (screenings < best * PREVIEW_QUIET_SHARE) {
      quiet++;
      continue;
    }
    if (
      quiet >= PREVIEW_GAP_DAYS &&
      screenings >= best * PROJECTION_OPENING_SHARE &&
      levelAfter(days, date) >= best * PROJECTION_OPENING_SHARE &&
      date > opening
    )
      opening = date;
    quiet = 0;
  }

  // Then walk off part-day previews a day at a time, bounded by the peak day,
  // which is by definition not one.
  // `|| 0` is load-bearing: the walk steps over dark days, and `undefined < x`
  // is false, which would stop it on one and open the run on a day the film
  // did not screen.
  while (
    opening < peak &&
    (days[opening] || 0) < levelAfter(days, opening) * PREVIEW_DAY_SHARE
  )
    opening = addDays(opening, 1);
  return opening;
}

// The day the film's wide release effectively ended, as against the day it was
// last shown anywhere — long-tail one-off and repertory bookings can trail a
// film for years after it has otherwise left cinemas. Unlike openingDay, a
// single day's count is the wrong yardstick here: a hit's peak day can run to
// several hundred screenings, and 20% of that is still deep in the decline,
// not the flatline the trim is meant to remove — chomping the chart off while
// it is still clearly headed down. Mirrors the "run over" point projectRun
// uses instead: the last week that still reaches a twentieth of the film's
// peak WEEK, past which it is one-off bookings, not the run.
function closingDay(days) {
  const dates = Object.keys(days).sort();
  const first = dates[0];
  const last = dates.at(-1);
  const weeks = weeklyTotals(days, first, last);
  if (!weeks.length) return last;
  const peak = Math.max(...weeks);
  const threshold = peak * PROJECTION_END_SHARE;
  let endWeek = weeks.indexOf(peak);
  for (let w = endWeek; w < weeks.length && weeks[w] >= threshold; w++)
    endWeek = w;
  const weekEnd = addDays(first, endWeek * 7 + 6);
  return weekEnd < last ? weekEnd : last;
}

// Fit a film's decline and say where it runs out. Returns null when the film has
// not given the fit enough to work with, which is a normal answer, not a failure.
function projectRun(days, dataEnd) {
  const first = openingDay(days); // the opening, not the first preview
  const weeks = weeklyTotals(days, first, dataEnd);
  if (!weeks.length) return null;

  const peak = Math.max(...weeks);
  if (peak < PROJECTION_MIN_PEAK) return null;
  const peakWeek = weeks.indexOf(peak);
  const threshold = peak * PROJECTION_END_SHARE;

  // Fit from the peak to the first week already under the threshold. Past that
  // point a film is on one-off and repertory bookings — Super Mario Galaxy fell
  // to 8 screenings a week and then came back to 183 — and that is a different
  // process from the theatrical decline being modelled here.
  const xs = [];
  const ys = [];
  for (let w = peakWeek; w < weeks.length && weeks[w] >= threshold; w++) {
    xs.push(w);
    ys.push(Math.log(weeks[w]));
  }
  if (xs.length < PROJECTION_MIN_WEEKS) return null;

  // Least squares anchored at the centroid, so slope and intercept are
  // uncorrelated and the band below can be drawn by varying the slope alone.
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - meanX) * (ys[i] - meanY);
    sxx += (xs[i] - meanX) ** 2;
  }
  const slope = sxy / sxx;
  if (!(slope < 0)) return null; // still climbing, or flat — nothing to project
  // not a run in decline — but only once there is enough of it to tell
  if (n >= PROJECTION_FLAT_WEEKS && Math.exp(slope) > PROJECTION_MAX_RETENTION)
    return null;

  // Residual spread gives the standard error of the slope, and with it a band
  // that is narrow for a film declining smoothly and wide for one that is not.
  let ss = 0;
  for (let i = 0; i < n; i++)
    ss += (ys[i] - (meanY + slope * (xs[i] - meanX))) ** 2;
  // n is at least PROJECTION_MIN_WEEKS, so there is always at least 1 degree of
  // freedom here and no need to guard the division.
  const slopeErr = t95(n - 2) * Math.sqrt(ss / (n - 2) / sxx);

  // Week, possibly fractional, where a line of the given slope hits the threshold
  const crossing = (s) => meanX + (Math.log(threshold) - meanY) / s;
  const endWeek = crossing(slope);
  // The last week the fit is built on, NOT the last week the film screened at
  // all. Those diverge by months for a film that finished its run and then came
  // back for repertory dates, and using the latter would stretch the drawn line
  // flat along the axis for half a year after the run it describes had ended.
  const lastWeek = xs.at(-1);
  // A pure safety rail. Every route to drawTo is bounded already — a fit under
  // the ceiling reaches the threshold within log(0.05)/log(0.85) = 18.4 weeks,
  // and one above it draws only to the ceiling's own crossing — so this should
  // never bind. It stays because if that ever stopped holding, the cost is the
  // chart building a row per day for years and locking the page up drawing them.
  const cap = lastWeek + PROJECTION_MAX_WEEKS;
  const onWeek = (w) => addDays(first, Math.round(w * 7));

  // A steeper slope ends the run sooner. The shallow end is held to the slowest
  // decline the data has ever shown, which is what stops a merely uncertain
  // slope putting the late edge a year and a half out.
  //
  // A fit shorter than PROJECTION_FLAT_WEEKS is allowed to sit above that
  // ceiling, and then the clamp has nothing to say: it would hand the late end a
  // slope STEEPER than the fit itself, and the only way to keep the two ends in
  // order would be to pin the late end onto the point estimate — an interval
  // that looks two-sided and is not. Spider-Man: Brand New Day fits 87.6% on
  // three weeks and did exactly that, reporting "between 4 Sept and 5 Jan" where
  // 5 Jan was just the estimate wearing an upper bound's label. A film declining
  // more slowly than anything that has finished is a film whose far end this
  // cannot bound, and saying so is the only honest answer.
  const ceilingSlope = Math.log(PROJECTION_MAX_RETENTION);
  const unbounded = slope > ceilingSlope;
  const earliestWeek = crossing(slope - slopeErr);
  const latestWeek = unbounded
    ? null
    : crossing(Math.min(slope + slopeErr, ceilingSlope));

  return {
    first,
    peakWeek,
    fitWeeks: n,
    // the readable form of the slope: the share of a week's screenings that the
    // next week keeps
    retention: Math.exp(slope),
    observedTo: addDays(first, lastWeek * 7 + 6),
    endDate: onWeek(endWeek),
    // declining more slowly than any finished run here: no end date to give
    unbounded,
    earliest: onWeek(earliestWeek),
    latest: unbounded ? null : onWeek(latestWeek),
    // how many weeks wide the interval is, so a fit too vague to name a date can
    // say so instead of naming one anyway
    spread: unbounded ? Infinity : latestWeek - earliestWeek,
    // The fit loop above stops at the first week under the threshold, so if it
    // stopped before running out of weeks then the run has already got there and
    // the date is known rather than projected. Reported as the week it began:
    // the threshold is a weekly total, so no single day inside it is the crossing.
    crossedOn: lastWeek + 1 < weeks.length ? onWeek(lastWeek + 1) : null,
    drawFrom: addDays(first, peakWeek * 7),
    drawTo: onWeek(
      Math.min(
        Math.max(unbounded ? crossing(ceilingSlope) : endWeek, lastWeek + 1),
        cap,
      ),
    ),
    // what the fit puts on a day, as a daily rate so it can be drawn against the
    // daily series the chart already plots
    rateOn: (date) =>
      Math.exp(meanY + slope * (dayGap(first, date) / 7 - meanX)) / 7,
  };
}

// The note carries the method; per-film numbers live in the dashed line's own
// tooltip, which has room for them however many films are selected.
function projectionNote(selected, projections) {
  const found = projections.filter(Boolean);
  if (!found.length)
    return (
      `No trend to project here. A film needs a peak week of at least ` +
      `${PROJECTION_MIN_PEAK} screenings and ${PROJECTION_MIN_WEEKS} complete ` +
      `weeks after it — and once ${PROJECTION_FLAT_WEEKS} weeks are in, it has ` +
      `to still be losing more than ` +
      `${(100 - PROJECTION_MAX_RETENTION * 100).toFixed(0)}% a week: a title on ` +
      `a standing weekend matinee is holding steady, not winding down.`
    );

  const only = found.length === 1 && selected.length === 1 ? found[0] : null;
  if (!only)
    return (
      `Dashed lines fit each film's own weekly decline and continue it to 5% of ` +
      `its peak week. Hover one for its projected end date.`
    );

  const on = (date) => fmtDay.format(asDate(date));
  const holding = `Holding ${(only.retention * 100).toFixed(0)}% of its screenings week to week`;

  // Already there. The date is measured, not projected, so it leads — and the
  // estimate stays alongside it as a read on how well the fit did.
  if (only.crossedOn)
    return (
      `${holding}, estimated to reach 5% of its peak around ${on(only.endDate)} ` +
      `(actually the week of ${on(only.crossedOn)}).`
    );

  // Holding on better than anything that has finished. There is a floor but no
  // ceiling on when this ends, so give the floor and say the rest is open.
  if (only.unbounded)
    return (
      `${holding} — slower than any run in this data that has finished. On ` +
      `${only.fitWeeks} weeks that is not enough to call an end: no earlier ` +
      `than ${on(only.earliest)}, with no far end the fit can put a date on.`
    );

  // Too vague to name a date. Saying "23 October" and then "between September
  // and next June" in the same breath just makes the first half noise.
  if (only.spread > PROJECTION_VAGUE_WEEKS)
    return (
      `${holding}, but the fit is still too loose to call: it puts the end of ` +
      `the run anywhere between ${on(only.earliest)} and ${on(only.latest)}.`
    );

  return (
    `${holding}, the run reaches 5% of its peak around ${on(only.endDate)} — ` +
    `between ${on(only.earliest)} and ${on(only.latest)} on the spread of the fit.`
  );
}

function renderRun(selected) {
  const sub = el("runSub");
  if (!selected.length) {
    showRunPanel(
      "No films selected",
      "Select a film in the list to chart its run.",
    );
    return;
  }
  // The header checkbox can select every filtered row in one click. There is no
  // useful reading of hundreds of overlapping lines, and building them would lock
  // the page up for seconds, so say so rather than trying.
  if (selected.length > MAX_SERIES) {
    showRunPanel(
      `${fmtInt.format(selected.length)} films selected`,
      `Too many to chart legibly. Filter the list or select fewer than ${MAX_SERIES}.`,
    );
    return;
  }
  el("runChart").hidden = false;
  el("runEmpty").hidden = true;

  // A continuous day-by-day axis, NOT just the days films happened to screen on.
  // Source data only records days with screenings, so a film that premiered on the
  // 6th and opened wide on the 16th has no points in between — and the line would
  // be drawn straight from 1 to 214, reading as ten days of steady growth that
  // never happened. Every day in range gets a point so quiet days plot as zero.
  //
  // Each film is still plotted only between its own first and last screening: a
  // gap inside a run really is a zero-screening day, but outside the run the film
  // was not in cinemas at all, and filling those with zero invents data.
  // Opt-in, and off by default: the dashed lines are a model, not measurement,
  // and they should not be the first thing the chart says about a film.
  const projected = el("runProject").checked;
  const projections = selected.map((film) =>
    projected ? projectRun(film.days, dataEnd) : null,
  );
  el("runNote").textContent = projected
    ? projectionNote(selected, projections)
    : "";

  // A film's first recorded screening is very often a preview, or a handful of
  // sparse lead-in dates well ahead of general release — The Invite ran 1
  // screening on 3 June, 12 on the 23rd and 16 on the 30th before opening wide
  // at 301 on 3 July. Left in, that lead-in is most of a run's early length on
  // the chart and throws off both the aligned day-0 and any calendar overlap
  // with other films. Trimming to the same "opening" the decline fit anchors
  // on — openingDay, which reads past a sparse lead-in, a preview evening and a
  // preview weekend alike — drops it.
  // The same trailing tail Super Mario Galaxy showed in the projection comment
  // above — falling to a handful of screenings a week, then still turning up
  // occasionally for years on repertory and one-off bookings — stretches a run
  // on the chart long after the wide release that makes it comparable to
  // others has finished. Trimming to the last day a film reaches a fifth of
  // its own best day drops that tail, symmetric with trimming the lead-in.
  const trimLeadIn = el("runTrimLeadIn").checked;
  const trimTail = el("runTrimTail").checked;
  const runs = selected.map((film) => {
    const own = Object.keys(film.days).sort();
    const first = trimLeadIn ? openingDay(film.days) : own[0];
    const last = trimTail ? closingDay(film.days) : own.at(-1);
    // Neither trim can find a release in a film that never had one. A repertory
    // title playing one-off bookings across the year has no opening and no
    // closing, only its own busiest day, and the two ends can cross: Eternity's
    // opening falls 83 days after its closing, 300's 107 days after. Crossed,
    // the film silently leaves the chart — every row below is gated on
    // `date >= first && date <= last` — while keeping its legend entry and its
    // colour, and a film ticked on its own takes the whole chart blank with it.
    // Where the trims leave a single day or less of a run that plainly lasted
    // longer, they have nothing to say about that film, so let them say nothing
    // and plot it whole. 42 films, one of which anyone would notice.
    return dayGap(first, last) < 1 && dayGap(own[0], own.at(-1)) > 1
      ? { first: own[0], last: own.at(-1) }
      : { first, last };
  });
  const from = runs.reduce(
    (a, r) => (r.first < a ? r.first : a),
    runs[0].first,
  );
  // A projection runs past the last day anything was actually screened, so the
  // axis has to reach it — otherwise the line is drawn only as far as the
  // measured data and stops short of the date it exists to give.
  const to = projections.reduce(
    (a, p) => (p && p.drawTo > a ? p.drawTo : a),
    runs.reduce((a, r) => (r.last > a ? r.last : a), runs[0].last),
  );

  // Aligned mode slides every film to a shared day 0 = its own first screening,
  // so runs that never overlapped in the calendar can be compared shape to shape.
  // The x-axis stops being a date and becomes a count of days into the run.
  const aligned = el("runNormalise").checked;

  const data = [];
  if (aligned) {
    const longest = Math.max(
      ...runs.map((r) => dayGap(r.first, r.last)),
      ...projections.map((p) => (p ? dayGap(p.first, p.drawTo) : 0)),
    );
    for (let offset = 0; offset <= longest; offset++) {
      const row = { offset };
      selected.forEach((film, i) => {
        const date = addDays(runs[i].first, offset);
        if (date <= runs[i].last) row[`f${i}`] = film.days[date] || 0;
        const p = projections[i];
        if (p && date >= p.drawFrom && date <= p.drawTo)
          row[`p${i}`] = p.rateOn(date);
      });
      data.push(row);
    }
  } else {
    const cursor = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    while (cursor <= end) {
      const date = cursor.toISOString().slice(0, 10);
      const row = { date: asDate(date) };
      selected.forEach((film, i) => {
        const { first, last } = runs[i];
        if (date >= first && date <= last) row[`f${i}`] = film.days[date] || 0;
        const p = projections[i];
        if (p && date >= p.drawFrom && date <= p.drawTo)
          row[`p${i}`] = p.rateOn(date);
      });
      data.push(row);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  const series = selected.map((film, i) => ({
    type: "line",
    xKey: aligned ? "offset" : "date",
    yKey: `f${i}`,
    yName: film.title,
    // beyond eight the hues repeat; identity then rests on the legend and the
    // tooltip, which name the film, rather than on colour alone
    stroke: SERIES[i % SERIES.length],
    strokeWidth: 2,
    marker: { enabled: false, size: 8 },
    connectMissingData: false, // leave the pre-release / post-run stretches empty
    tooltip: {
      // Films with no overlap still appear in each other's tooltips, and outside
      // its own run a film has no value at all. That is genuinely zero screenings,
      // so report it as 0 — the point stays absent from the data so the line is
      // still not drawn there.
      // one row per series — the shared tooltip concatenates them, so returning
      // every film here would repeat the whole list once per line on the chart
      renderer: ({ datum }) => ({
        // in aligned mode the shared x is an offset, so name the film's own date
        title: aligned
          ? `Day ${datum.offset} · ${fmtDay.format(
              asDate(addDays(runs[i].first, datum.offset)),
            )}`
          : fmtDay.format(datum.date),
        data: [
          {
            label: film.title,
            value: `${fmtInt.format(datum[`f${i}`] ?? 0)} screenings`,
          },
        ],
      }),
    },
  }));

  // Listed before the measured series so they draw underneath: the model should
  // never be the line sitting on top of the thing it is modelling.
  const projectionSeries = [];
  projections.forEach((p, i) => {
    if (!p) return;
    projectionSeries.push({
      type: "line",
      xKey: aligned ? "offset" : "date",
      yKey: `p${i}`,
      yName: `${selected[i].title} (projected)`,
      // the film's own colour, dashed and dimmed — same subject, weaker claim
      stroke: SERIES[i % SERIES.length],
      strokeWidth: 2,
      strokeOpacity: 0.5,
      lineDash: [6, 5],
      marker: { enabled: false },
      connectMissingData: false,
      // the legend already names the film; a second entry per film would double
      // its length to say nothing the dashing does not
      showInLegend: false,
      tooltip: {
        renderer: ({ datum }) => ({
          title: `${selected[i].title} · projected`,
          data: [
            {
              label: aligned
                ? `Day ${datum.offset}`
                : fmtDay.format(datum.date),
              value: `${datum[`p${i}`].toFixed(1)} screenings/day`,
            },
            {
              label: "Holding week to week",
              value: `${(p.retention * 100).toFixed(0)}%`,
            },
            {
              label: "Fitted on",
              value: `${p.fitWeeks} weeks to ${fmtDay.format(asDate(p.observedTo))}`,
            },
            {
              label: "Run over by",
              value: p.unbounded
                ? "too slow to call"
                : fmtDay.format(asDate(p.endDate)),
            },
            {
              // ~73% of the time in backtest, not the nominal 95% — the gap is
              // films losing screens, which the fit cannot see coming
              label: "Range (holds ~3 in 4)",
              value: p.latest
                ? `${fmtDay.format(asDate(p.earliest))} – ${fmtDay.format(asDate(p.latest))}`
                : `${fmtDay.format(asDate(p.earliest))} at the earliest`,
            },
            // only once it has actually happened; measured, so it goes last as
            // the thing the rows above were estimating
            ...(p.crossedOn
              ? [
                  {
                    label: "Actually reached it",
                    value: `week of ${fmtDay.format(asDate(p.crossedOn))}`,
                  },
                ]
              : []),
          ],
        }),
      },
    });
  });

  const options = {
    ...chartBase,
    container: el("runChart"),
    data,
    series: [...projectionSeries, ...series],
    axes: runAxes(aligned),
    // one series is self-evident from the heading; two or more need a legend
    legend: {
      ...legendBase,
      enabled: selected.length > 1,
      // Film titles run long, so cap the item width and truncate the label. The
      // item tooltip defaults to 'auto', meaning it appears only when a label has
      // been truncated — so the full title is still one hover away.
      maxHeight: 76,
      item: {
        ...legendBase.item,
        maxWidth: 240,
        label: { ...legendBase.item.label, maxLength: 26 },
      },
    },
  };
  // switching alignment swaps the x-axis between time and number — rebuild rather
  // than update, since that is a change of axis type, not just of data. The
  // projection toggle adds and removes whole series, so it gets the same
  // treatment rather than trusting update() to reconcile the difference.
  if (runChart && (runAligned !== aligned || runProjected !== projected)) {
    runChart.destroy();
    runChart = null;
  }
  runAligned = aligned;
  runProjected = projected;
  runChart = runChart
    ? (runChart.update(options), runChart)
    : AgCharts.create(options);
  const names = selected.map((f) => f.title);
  sub.textContent =
    names.length > 4
      ? `${names.slice(0, 4).join(" · ")} and ${names.length - 4} more`
      : names.join(" · ");
}

// Axes are a dictionary keyed by axis name, NOT an array — an array is rejected
// wholesale ("expecting an object, ignoring") and every option in it silently
// lost, leaving the chart on inferred default axes.
const runAxes = (aligned = false) => ({
  x: aligned
    ? {
        type: "number",
        position: "bottom",
        min: 0,
        title: {
          enabled: true,
          text: "Days since first screening",
          color: AXIS_INK,
        },
        label: { formatter: ({ value }) => fmtInt.format(value) },
      }
    : { type: "time", position: "bottom" },
  y: {
    type: "number",
    position: "left",
    min: 0,
    title: { enabled: false },
    label: { formatter: ({ value }) => fmtInt.format(value) },
  },
});

function renderFilms(blob, boundary) {
  const byFilm = {};
  for (const [id, hours] of Object.entries(blob.finalized.counts))
    byFilm[id] = dailyForFilm(hours);

  // The finalized/provisional boundary falls mid-day, so a film's last finalized
  // day holds only the hours before it — a run then ends on a cliff that records
  // when the build ran rather than anything the film did. Complete that day from
  // the provisional window (the same split renderDaily makes, and safe from
  // double counting because the provisional window opens exactly where the
  // finalized one closes), or drop it when there is nothing to complete it with.
  if (blob.provisional) {
    for (const [id, hours] of Object.entries(blob.provisional.counts)) {
      const listed = dailyForFilm(hours)[boundary];
      if (!listed) continue;
      const days = (byFilm[id] ||= {});
      days[boundary] = (days[boundary] || 0) + listed;
    }
  } else if (boundary) {
    for (const days of Object.values(byFilm)) delete days[boundary];
  }
  // Whichever branch ran above decides where the measured data stops, and the
  // projection needs that to know whether a film's last week is a real week or
  // just the part of one the build happened to catch.
  dataEnd = blob.provisional ? boundary : addDays(boundary, -1);

  let films = Object.entries(byFilm)
    // Dropping the part-measured boundary day above can empty a film out entirely:
    // one whose only listed screening was on it now has no days, so no opening and
    // no run. It would be filtered out below for having under two screenings
    // anyway, but every date derived from it between here and there is built on a
    // first day that does not exist.
    .filter(([, days]) => Object.keys(days).length > 0)
    .map(([id, days]) => {
      const dates = Object.keys(days).sort();
      const meta = blob.movies[id] || {};
      const opening = openingDay(days);
      const [week1, week2] = weeklyTotals(days, opening, dataEnd);
      const screenings = Object.values(days).reduce((a, b) => a + b, 0);
      return {
        id,
        title: meta.t || id,
        year: meta.y || null,
        screenings,
        days: dates.length,
        first: dates[0],
        last: dates.at(-1),
        opening: asDate(opening),
        // null, not 0, for a film the data does not yet hold two whole weeks of:
        // weeklyTotals drops a week the boundary cuts short, and a part week reads
        // as a collapse the film never had
        retained:
          week2 !== undefined && week1 >= RETENTION_MIN_WEEK
            ? (100 * week2) / week1
            : null,
        series: days,
      };
    });
  // A film with a single recorded screening is one point on the run chart — there
  // is no run to see. Most are one-off events, previews and hires rather than
  // releases, so they are noise in a list meant for picking something to chart.
  const oneOff = films.filter((f) => f.screenings === 1).length;
  films = films.filter((f) => f.screenings > 1);
  films.sort((a, b) => b.screenings - a.screenings);

  const theme = themeQuartz.withPart(colorSchemeDark).withParams({
    rowHeight: 34,
    headerHeight: 36,
    accentColor: SERIES[0],
    backgroundColor: SURFACE,
  });

  // Declared before the grid so the selection handler cannot reach it in its
  // temporal dead zone; `grid` inside is only read once something is selected.
  const rechart = () =>
    renderRun(
      grid.getSelectedRows().map((r) => ({ title: r.title, days: r.series })),
    );

  const grid = createGrid(el("filmGrid"), {
    theme,
    rowData: films,
    getRowId: ({ data }) => data.id,
    // headerCheckbox gives a one-click clear (and select-all) at the top of the
    // checkbox column; 'filtered' scopes select-all to what the filters have left
    // showing, which is both more useful and far less of a foot-gun than all 2,519
    rowSelection: {
      mode: "multiRow",
      checkboxes: true,
      headerCheckbox: true,
      selectAll: "filtered",
    },
    // floating filters put AG Grid's own filter components inline under each
    // header — searching a 5,660-row list is the grid's job, not a bespoke input
    defaultColDef: { sortable: true, resizable: true, floatingFilter: true },
    columnDefs: [
      {
        field: "title",
        headerName: "Film",
        flex: 2,
        minWidth: 160,
        filter: "agTextColumnFilter",
        filterParams: {
          filterOptions: ["contains"],
          maxNumConditions: 1,
          debounceMs: 150,
        },
      },
      {
        field: "year",
        headerName: "Year",
        width: 110,
        filter: "agNumberColumnFilter",
      },
      {
        field: "screenings",
        headerName: "Screenings",
        width: 140,
        sort: "desc",
        filter: "agNumberColumnFilter",
        // "at least N" is the question worth asking of a count; an exact match on
        // a screening total is almost never what anyone wants
        filterParams: { defaultOption: "greaterThanOrEqual" },
        valueFormatter: ({ value }) => fmtInt.format(value),
      },
      {
        field: "days",
        headerName: "Days",
        width: 110,
        filter: "agNumberColumnFilter",
        filterParams: { defaultOption: "greaterThanOrEqual" },
      },
      {
        field: "opening",
        headerName: "Opening",
        width: 130,
        // the day the wide release started — the same "opening" the run
        // chart's lead-in trim and decline projection anchor on, not the day
        // it was first (often sparsely, or in previews) shown anywhere
        filter: "agDateColumnFilter",
        filterParams: { defaultOption: "greaterThanOrEqual" },
        valueFormatter: ({ value }) => fmtDate.format(value),
      },
      {
        field: "retained",
        headerName: "Week 2",
        width: 120,
        headerTooltip:
          "The film's second week as a share of its first. Over 100% means it " +
          "widened after opening rather than starting to fade.",
        filter: "agNumberColumnFilter",
        // the question here is "which films held on", so the default reads as a
        // threshold rather than an exact match on a percentage
        filterParams: { defaultOption: "greaterThanOrEqual" },
        valueFormatter: ({ value }) =>
          value === null ? "—" : `${value.toFixed(0)}%`,
      },
    ],
    onSelectionChanged: () => rechart(),
  });

  el("filmGridSub").innerHTML =
    `${fmtInt.format(films.length)} films with more than one recorded screening ` +
    `(${fmtInt.format(oneOff)} one-off screenings excluded).<br>` +
    `Filter in any column, then tick films to compare their runs.`;

  // Re-chart the current selection when any toggle flips
  el("runNormalise").addEventListener("change", rechart);
  el("runProject").addEventListener("change", rechart);
  el("runTrimLeadIn").addEventListener("change", rechart);
  el("runTrimTail").addEventListener("change", rechart);

  // Nothing is selected on arrival, so put the run chart into its empty state
  // explicitly rather than relying on the markup's initial attribute — this is
  // the only thing that keeps the two in step once selections start changing.
  // (Selections survive filtering, so you can filter, tick, filter again and
  // compare films that never appear in the same filtered list.)
  renderRun([]);
}

// ---------------------------------------------------------------------------

const load = (path) =>
  fetch(path).then((r) => {
    if (!r.ok) throw new Error(`${path}: ${r.status}`);
    return r.json();
  });

// The per-movie blob does not name the part-measured last day (only the summary
// does, and it is the summary's own boundary), so it is threaded through rather
// than re-derived — a second derivation is a second thing to keep in step.
load("/data/history-summary.json")
  .then(async (summary) => {
    renderDaily(summary);
    // Wired here rather than at module scope so they cannot fire before there is
    // a chart to redraw
    el("dailyHolidays").addEventListener("change", redrawDailyBands);
    el("dailyWeekends").addEventListener("change", redrawDailyBands);
    renderHours(summary);
    const blob = await load("/data/history.json");
    const byDay = dailyByFilm(blob, summary.finalized.partialDay);
    renderShare(byDay, blob.movies);
    renderReleases(byDay, blob.movies);
    renderChangeover(byDay, blob.movies);
    renderFilms(blob, summary.finalized.partialDay);
  })
  .catch((err) => {
    console.error(err);
    el("meta").textContent = "failed to load history data";
  });
