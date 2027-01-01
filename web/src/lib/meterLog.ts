import type { Country, LogDay } from "../types";
import {
  figure, halfOf, isNoReading, isOtherMeasure, likeDate, plainTime, rank, saysMore, saysWbgt, split, takeDate, takeTime,
  zoneOf,
} from "./meterCells";
import type { Clock, Order, RawDate } from "./meterCells";

/** What someone told us about a log that can be read in more than one way. */
export interface ReadAs {
  order?: Order;
  /** Where the WBGT column stands, counted from 0. */
  column?: number;
  /** Times from 1:00 to 6:59 without AM or PM are at night, as they stand. */
  asWritten?: boolean;
  /** How far the site's clock is ahead of UTC, in minutes. Null when we cannot know. Without it no time is changed. */
  ahead?: number | null;
}

/** What a pasted or dropped heat-meter log says, and how we read it. */
export interface MeterLog {
  days: LogDay[];
  readings: number;
  from: string;
  to: string;
  /** "03/07/2025" can be two dates. This is the one we took; null when the log left no doubt. */
  order: Order | null;
  /** The other ways in which the dates make sense. */
  orders: Order[];
  /** A date from the log that shows the order: "03/07/2025". */
  example: string | null;
  fahrenheit: boolean;
  /** The dates were written without a year, and we took the latest that they fit. */
  guessedYear: boolean;
  /** A date without a year among others that have one, and what we made of it. */
  filledYear: { text: string; date: string } | null;
  /** The column that we took for the heat: "WBGT out". Null when no heading says WBGT. */
  column: string | null;
  /** The other columns of WBGT that the log could be read by. */
  others: { at: number; name: string }[];
  /** The heading over the only figures, when it does not say what they are: "Reading". */
  vague: string | null;
  /** Times of a twelve-hour clock without AM or PM: how we took them, and one of them. */
  noHalves: { asWritten: boolean; time: string; afternoon: string } | null;
  /** The log went past midnight without a new date: the first such time, and the day we put it on. */
  midnight: { time: string; date: string } | null;
  /** The times were those of another clock, and were changed to the site's. */
  moved: { zone: string; from: string; to: string } | null;
  /** Lines with nothing that we could use, apart from the headings. */
  skipped: string[];
  /** How many of those had a date that we could not read, and the first such date. */
  undated: { lines: number; cell: string } | null;
  /** The log held more than can be compared at once, and only its latest readings were kept. */
  cut: boolean;
}

/** What the server takes at a time. */
export const MOST_READINGS = 4000;
const MOST_DAYS = 366;
/** Nobody works at this WBGT in °C, and a log in °F is never below it in hot weather. */
const SURELY_F = 46;
const DAY = 86_400_000;
/** The weather that a log is held against begins here. */
const FIRST_DAY = "2023-01-01";
/** More lost lines than this share, and the rest is no longer the log that was meant. */
const MOST_LOST = 1 / 4;

/** Minutes ahead of UTC. None of these countries changes its clocks. */
export const AHEAD: Record<Country, number | null> = {
  AE: 240, OM: 240, SA: 180, QA: 180, KW: 180, BH: 180, SG: 480, ZZ: null,
};

