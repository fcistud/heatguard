import type { Country, LogDay } from "../types";
import {
  beside, figure, figureIn, halfOf, halfOver, isDate, isNoReading, isOtherMeasure, isSummary, likeDate, namesDay,
  namesTime, NOT_CLOCK, NOT_DAY, plainTime, rank, sameReading, saysF, saysMore, saysWbgt, split, takeDate, takeTime,
  untimed, zoneOf,
} from "./meterCells";
import type { Clock, Order, RawDate } from "./meterCells";
import { hhmm, longDate } from "./time";

/** What someone told us about a log that can be read in more than one way. */
export interface ReadAs {
  order?: Order;
  /** Where the WBGT column stands, counted from 0. */
  column?: number;
  /** Times from 1:00 to 5:59 without AM or PM: at night, as they stand, or in the afternoon. Without it we decide. */
  asWritten?: boolean;
  /** How far the site's clock is ahead of UTC, in minutes. Null when we cannot know. Without it no time is changed. */
  ahead?: number | null;
}

/** One reading, in °C. */
export interface Point {
  date: string;
  minute: number;
  c: number;
}

/** What a pasted or dropped heat-meter log says, and how we read it. */
export interface MeterLog {
  days: LogDay[];
  readings: number;
  first: Point;
  last: Point;
  highest: Point;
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
  /** The log went on to another day without a new date: the first such time, and the day we put it on. */
  midnight: { time: string; date: string } | null;
  /** The times were those of another clock, and were changed to the site's. */
  moved: { zone: string; from: string; to: string } | null;
  /** Lines among the readings with a time or a figure, and nothing that we could use. */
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
const NIGHT = /^nights?$|\bnight[ -]?shift|\bshift\W+night\b/i;
/** The weather that a log is held against begins here. */
const FIRST_DAY = "2023-01-01";
/** More lost lines than this share, and the rest is no longer the log that was meant. */
const MOST_LOST = 1 / 4;

/** Minutes ahead of UTC. None of these countries changes its clocks. */
export const AHEAD: Record<Country, number | null> = {
  AE: 240, OM: 240, SA: 180, QA: 180, KW: 180, BH: 180, SG: 480, ZZ: null,
};

const two = (n: number) => String(n).padStart(2, "0");
const cents = (c: number) => Math.round(c * 100) / 100;
/** As people write it: "1:00". */
const short = (minute: number) => hhmm(minute).replace(/^0/, "");
const dayAfter = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const zoneName = (ahead: number) =>
  ahead === 0 ? "UTC" : `UTC${ahead < 0 ? "−" : "+"}${hhmm(Math.abs(ahead))}`;
const count = (list: unknown[]) => list.filter((x) => x !== null).length;
const quote = (text: string, most = 60) => `“${text.length > most ? `${text.slice(0, most)}…` : text}”`;

function fail(why: string): never {
  throw new Error(why);
}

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
  /** The title over this block, when it names a measure: "WBGT", "Air temperature". */
  measure: string;
  lines: Line[];
}

interface Raw {
  date: RawDate;
  /** Readings under one written date. */
  run: number;
  /** The date stood on a line above. */
  carried: boolean;
  /** Where it was taken, when a column says so. */
  place: string;
  minute: number;
  marked: boolean;
  zone: number | null;
  value: number;
  /** In °F or °C, when the cell or the heading says so. */
  f: boolean | null;
}

const isHead = (cell: string) => saysWbgt(cell) || namesDay(cell) + namesTime(cell) > 0;
const textOf = (cells: string[]) => cells.filter(Boolean).join(" ");