const two = (n: number) => String(n).padStart(2, "0");
const clockOf = (minute: number) => `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
const dayAfter = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const zoneName = (ahead: number) =>
  ahead === 0 ? "UTC" : `UTC${ahead < 0 ? "−" : "+"}${clockOf(Math.abs(ahead))}`;
const count = (list: unknown[]) => list.filter((x) => x !== null).length;

interface Line {
  cells: string[];
  dates: (RawDate | null)[];
  times: (Clock | null)[];
  figures: (number | null)[];
}

/** Lines under one row of headings. */
interface Part {
  head: string[] | null;
  /** The headings say WBGT, a date or a time. Otherwise the row may as well be a title. */
  sure: boolean;
  /** Times across the top, or dates, for a log laid out as a grid. */
  across: Line | null;
  lines: Line[];
}

interface Raw {
  date: RawDate;
  /** Readings under one written date. */
  run: number;
  /** The date stood on a line above. */
  carried: boolean;
  minute: number;
  marked: boolean;
  zone: number | null;
  value: number;
  /** In °F or °C, when the cell or the heading says so. */
  f: boolean | null;
}

const spaced = (cell: string) => cell.replace(/_/g, " ");
const isTimeHead = (cell: string) =>
  /\b(time|hour|hrs?)\b/i.test(spaced(cell)) && !/\bdate\b/i.test(spaced(cell)) && !saysWbgt(cell);
const isDateHead = (cell: string) => /\bdate\b|time ?stamp/i.test(spaced(cell));
const isHead = (cell: string) => saysWbgt(cell) || /\b(date|day|time|hour)\b|time ?stamp/i.test(spaced(cell));

/** AM or PM from a column of its own goes to the time beside it. */
function joinHalves(row: string[], head: string[] | null): string[] {
  if (!row.some((c, i) => halfOf(c, head?.[i]))) return row;
  const cells = [...row];
  row.forEach((cell, i) => {
    const half = halfOf(cell, head?.[i]);
    if (!half) return;
    const near = [i - 1, i + 1, ...row.keys()].filter((k) => row[k]);
    const open = (k: number) => {
      const time = takeTime(takeDate(cells[k])[1]);
      return time !== null && !time.marked;
    };
    const at = near.find(open) ?? near.find((k) => isTimeHead(head?.[k] ?? "") && plainTime(cells[k]));
    if (at === undefined) return;
    cells[at] += ` ${half}`;
    cells[i] = "";
  });
  return cells;
}

function lineOf(cells: string[]): Line {
  const dated = cells.map((c) => takeDate(c));
  const times = dated.map(([d, rest]) => (d && !/[:hapصم]/i.test(rest) ? null : takeTime(rest)));
  return {
    cells, times, dates: dated.map(([d]) => d),
    figures: dated.map(([d, rest], i) => (d || times[i] ? null : figure(rest))),
  };
}

/** Two rows of headings as one: "WBGT" over "In" and "Out", or a row of units. */
function under(top: string[], low: string[]): string[] {
  let group = "";
  return low.map((cell, i) => {
    group = top[i] || group;
    const kind = rank(`wbgt ${cell}`) !== rank("wbgt"); // in, out, average: no name without the one above
    return `${top[i] || (kind ? group : "")} ${cell}`.trim();
  });
}

/** The lines of the log under their headings, and the time zone that a title names. */
function partsOf(text: string): { parts: Part[]; zone: number | null; commas: boolean } {
  const { rows, commas } = split(text);
  let part: Part = { head: null, sure: false, across: null, lines: [] };
  const parts = [part];
  let zone: number | null = null;
  const start = (next: Partial<Part>) => {
    if (part.head && !part.lines.length) zone = zoneOf(part.head.join(" ")) ?? zone;
    part = { head: null, sure: false, across: null, lines: [], ...next };
    parts.push(part);
  };
  for (const row of rows) {
    if (row.every((c) => c === "")) continue;
    const cells = joinHalves(row, part.head);
    const line = lineOf(cells);
    const [times, days, figures] = [line.times, line.dates, line.figures].map(count);
    const wbgt = cells.some(saysWbgt);
    if (figures === 0 && ((times >= 3 && days <= 1) || (days >= 2 && times === 0))) {
      start({ head: [...(part.lines.length ? [] : (part.head ?? [])), ...cells], across: line });
    } else if (days || (times && !wbgt) || (figures && !wbgt)) {
      part.lines.push(line);
    } else {
      const top = part.head && part.sure && !part.lines.length && !wbgt ? part.head : null;
      // Between readings, "Lunch time" is a remark and no new row of headings.
      const sure = cells.filter(isHead).length > (part.lines.length ? 1 : 0);
      // A full row of headings replaces the title over it, unless the WBGT stands in the upper row.
      if (top && (!sure || top.some(saysWbgt))) part.head = under(top, cells);
      else if (sure) start({ head: cells, sure });
      else if (!part.lines.length && cells.filter(Boolean).length > 1) start({ head: cells });
      else {
        zone = zoneOf(cells.join(" ")) ?? zone;
        part.lines.push(line);
      }
    }
  }
  return { parts, zone, commas };
}

/** The column that the dates are in: where most of them stand, or the one that says so. */
function dateColumn({ head, across }: Part, data: Line[]): number {
  if (across && count(across.dates) > 1) return -1;
  const dates: number[] = [];
  for (const line of data) line.dates.forEach((d, i) => d && (dates[i] = (dates[i] ?? 0) + 1));
  let best = -1;
  dates.forEach((n, i) => {
    if (best < 0 || n > dates[best]) best = i;
  });
  const named = (across ? across.cells : (head ?? [])).findIndex(isDateHead);
  return named >= 0 && !(dates[best] > data.length / 2) ? named : best;
}

/** A column of 1, 2, 3, … is a line number and no reading. */
function isCount(data: Line[], i: number): boolean {
  const values = data.map((l) => l.cells[i]).filter((c) => /^\d+$/.test(c ?? "")).slice(0, 20).map(Number);
  return values.length > 2 && values.every((v, k) => k === 0 || v === values[k - 1] + 1);
}

const saysF = (heading: string) => /°\s*F|\(F\)|fahrenheit|(?:^|[^a-z])F$/i.test(heading);

/** What stands where in the lines under one row of headings. */
function layoutOf(part: Part, asked?: number) {
  const { across, lines } = part;
  const head = part.head ?? [];
  const data = lines.filter((l) => count(l.figures) > 0);
  const whole = head.join(" ").trim();
  const clockAt = across ? -1
    : head.findIndex((h, i) => isTimeHead(h) && data.some((l) => l.times[i] ?? plainTime(l.cells[i])));
  const heats = across ? [] : [...head.keys()].filter(
    (i) => saysWbgt(head[i]) && !isNoReading(head[i]) && data.some((l) => (l.figures[i] ?? null) !== null),
  );
  const best = [...heats].sort((a, b) => rank(head[a]) - rank(head[b]) || a - b)[0] ?? -1;
  const dateAt = dateColumn(part, data);
  const filled = new Set<number>();
  for (const l of data) l.figures.forEach((f, i) => f !== null && i !== clockAt && i !== dateAt && filled.add(i));
  return {
    data, whole, clockAt, heats,
    heat: heats.find((i) => i === asked) ?? best,
    dateAt,
    /** Columns with a figure that may be the reading. The only one is, even if it goes 30, 31, 32. */
    figuresAt: new Set([...filled].filter((i) => filled.size === 1 || !isCount(data, i))),
    /** The name of a WBGT column, with its place when two are called the same. */
    nameOf: (i: number) =>
      heats.some((k) => k !== i && head[k] === head[i]) ? `${head[i]}, column ${i + 1}` : head[i],
    /** The heading over a figure. Headings that share one cell stand over everything. */
    over: (i: number) => (head.length > 1 && i < head.length ? head[i] : saysWbgt(whole) ? "WBGT" : whole),
    zoneAt: (i: number) => {
      if (across) return zoneOf(whole);
      const heading = head.length > 1 ? head[i] : head[0];
      return heading && !/\blocal\b/i.test(heading) ? zoneOf(heading) : null;
    },
  };
}

/** What cannot be read well enough to hold against the board. */
interface Lost {
  /** Lines of another measure than WBGT, and what it is called. */
  other: { lines: number; name: string };
  undated: { lines: number; cell: string } | null;
  /** Lines with more than one figure, and nothing that says which to take. */
  unclear: number;
  /** "32,4" in a log with commas between its cells. */
  halved: string | null;
}

function refuseWhat({ other, undated, unclear, halved }: Lost, readings: number, lines: number) {
  if (other.lines > readings / 10) {
    throw new Error(
      `The figures are marked “${other.name.slice(0, 60)}”. This check needs the WBGT that a heat meter shows. ` +
      "Copy the column that has it, with its heading.",
    );
  }
  if (halved) {
    throw new Error(
      `“${halved}” could be one figure or two, because commas also stand between the cells. ` +
      "Copy the cells from the spreadsheet and paste them here, or save the file with semicolons.",
    );
  }
  if (undated && undated.lines > lines * MOST_LOST) {
    const cell = `“${undated.cell.slice(0, 40)}”`;
    throw new Error(
      (undated.lines === 1 ? `We could not read the date ${cell}. `
        : `We could not read the dates of ${undated.lines} lines, such as ${cell}. `) +
      (/##/.test(cell)
        ? "Make the column of dates wider in the spreadsheet, then copy the cells again."
        : "Write each date with its day, month and year, such as 14/07/2025, and paste the log again."),
    );
  }
  if (unclear > readings / 10) {
    throw new Error(
      "There is more than one column of figures, and no heading that says WBGT. " +
      "Copy the headings as well, or only the date, the time and the WBGT.",
    );
  }
}

/** Every reading in the log, with its date and time as written. */
function gather(text: string, asked?: number) {
  const { parts, zone: titleZone, commas } = partsOf(text);
  const found: Raw[] = [];
  const skipped: string[] = [];
  const lost: Lost = { other: { lines: 0, name: "" }, undated: null, unclear: 0, halved: null };
  let others: MeterLog["others"] = [];
  let column: string | null = null;
  let vague: string | null = null;
  /** Lines with a reading, also where the date was no good. */
  let lines = 0;
  /** Lines say for themselves which are WBGT: "14/07/2025, 13:00, WBGT, 31.4". */
  let labelled = false;

  let date: RawDate | null = null;
  /** The date above could not be read, so the lines without one of their own have none either. */
  let badDate: string | null = null;
  let run = 0;

  for (const part of parts) {
    const { across } = part;
    const { data, whole, clockAt, heats, heat, dateAt, figuresAt, nameOf, over, zoneAt } = layoutOf(part, asked);
    const byDay = !!across && count(across.dates) > 1;
    if (heat >= 0) {
      column = nameOf(heat);
      others = heats.filter((i) => i !== heat).map((i) => ({ at: i, name: nameOf(i) }));
    }
    const title = across && !byDay ? across.dates.find((d) => d !== null) : null;
    if (title) [date, badDate] = [title, null];
    // A row above the readings with nothing over the figures is no heading.
    const covers = data.some((l) => l.figures.some((f, i) => f !== null && part.head?.[i]));
    if (part.head && !part.sure && !across && !covers) skipped.push(whole);

    for (const { cells, dates, times, figures } of part.lines) {
      const before = found.length;
      const skip = () => skipped.push(cells.join(" ").trim());
      if (count(figures) === 0 && count(times) === 0) {
        // A date with no reading beside it stands over the lines below.
        const own = dates.find((d) => d !== null);
        const odd = cells.find(likeDate);
        if (own) [date, badDate, run] = [own, null, run + 1];
        else if (odd) [date, badDate] = [null, odd];
        if (!own) skip();
        continue;
      }
      const at = dates[dateAt] && times[dateAt] ? dateAt
        : clockAt >= 0 && cells[clockAt] ? clockAt
        : times.findIndex((t) => t !== null);
      const time = times[at] ?? (at === clockAt ? plainTime(cells[at]) : null);

      // The date: its own, or the one above when its cell is empty or not there.
      const own = dates[at] ?? dates[dateAt] ?? takeDate(cells[dateAt] ?? "", true)[0];
      const odd = own ? undefined : dateAt < 0 ? cells.find(likeDate) : [cells[dateAt] ?? ""].find(saysMore);
      if (own) [date, badDate, run] = [own, null, run + 1];
      else if (odd) [date, badDate] = [null, odd];

      const choice = heat >= 0 ? [heat]
        : [...figures.keys()].filter((i) => figures[i] !== null && figuresAt.has(i));
      const label = heat >= 0 ? undefined : cells.slice(0, choice[0]).find(
        (c, i) => figures[i] === null && !dates[i] && !times[i] && (saysWbgt(c) || isOtherMeasure(c)),
      );
      const name = label ?? (across ? whole : choice.length === 1 ? over(choice[0]) : "");
      if (label && !isOtherMeasure(label)) labelled = true;
      if (heat < 0 && (across || label ? isOtherMeasure(name) : isNoReading(name))) {
        lost.other = { lines: lost.other.lines + 1, name: lost.other.name || name };
        skip();
        continue;
      }
      if (!across && choice.length > 1) lost.unclear += 1;
      const next = cells[heat + 1] ?? "";
      if (commas && cells.length - 1 === part.head?.length && /^\d\d$/.test(cells[heat]) && /^\d$/.test(next)) {
        lost.halved ??= `${cells[heat]},${next}`;
      }

      let ready = false;
      const first = figures.findIndex((f, i) => f !== null && across?.times[i]);
      for (const i of across ? figures.keys() : [choice[0]]) {
        const value = figures[i] ?? null;
        const clock = across && !byDay ? across.times[i] : time;
        if (value === null || !clock) continue;
        ready = true;
        // Each date across the top goes for the whole column under it.
        const on = byDay ? across.dates[i] : date;
        if (!on) continue;
        const unit = /[cf]$/i.exec(cells[i])?.[0].toLowerCase();
        found.push({
          date: on, run: byDay ? -1 - i : run, carried: byDay || !own || (!!across && i !== first),
          minute: clock.minute, marked: clock.marked, value,
          zone: clock.zone ?? zoneAt(byDay || !across ? at : i) ?? zoneAt(dateAt) ?? titleZone,
          f: unit ? unit === "f" : saysF(heat >= 0 ? over(heat) : across ? whole : name) || null,
        });
      }
      if (ready) lines += 1;
      if (ready && !date && badDate !== null && !byDay) {
        lost.undated = { lines: (lost.undated?.lines ?? 0) + 1, cell: lost.undated?.cell ?? badDate };
      }
      if (found.length === before) skip();
      else if (heat < 0 && !across && !label && !saysWbgt(name) && (part.sure || name)) vague ??= name;
    }
  }
  if (labelled) lost.other.lines = 0;
  refuseWhat(lost, found.length, lines);
  return { found, skipped, column, others, vague, undated: lost.undated };
}

function make(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${two(month)}-${two(day)}` : null;
}

/** The last time this day came round. */
function latestYear(day: number, month: number): number {
  const now = new Date();
  return now.getFullYear() - (Date.UTC(now.getFullYear(), month - 1, day) > now.getTime() ? 1 : 0);
}

/** The day that a date means. `near` is a date with a year close to it in the log, for one without. */
function iso(date: RawDate, order: Order, near?: RawDate): string | null {
  const { kind, a, b, year, short } = date;
  if (order === "year" && kind !== "fixed") return short ? make(2000 + a, b, year! - 2000) : null;
  const [day, month] = kind === "numbers" && order === "month" ? [b, a] : [a, b];
  if (year !== null) return make(year, month, day);
  const beside = near && iso(near, order);
  if (!beside) return make(latestYear(day, month), month, day);
  const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(beside));
  const years = [-1, 0, 1].map((n) => make(Number(beside.slice(0, 4)) + n, month, day)).filter((d) => d !== null);
  return years.sort((p, q) => gap(p) - gap(q))[0] ?? null;
}

const ORDERS: Order[] = ["day", "month", "year"];

/**
 * The likeliest order of the dates, and the others that are as sound. Day first, unless fewer dates then exist or lie
 * between the first weather and today, or they lie further apart: 7/1, 7/2 and 7/3 are days in July.
 */