/** Puts a time in one cell: the hour with its minutes, and AM or PM from a column or a heading of its own. */
function joiner(head: string[] = []) {
  const minutes = head.findIndex((h, i) => /^min(ute)?s?$/i.test(h) && /^(hours?|hrs?|hh?)$/i.test(head[i - 1] ?? ""));
  const halves = head.map((h) => (namesTime(h) ? halfOver(h) : null));
  return (row: string[]): string[] => {
    const cells = [...row];
    const isOpen = (k: number) => {
      const time = takeTime(takeDate(cells[k] ?? "")[1]);
      return time ? !time.marked : !!plainTime(cells[k]) && namesTime(head[k] ?? "") > 0;
    };
    if (minutes > 0 && /^\d\d?$/.test(cells[minutes])) {
      cells[minutes - 1] += `:${two(Number(cells[minutes]))}`;
      cells[minutes] = "";
    }
    halves.forEach((half, i) => half && isOpen(i) && (cells[i] += ` ${half}`));
    row.forEach((cell, i) => {
      const half = halfOf(cell, head[i]);
      const at = half ? [i - 1, i + 1, ...row.keys()].find(isOpen) : undefined;
      if (at === undefined) return;
      cells[at] += ` ${half}`;
      cells[i] = "";
    });
    return cells;
  };
}