function orderOf(dates: RawDate[], near: Map<RawDate, RawDate>): Order[] {
  const last = dayAfter(new Date().toISOString().slice(0, 10), 1); // today has begun sooner in the east
  const ways = ORDERS.map((order) => {
    const read = dates.map((d) => iso(d, order, near.get(d)));
    const real = read.filter((d) => d !== null).sort();
    return {
      order, text: read.join(),
      missing: dates.length - real.length,
      wrong: dates.length - real.filter((d) => d >= FIRST_DAY && d <= last).length,
      days: real.length ? Date.parse(real[real.length - 1]) - Date.parse(real[0]) : 0,
    };
  });
  const worse = (p: (typeof ways)[0], q: (typeof ways)[0]) => p.wrong - q.wrong || p.missing - q.missing;
  const best = ways.reduce((p, q) => ((worse(q, p) || q.days - p.days) < 0 ? q : p));
  // The days of one week do not each belong to another year.
  const isLikely = (w: (typeof ways)[0]) => w.order !== "year" || w.days < best.days + 300 * DAY;
  return [best, ...ways.filter((w) => !worse(w, best) && w.text !== best.text && isLikely(w))].map((w) => w.order);
}

/** The times of a day run from the last to the first. Going past midnight says nothing about it. */
function isBackwards(times: number[], datesFall: boolean): boolean {
  let [falls, rises] = [0, 0];
  times.forEach((t, k) => {
    const last = times[k - 1] ?? t;
    if (t < last && !(last >= 1080 && t < 720)) falls += 1;
    if (t > last && !(last < 720 && t >= 1080)) rises += 1;
  });
  return datesFall ? falls >= rises : falls > rises && times.length > 2;
}

const isSmall = (minute: number) => minute >= 60 && minute < 420;

/** A day by a twelve-hour clock, with its afternoon put right, or null when its times do not run like one. */
function throughNoon(times: number[]): number[] | null {
  const dial = times.map((t) => t % 720);
  const falls = [...dial.keys()].filter((k) => k > 0 && dial[k] < dial[k - 1]);
  const from = falls[0] ?? (times[0] >= 720 ? 0 : dial.length);
  return falls.length > 1 ? null : dial.map((t, k) => (k < from ? t : t + 720));
}

/** In the order written, the times go from before noon, or noon, to an hour from 1 to 6. */
function crossesNoon(times: number[]): boolean {
  const read = throughNoon(times);
  // Two meters one after the other pass noon twice.
  if (!read) return times.some((t, k) => k > 0 && times[k - 1] >= 720 && isSmall(t) && t < 120);
  const k = read.findIndex((t, i) => t !== times[i] && times[i] < 720);
  if (k < 1 || !isSmall(times[k])) return false;
  // As much later as the log is broken off at noon, and no more: 11:00 and then 5:00, 6:00, 7:00 is out of order.
  const gap = read[k] - read[k - 1];
  return gap <= 240 || gap <= times[0] - times[times.length - 1];
}

/** The times of each day in minutes, by a twelve-hour clock without AM and PM, or null when nothing speaks for one. */
function afternoons(days: number[][], datesFall: boolean): number[][] | null {
  const forward = days.map((times) => {
    if (isBackwards(times, datesFall)) return false;
    return crossesNoon(times) || !crossesNoon([...times].reverse()) || times.every((t, k) => !k || t >= times[k - 1]);
  });
  const ordered = days.map((times, d) => (forward[d] ? times : [...times].reverse()));
  if (!ordered.some(crossesNoon)) return null;
  return ordered.map((times, d) => {
    const only = times.every(isSmall) && times.some((t) => t < 300);
    const read = (only ? null : throughNoon(times)) ?? times.map((t) => (isSmall(t) ? t + 720 : t));
    return forward[d] ? read : read.reverse();
  });
}