function lineOf(cells: string[]): Line {
  const dated = cells.map((c) => takeDate(c));
  const times = dated.map(([d, rest]) => (d && !/[:hap]/i.test(rest) ? null : takeTime(rest)));
  let figures = dated.map(([d, rest], i) => (d || times[i] ? null : figure(rest)));
  // "14/07/2026 12:00 32.4 sunny", or a line from a chat.
  if (!count(figures) && count(times)) figures = dated.map(([, rest]) => figureIn(untimed(rest)));
  return { cells, times, dates: dated.map(([d]) => d), figures };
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
function partsOf(rows: string[][]): { parts: Part[]; zone: number | null } {
  let part: Part = { head: null, sure: false, across: null, measure: "", lines: [] };
  const parts = [part];
  let zone: number | null = null;
  let join = joiner();
  const start = (next: Partial<Part>) => {
    if (part.head && !part.lines.length) zone = zoneOf(part.head.join(" ")) ?? zone;
    part = { head: null, sure: false, across: null, measure: part.measure, ...next, lines: [] };
    parts.push(part);
    join = joiner(part.head ?? []);
  };
  for (const row of rows) {
    if (row.every((c) => c === "")) continue;
    const cells = join(row);
    const line = lineOf(cells);
    const [times, days, figures] = [line.times, line.dates, line.figures].map(count);
    // A row of averages is no reading, and its name no date. "Max" beside a date and a time may be who took it.
    const first = line.figures.findIndex((f) => f !== null);
    if (cells.some((c, i) => i < first && (line.times[i] || !days || !times) && isSummary(c))) continue;
    const wbgt = cells.some(saysWbgt);
    const measure = wbgt ? "" : part.measure;
    const [title] = cells;
    const alone = !!title && textOf(cells) === title;
    if (!figures && ((times >= 3 && days <= 1) || (!times && cells.filter(isDate).length >= 2))) {
      start({ head: [...(part.lines.length ? [] : (part.head ?? [])), ...cells], across: line, measure });
    } else if (days || (times && figures) || ((times || figures) && !wbgt)) {
      part.lines.push(line);
    } else if (alone && /^\S+(\s+\S+){0,2}$/.test(title) && namesDay(title) + namesTime(title) === 0 &&
      (wbgt || isOtherMeasure(title))) {
      start({ ...part, measure: title });
    } else {
      const top = part.head && part.sure && !part.lines.length && !wbgt && !alone ? part.head : null;
      // Between readings, "Lunch time" is a remark and no new row of headings.
      const sure = cells.filter(isHead).length > (part.lines.some((l) => count(l.figures)) ? 1 : 0);
      // A full row of headings replaces the title over it, unless the WBGT stands in the upper row.
      if (top && (!sure || top.some(saysWbgt))) start({ ...part, head: under(top, cells) });
      else if (sure) start({ head: cells, sure, measure });
      else if (!part.lines.length && !alone) start({ head: cells });
      else {
        zone = zoneOf(cells.join(" ")) ?? zone;
        part.lines.push(line);
      }
    }
  }
  return { parts, zone };
}

/** The column with the best score. Of two with the same heading, the one that stands nearer before the reading. */
function pick(head: string[], scores: number[], heat: number): number {
  const best = scores.indexOf(Math.max(0.1, ...scores));
  const twin = (at: number, h: string, i: number) => (i > at && i <= heat && scores[i] && h === head[best] ? i : at);
  return best < 0 ? best : head.reduce(twin, best);
}

/** The column that the dates are in: the one that says so, or else one that holds nothing but dates. */
function dateColumn(heads: string[], lines: Line[], heat: number): number {
  const some = lines.slice(0, 2000);
  const width = Math.max(heads.length, ...some.map((l) => l.cells.length));
  const scores = Array.from({ length: width }, (_, i) => {
    const [name, named] = [heads[i] ?? "", namesDay(heads[i] ?? "")];
    const filled = some.filter((l) => l.dates[i] || (saysMore(l.cells[i] ?? "") && !likeDate(l.cells[i])));
    const dates = filled.filter((l) => l.dates[i] && isDate(l.cells[i]));
    const years = dates.filter((l) => l.dates[i]!.year !== null).length;
    if (named) return dates.length ? 2 + named : filled.length && 0.5;
    // "1/4" under "Crews resting", or behind the reading, is no date.
    const may = years || (!name && dates.some((l) => !count(l.figures.slice(0, i))));
    return may && !NOT_DAY.test(name) && dates.length * 2 > filled.length ? 1 + years / some.length : 0;
  });
  return pick(heads, scores, heat);
}

/** A column of 1, 2, 3, … is a line number and no reading. */
function isCount(data: Line[], i: number): boolean {
  const values = data.map((l) => l.cells[i]).filter((c) => /^\d+$/.test(c ?? "")).slice(0, 20).map(Number);
  return values.length > 2 && values.every((v, k) => k === 0 || v === values[k - 1] + 1);
}

const PLACE = /place|locat|\bsite\b|area|gate|tower|station|meter|sensor|instrument|device/i;

/** What stands where in the lines under one row of headings. */
function layoutOf({ across, lines, ...part }: Part, asked?: number) {
  const head = part.head ?? [];
  const byDay = !!across && count(across.dates) > 1;
  const data = lines.filter((l) => count(l.figures) > 0);
  const whole = head.join(" ").trim();
  const hasFigure = (i: number) => data.some((l) => l.figures[i] ?? figureIn(l.cells[i] ?? ""));
  const heats = [...head.keys()].filter((i) => !across && saysWbgt(head[i]) && !isNoReading(head[i]) && hasFigure(i));
  const byRank = (a: number, b: number) => rank(head[a]) - rank(head[b]) || +saysF(head[a]) - +saysF(head[b]) || a - b;
  const heat = heats.find((i) => i === asked) ?? [...heats].sort(byRank)[0] ?? -1;
  const hasTime = (i: number) => data.some((l) => l.times[i] ?? plainTime(l.cells[i]));
  const clockAt = across ? -1 : pick(head, head.map((h, i) => (hasTime(i) ? namesTime(h) : 0)), heat);
  const dateAt = byDay ? -1 : dateColumn(across?.cells ?? head, lines, heat);
  const filled = new Set<number>();
  for (const l of data) l.figures.forEach((f, i) => f !== null && i !== clockAt && i !== dateAt && filled.add(i));
  const lengths = grouped(data.slice(0, 2000), (l) => l.cells.length).sort((a, b) => b.length - a.length);
  return {
    byDay, data, whole, clockAt, dateAt, heat,
    /** The headings, one to a cell. */
    heads: across?.cells ?? (part.sure && head.length > 1 ? head : null),
    others: heats.filter((i) => i !== heat && !sameReading(head[i], head[heat])),
    placeAt: head.findIndex((h) => PLACE.test(h)),
    /** How many cells a line has, when another figure could stand in the place of the reading. */
    width: filled.size > 1 ? lengths[0][0].cells.length : head.slice(heat + 1).some(isNoReading) ? head.length : 0,
    /** Columns with a figure that may be the reading. The only one is, even if it goes 30, 31, 32. */
    figuresAt: new Set([...filled].filter((i) => filled.size === 1 || !isCount(data, i))),
    /** The name of a WBGT column, with its place when two are called the same. */
    nameOf: (i: number) =>
      heats.some((k) => k !== i && head[k] === head[i]) ? `${head[i]}, column ${i + 1}` : head[i],
    /** The heading over a figure. Headings that share one cell stand over everything. */
    over: (i: number) => (head.length > 1 && i < head.length ? head[i] : saysWbgt(whole) ? "WBGT" : whole),
    zoneAt: (i: number) => {
      const heading = across ? whole : head.length > 1 ? head[i] : head[0];
      return heading && !/\blocal\b/i.test(heading) ? zoneOf(heading) : null;
    },
  };
}

const DAY_OF_LOG = /\b(?:dated?|day|shift|start\w*|begin|began|from|session|[ap]m|readings? (?:of|for|on))\b/i;
const TITLE = /wbgt|\blog\b|readings|heat|measure|monitor/i;

/** A date outside the table: 2 when it is surely that of the log, 1 in a title, and 0 when nobody can tell. */
function dayOver({ cells, dates }: Line, isFirst: boolean): { date: RawDate; sure: number } | null {
  let from = 0;
  for (const [i, date] of dates.entries()) {
    if (!date) continue;
    const label = [...cells.slice(from, i), beside(takeDate(cells[i])[1])].join(" ");
    from = i + 1;
    if (NOT_DAY.test(label)) continue;
    if (!/\p{L}/u.test(label) || DAY_OF_LOG.test(label)) return { date, sure: 2 };
    if (date.year !== null) return { date, sure: isFirst || TITLE.test(label) ? 1 : 0 };
  }
  return null;
}

/** What is wrong with a line that has more cells than headings: "32,4" was one figure, or a date has a comma in it. */
function tooMany(cells: string[], heads: string[] | null): string | null {
  if (heads && cells.length <= heads.length) return null;
  const more = heads && cells.slice(heads.length).some(Boolean) ? cells.slice(heads.length - 1) : [];
  const half = more.length ? /^\d\d?$/ : /^\d$/;
  const at = cells.findIndex((c, i) => /^\d{2,3}$/.test(c) && half.test(cells[i + 1] ?? ""));
  return at >= 0 ? `${cells[at]},${cells[at + 1]}` : more.some((c) => /^[\d.:/]+$/.test(c)) ? cells.join(",") : null;
}

/** Every reading in the log, with its date and time as written. */
function gather(text: string, asked?: number) {
  const { rows, by } = split(text);
  const { parts, zone: titleZone } = partsOf(rows);
  const found: Raw[] = [];
  const skipped: string[] = [];
  // Lines that cannot be held against the board, and what stands in the first of them.
  const [other, undated, unclear] = ["", "", ""].map((cell) => ({ lines: 0, cell }));
  const lose = (to: typeof other, cell: string) => {
    to.lines += 1;
    to.cell ||= cell;
  };
  /** "32,4" in a log with commas between its cells, or the line with a cell too many. */
  let halved: string | null = null;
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
  /** The date comes from above the table, and no reading has gone by it yet. */
  let fresh = false;
  let run = 0;
  const goBy = (day: RawDate | null, bad: string | null = null) => {
    [date, badDate] = [day, bad];
    run += 1;
  };

  for (const part of parts) {
    const { across, measure } = part;
    const layout = layoutOf(part, asked);
    const { byDay, data, whole, heads, clockAt, heat, dateAt, figuresAt, nameOf, over, zoneAt } = layout;
    const isOther = isOtherMeasure(measure);
    if (heat >= 0 && !isOther) {
      column = nameOf(heat);
      others = layout.others.map((i) => ({ at: i, name: nameOf(i) }));
    }
    const title = byDay ? null : across?.dates.find((d) => d !== null);
    if (title) goBy(title);

    for (const line of part.lines) {
      const { cells, dates, times, figures } = line;
      const bare = count(figures) === 0;
      const at = times[clockAt] ? clockAt
        : dates[dateAt] && times[dateAt] ? dateAt
        : plainTime(cells[clockAt]) ? clockAt
        : times.findIndex((t, i) => t !== null && !NOT_CLOCK.test(heads?.[i] ?? ""));
      const time = times[at] ?? (at === clockAt ? plainTime(cells[at]) : null);

      // The date: its own, or the one above when its cell is empty or not there.
      const day = cells[dateAt] ?? "";
      const written = !bare || (data.length > 0 && isDate(day));
      const own = written ? (dates[at] ?? dates[dateAt] ?? takeDate(day, true)[0]) : null;
      const inTable = () => data.length > 0 && (!!own || (!!time && beside(takeDate(cells[at])[1]) === ""));
      const odd = own ? undefined
        : dateAt >= 0 && (!bare || (inTable() && /\d/.test(untimed(day)))) ? [day].find(saysMore)
        : cells.find((c, i) => !dates[i] && likeDate(c));
      if (own) goBy(own);
      else if (odd) goBy(null, odd);
      else if (bare && count(dates)) {
        const above = dayOver(line, textOf(cells) === textOf(rows[0]));
        if (above && above.sure > +fresh) goBy(above.date);
        else if (above && !fresh && above.date.text !== (date as RawDate | null)?.text) goBy(null, textOf(cells));
        fresh = date !== null;
      }
      // A remark, a title or a foot line is no lost reading.
      const skip = () => (inTable() || typeof figures[heat] === "number") && skipped.push(textOf(cells));
      // Between spaces nobody can tell which cell is blank.
      const isShort = cells.length < layout.width || (layout.width > 0 && times[dateAt] && !dates[dateAt]);
      if (bare || (by === null && isShort)) {
        if (!bare || count(times)) skip();
        continue;
      }

      const filled = [...figures.keys()].filter((i) => figures[i] !== null);
      // Between spaces, a line without its date has its only figure one cell sooner.
      const choice = heat < 0 ? filled.filter((i) => figuresAt.has(i))
        : by === null && filled.length === 1 ? filled : [heat];
      const label = heat >= 0 ? undefined : cells.slice(0, choice[0]).find(
        (c, i) => figures[i] === null && !dates[i] && !times[i] && (saysWbgt(c) || isOtherMeasure(c)),
      );
      const heading = across ? whole : choice.length === 1 ? over(choice[0]) : "";
      const name = isOther ? measure : (label ?? (saysWbgt(measure) && !isNoReading(heading) ? measure : heading));
      const named = saysWbgt(cells[choice[0]] ?? "") ? "WBGT" : (label ?? "");
      if (saysWbgt(named) && !isOtherMeasure(named)) labelled = true;
      if (isOther || (heat < 0 && (across || label ? isOtherMeasure(name) : isNoReading(name)))) {
        lose(other, name);
        skip();
        continue;
      }
      if (!across && choice.length > 1) lose(unclear, textOf(cells));
      if (by === ",") halved ??= tooMany(cells, heads);

      let ready = false;
      const before = found.length;
      const first = figures.findIndex((f, i) => f !== null && across?.times[i]);
      if (across) run += 1; // the next row may be the same hours at another place
      for (const i of across ? figures.keys() : [choice[0]]) {
        const value = figures[i] ?? (i === heat ? figureIn(cells[i] ?? "") : null);
        const clock = across && !byDay ? across.times[i] : time;
        if (value === null || !clock) continue;
        ready = true;
        // Each date across the top goes for the whole column under it.
        const on = byDay ? across!.dates[i] : date;
        if (!on) continue;
        const unit = /\d\s*°?\s*([cf])\b/i.exec(cells[i])?.[1].toLowerCase();
        found.push({
          date: on, run: byDay ? -1 - i : run, carried: byDay || !own || (!!across && i !== first),
          place: cells[layout.placeAt] ?? "", minute: clock.minute, marked: clock.marked, value,
          zone: clock.zone ?? zoneAt(byDay || !across ? at : i) ?? zoneAt(dateAt) ?? titleZone,
          f: unit ? unit === "f" : saysF(heat >= 0 ? over(heat) : across ? whole : name) || null,
        });
      }
      if (ready) lines += 1;
      if (ready && !date && badDate !== null && !byDay) lose(undated, badDate);
      if (found.length === before) {
        skip();
        continue;
      }
      fresh = false;
      if (heat < 0 && !across && !named && !saysWbgt(name) && (part.sure || name)) vague ??= name;
    }
  }
  if (other.lines > found.length / 10 && !labelled) fail(
    `The figures are marked ${quote(other.cell)}. This check needs the WBGT that a heat meter shows. ` +
    "Copy the column that has it, with its heading.",
  );
  if (halved) fail(
    (/^\d+,\d+$/.test(halved) ? `“${halved}” could be one figure or two, because commas also stand between the cells. `
      : `The line ${quote(halved)} has more cells than there are headings. `) +
    "Copy the cells from the spreadsheet and paste them here, or save the file with semicolons.",
  );
  if (undated.lines > lines * MOST_LOST) {
    const cell = quote(undated.cell, 40);
    fail(
      (undated.lines === 1 ? `We could not read the date ${cell}. `
        : `We could not read the dates of ${undated.lines} lines, such as ${cell}. `) +
      (/##/.test(cell) ? "Make the column of dates wider in the spreadsheet, then copy the cells again."
        : "Write each date with its day, month and year, such as 14/07/2025, and paste the log again."),
    );
  }
  if (unclear.lines > found.length / 10) fail(
    `There is more than one column of figures, and no heading that says WBGT: ${quote(unclear.cell)}. ` +
    "Copy the headings as well, or only the date, the time and the WBGT.",
  );
  if (!found.length) {
    const holds = ({ dates, times, figures }: Line) => [dates, times, figures].filter(count).length;
    const best = rows.find((r) => holds(lineOf(r)) > 1) ?? rows.find((r) => /\d/.test(r.join("")));
    fail(
      "We found no readings. Each line needs a date, a time and a WBGT figure, such as 14/07/2025, 13:00, 31.4." +
      (best ? ` We could not use ${quote(textOf(best))}.` : ""),
    );
  }
  return { found, skipped, column, others, vague, rows, undated: undated.lines ? undated : null };
}

function make(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${two(month)}-${two(day)}` : null;
}

/** The day that a date means. `near` is a date with a year close to it in the log, for one without. */
function iso(date: RawDate, order: Order, near?: RawDate): string | null {
  const { kind, a, b, year, short } = date;
  if (order === "year" && kind !== "fixed") return short ? make(2000 + a, b, year! - 2000) : null;
  const [day, month] = kind === "numbers" && order === "month" ? [b, a] : [a, b];
  if (year !== null) return make(year, month, day);
  const beside = near && iso(near, order);
  const now = new Date();
  // Without any year it is the last time that this day came round.
  if (!beside) return make(now.getFullYear() - +(Date.UTC(now.getFullYear(), month - 1, day) > +now), month, day);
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

/** One day by a twelve-hour clock in minutes, in the order it went, or null when it goes round more than once. */
function unwound(times: number[]): number[] | null {
  const dial = times.map((t) => t % 720);
  const falls = [...dial.keys()].filter((k) => k > 0 && dial[k] < dial[k - 1]);
  if (falls.length > 1 || (falls.length && times[0] >= 720)) return null;
  const from = falls[0] ?? (times[0] >= 720 ? 0 : dial.length);
  return dial.map((t, k) => (k < from ? t : t + 720));
}

const isSmall = (minute: number) => minute >= 60 && minute < 360;

/** The times of a day without AM and PM, with an afternoon. `all`: also where they look like a morning. */
function afternoonOf(times: number[], datesFall: boolean, all: boolean): number[] {
  const turned = [...times].reverse();
  // Newest first takes the hand of the clock a much shorter way round. Two times alone do not tell.
  const way = (run: number[]) => run.reduce((sum, t, k) => sum + (k && (t - run[k - 1] + 720) % 720), 0);
  const back = times.length > 2 ? way(turned) * 2 <= way(times) : datesFall;
  const run = back ? turned : times;
  const read = unwound(run);
  const from = read?.findIndex((t, k) => t !== run[k]) ?? -1;
  const [start, last] = [run[Math.max(from, 0)], run[run.length - 1]];
  // 5:00, 6:00, 7:00 run into the morning, and so does all that comes before a noon.
  const into = start >= 240 && last >= (from < 0 && start >= 300 ? 360 : 420);
  const early = !all && (into || (from < 0 && last >= 540));
  const late = run.map((t) => (isSmall(t) ? t + 720 : t));
  const out = read && early ? run : read && from >= 0 && isSmall(start) ? read : late;
  return back ? [...out].reverse() : out;
}

/** How many days after its written date each time of a run belongs. */
function daysOn(times: number[], carried: boolean, datesFall: boolean): number[] {
  const back = isBackwards(times, datesFall);
  const run = back ? [...times].reverse() : times;
  const nightfall = (t: number, k: number) => k > 0 && run[k - 1] >= 1080 && t < 720;
  let days: number[];
  if (carried) {
    const steps = run.map((t, k) => t - (run[k - 1] ?? t));
    const isForwards = steps.filter((s) => s > 0).length > steps.filter((s) => s < 0 && s > -240).length;
    let day = 0;
    days = run.map((t, k) => (day += nightfall(t, k) || (isForwards && steps[k] <= -240) ? 1 : 0));
    if (back) days = days.map((d) => d - day);
  } else {
    // The day on which a night shift began stands on all its lines.
    const night = run[0] >= 720 && run.some(nightfall);
    days = run.map((t) => (night && t < 720 ? 1 : 0));
  }
  return back ? days.reverse() : days;
}

function grouped<K, T>(list: T[], key: (item: T) => K): T[][] {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const group = groups.get(key(item)) ?? [];
    if (group.push(item) === 1) groups.set(key(item), group);
  }
  return [...groups.values()];
}

/** Reads a log that someone pasted or dropped. Throws an Error that says what is missing. */
export function readLog(text: string, { order: asked, column: at, asWritten, ahead }: ReadAs = {}): MeterLog {
  const { found, skipped, column, others, vague, undated, rows } = gather(text, at);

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

  let read = found.flatMap((r) => {
    const on = isoOf.get(r.date);
    const said = `${r.date.text} ${hhmm(r.minute)} ${r.value}`;
    if (!on) skipped.push(said);
    return on ? [{ ...r, on, said }] : [];
  });
  const datesFall = read.length > 0 && read[0].on > read[read.length - 1].on;

  // AM and PM: on every time, on none, or on some of a clock that runs to 24.
  const bare = read.filter((r) => !r.marked);
  const to24 = bare.some((r) => r.minute >= 780 || r.minute < 60);
  let noHalves: MeterLog["noHalves"] = null;
  if (!to24 && bare.length < read.length) {
    const unsure = bare.filter((r) => r.minute < 720);
    if (unsure.length > read.length * MOST_LOST) fail(
      `Some times say AM or PM and others do not, such as “${hhmm(unsure[0].minute)}”. ` +
      "Write AM or PM at each of them, and paste the log again.",
    );
    skipped.push(...unsure.map((r) => r.said));
    read = read.filter((r) => r.marked || r.minute >= 720);
  } else if (!to24 && bare.length) {
    if (rows.some((row) => row.some((c) => NIGHT.test(c)))) fail(
      `This is the log of a night shift, and its times do not say AM or PM, such as “${short(bare[0].minute)}”. ` +
      "Write the evening as 19:00 or as 7:00 PM, and paste the log again.",
    );
    const days = grouped(read, (r) => r.on);
    const turned = (all: boolean) => days.flatMap((day) => {
      const to = afternoonOf(day.map((r) => r.minute), datesFall, all);
      return day.map((r, k) => ({ r, to: to[k] })).filter((x) => x.to !== x.r.minute);
    });
    let later = turned(false);
    if (asWritten === false && !later.length) later = turned(true);
    const small = later[0]?.r ?? read.find((r) => isSmall(r.minute));
    if (small) {
      const stay = asWritten ?? !later.length;
      noHalves = { asWritten: stay, time: short(small.minute), afternoon: hhmm(small.minute + 720) };
      if (!stay) later.forEach(({ r, to }) => (r.minute = to));
    }
  }

  // A date that stands for the lines below it ends at midnight, and so does that of a night shift.
  let midnight: MeterLog["midnight"] = null;
  const below = new Set(read.filter((r) => r.carried).map((r) => r.run));
  for (const group of grouped(read, (r) => (below.has(r.run) ? r.run : r.on))) {
    const daysIn = (part: Raw[]) => daysOn(part.map((r) => r.minute), below.has(part[0].run), datesFall);
    const places = grouped(group, (r) => r.place);
    // The times also go back where the same day at the next place begins.
    const on = places.length > 1 && !places.some((part) => daysIn(part).some(Boolean)) ? [] : daysIn(group);
    group.forEach((r, k) => {
      if (!on[k]) return;
      r.on = dayAfter(r.on, on[k]);
      midnight ??= { time: hhmm(r.minute), date: r.on };
    });
  }

  let moved: MeterLog["moved"] = null;
  for (const r of read) {
    if (r.zone === null || ahead === undefined || r.zone === ahead) continue;
    if (ahead === null) fail(
      `The times are marked ${zoneName(r.zone)}, and we do not know the clock of a site in another country. ` +
      "Change them to the site’s own time, without that mark, and paste the log again.",
    );
    const minute = r.minute + ahead - r.zone;
    const from = hhmm(r.minute);
    r.on = dayAfter(r.on, Math.floor(minute / 1440));
    r.minute = (minute + 1440) % 1440;
    moved ??= { zone: zoneName(r.zone), from, to: hhmm(r.minute) };
  }

  const unmarked = read.filter((r) => r.f === null).map((r) => r.value).sort((a, b) => a - b);
  const mostF = unmarked[Math.floor(unmarked.length / 2)] >= SURELY_F;
  const used: (Point & { at: string; value: number; said: string })[] = [];
  for (const { on: date, minute, said, value, f } of read) {
    const c = f ?? mostF ? ((value - 32) * 5) / 9 : value;
    if (c < 5 || c > 50) skipped.push(said);
    else used.push({ at: `${date} ${hhmm(minute)}`, date, minute, c, value, said });
  }
  if (!used.length) {
    fail(`None of these figures can be a WBGT reading, as in ${quote(skipped[0])}. Check which columns you copied.`);
  }
  const minutes = grouped(used, (u) => u.at).sort(([a], [b]) => (a.at < b.at ? -1 : 1));
  // Two figures for one time cannot both be the reading. By a clock read as it stands, 6:00 may come twice a day.
  const ends = (same: typeof used) =>
    same.reduce(([low, high], u) => [u.c < low.c ? u : low, u.c > high.c ? u : high], [same[0], same[0]]);
  const isClear = (same: typeof used) => asWritten || ends(same)[1].c - ends(same)[0].c < 0.99;
  const [clear, apart] = [minutes.filter(isClear), minutes.filter((same) => !isClear(same))];
  if (apart.length > minutes.length / 10) {
    const [low, high] = ends(apart[0]);
    fail(
      `The log has more than one figure for the same time: ${low.value} and ${high.value} on ` +
      `${longDate(low.date)} at ${hhmm(low.minute)}. ` +
      "Paste the readings of one meter at a time, without other measures.",
    );
  }
  skipped.push(...apart.flat().map((u) => u.said));
  // A meter that writes every minute: by the half hour, as the comparison does.
  const step = clear.length > MOST_READINGS ? 30 : 1;
  const all = grouped(clear.flat(), (u) => `${u.date} ${Math.floor(u.minute / step)}`);
  const end = Date.parse(all[all.length - 1][0].date);
  const kept = all.filter(([u]) => end - Date.parse(u.date) < MOST_DAYS * DAY).slice(-MOST_READINGS);
  const days = grouped(kept, ([u]) => u.date).map((slots): LogDay => ({
    date: slots[0][0].date,
    readings: slots.map((slot) => [
      Math.floor(slot[0].minute / step) * step, cents(slot.reduce((sum, u) => sum + u.c, 0) / slot.length),
    ]),
  }));
  const shown = kept.flat();
  const point = ({ date, minute, c }: Point): Point => ({ date, minute, c: cents(c) });
  const filled = written.find((d) => near.has(d) && isoOf.get(d));
  return {
    days,
    readings: shown.length,
    first: point(shown[0]),
    last: point(shown[shown.length - 1]),
    highest: point(shown.reduce((a, b) => (b.c > a.c ? b : a))),
    order: turns.length ? use : null,
    orders: turns,
    example: distinct.find((d) => turns.some((o) => iso(d, o, near.get(d)) !== isoOf.get(d)))?.text ?? null,
    guessedYear: written.some((d) => d.year === null && !near.has(d)),
    filledYear: filled ? { text: filled.text, date: isoOf.get(filled)! } : null,
    fahrenheit: read.some((r) => r.f ?? mostF),
    column, others, vague, noHalves, midnight, moved, skipped, undated,
    cut: kept.length < all.length,
  };
}