function grouped<K, T>(list: T[], key: (item: T) => K): T[][] {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups.values()];
}

/** Reads a log that someone pasted or dropped. Throws an Error that says what is missing. */
export function readLog(text: string, { order: asked, column: at, asWritten = false, ahead }: ReadAs = {}): MeterLog {
  const { found, skipped, column, others, vague, undated } = gather(text, at);
  if (!found.length) {
    throw new Error(
      "We found no readings. Each line needs a date, a time and a WBGT figure, such as 14/07/2025, 13:00, 31.4.",
    );
  }

  // Dates without a year go by the one before them that has it, or else the one after.
  const written = [...new Set(found.map((r) => r.date))];
  const near = new Map<RawDate, RawDate>();
  let beside = written.find((d) => d.year !== null);
  for (const d of written) {
    if (d.year !== null) beside = d;
    else if (beside) near.set(d, beside);
  }
  const distinct = [...new Map(written.map((d) => [`${d.text} ${near.get(d)?.text ?? ""}`, d])).values()];
  const orders = orderOf(distinct, near);
  const use = orders.find((o) => o === asked) ?? orders[0];
  const turns = orders.filter((o) => o !== use);
  const isoOf = new Map(written.map((d) => [d, iso(d, use, near.get(d))]));

  const say = (r: Raw) => `${r.date.text} ${clockOf(r.minute)} ${r.value}`;
  let read = found.flatMap((r) => {
    const date = isoOf.get(r.date);
    if (!date) skipped.push(say(r));
    return date ? [{ ...r, on: date, written: r.minute }] : [];
  });
  const datesFall = read.length > 0 && read[0].on > read[read.length - 1].on;

  // AM and PM: on every time, on none, or on some of a clock that runs to 24.
  const bare = read.filter((r) => !r.marked);
  const to24 = bare.some((r) => r.minute >= 780 || r.minute < 60);
  let noHalves: MeterLog["noHalves"] = null;
  if (!to24 && bare.length < read.length) {
    const unsure = bare.filter((r) => r.minute < 720);
    if (unsure.length > read.length * MOST_LOST) {
      throw new Error(
        `Some times say AM or PM and others do not, such as “${clockOf(unsure[0].minute)}”. ` +
        "Write AM or PM at each of them, and paste the log again.",
      );
    }
    unsure.forEach((r) => skipped.push(say(r)));
    read = read.filter((r) => r.marked || r.minute >= 720);
  } else if (!to24) {
    const days = grouped(read, (r) => r.on);
    const later = afternoons(days.map((day) => day.map((r) => r.minute)), datesFall);
    days.forEach((day, d) => day.forEach((r, k) => {
      const minute = later ? later[d][k] : r.minute;
      if (minute === r.minute) return;
      const time = clockOf(r.minute).replace(/^0/, "");
      if (isSmall(r.minute)) noHalves ??= { asWritten, time, afternoon: clockOf(minute) };
      if (!asWritten) r.minute = minute;
    }));
  }

  // A date that stands for the lines below it ends at midnight.
  let midnight: MeterLog["midnight"] = null;
  for (const group of grouped(read, (r) => r.run)) {
    if (!group.some((r) => r.carried)) continue;
    const back = isBackwards(group.map((r) => r.minute), datesFall);
    let days = 0;
    group.forEach((r, k) => {
      const last = group[k - 1]?.minute ?? r.minute;
      if (!back && last >= 1080 && r.minute < 720) days += 1;
      if (back && last < 720 && r.minute >= 1080) days -= 1;
      if (!days) return;
      r.on = dayAfter(r.on, days);
      midnight ??= { time: clockOf(r.minute), date: r.on };
    });
  }

  let moved: MeterLog["moved"] = null;
  for (const r of read) {
    if (r.zone === null || ahead === undefined || r.zone === ahead) continue;
    if (ahead === null) {
      throw new Error(
        `The times are marked ${zoneName(r.zone)}, and we do not know the clock of a site in another country. ` +
        "Change them to the site’s own time, without that mark, and paste the log again.",
      );
    }
    const minute = r.minute + ahead - r.zone;
    const from = clockOf(r.minute);
    r.on = dayAfter(r.on, Math.floor(minute / 1440));
    r.minute = (minute + 1440) % 1440;
    moved ??= { zone: zoneName(r.zone), from, to: clockOf(r.minute) };
  }

  const unmarked = read.filter((r) => r.f === null).map((r) => r.value).sort((a, b) => a - b);
  const mostF = unmarked[Math.floor(unmarked.length / 2)] >= SURELY_F;
  const readings = new Map<string, number[]>();
  for (const r of read) {
    const c = r.f ?? mostF ? ((r.value - 32) * 5) / 9 : r.value;
    if (c < 5 || c > 50) {
      skipped.push(`${r.date.text} ${clockOf(r.written)} ${r.value}`);
      continue;
    }
    const key = `${r.on} ${String(r.minute).padStart(4, "0")}`;
    readings.set(key, [...(readings.get(key) ?? []), c]);
  }
  if (!readings.size) throw new Error("None of these figures can be a WBGT reading. Check which columns you copied.");

  let all = [...readings].sort(([a], [b]) => (a < b ? -1 : 1)).map(([at, c]) => ({ at, c }));
  // A meter that writes every minute: by the half hour, as the comparison does.
  if (all.length > MOST_READINGS) {
    const halves = new Map<string, number[]>();
    for (const { at, c } of all) {
      const key = `${at.slice(0, 10)} ${String(Math.floor(Number(at.slice(11)) / 30) * 30).padStart(4, "0")}`;
      halves.set(key, [...(halves.get(key) ?? []), ...c]);
    }
    all = [...halves].map(([at, c]) => ({ at, c }));
  }
  const last = Date.parse(all[all.length - 1].at.slice(0, 10));
  const kept = all.filter(({ at }) => last - Date.parse(at.slice(0, 10)) < MOST_DAYS * DAY).slice(-MOST_READINGS);
  const days = new Map<string, LogDay>();
  for (const { at, c } of kept) {
    const date = at.slice(0, 10);
    const day = days.get(date) ?? { date, readings: [] };
    day.readings.push([Number(at.slice(11)), Math.round((c.reduce((s, x) => s + x, 0) / c.length) * 100) / 100]);
    days.set(date, day);
  }
  const filled = written.find((d) => near.has(d) && isoOf.get(d));
  return {
    days: [...days.values()],
    readings: found.length,
    from: kept[0].at.slice(0, 10),
    to: kept[kept.length - 1].at.slice(0, 10),
    order: turns.length ? use : null,
    orders: turns,
    example: turns.length
      ? (distinct.find((d) => iso(d, use, near.get(d)) !== iso(d, turns[0], near.get(d)))?.text ?? null)
      : null,
    guessedYear: written.some((d) => d.year === null && !near.has(d)),
    filledYear: filled ? { text: filled.text, date: isoOf.get(filled)! } : null,
    fahrenheit: read.some((r) => r.f ?? mostF),
    column, others, vague, noHalves, midnight, moved, skipped, undated,
    cut: kept.length < all.length,
  };
}
