import type { LogDay } from "../types";

/** What a pasted or dropped heat-meter log says, and how we read it. */
export interface MeterLog {
  days: LogDay[];
  readings: number;
  from: string;
  to: string;
  /** "03/07/2025" can be two dates. This is the one we took; null when the log left no doubt. */
  order: "day" | "month" | null;
  /** A date from the log that shows the order: "03/07/2025". */
  example: string | null;
  fahrenheit: boolean;
  /** The dates were written without a year, and we took the latest that they fit. */
  guessedYear: boolean;
  /** The column that we took for the heat: "WBGT out". Null when the log has no headings. */
  column: string | null;
  /** Lines with nothing that we could use, apart from the headings. */
  skipped: string[];
  /** The log held more than can be compared at once, and only its latest readings were kept. */
  cut: boolean;
}

/** What the server takes at a time. */
export const MOST_READINGS = 4000;
const MOST_DAYS = 366;
/** Nobody works at this WBGT in °C, and a log in °F is never below it in hot weather. */
const SURELY_F = 46;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const two = (n: number) => String(n).padStart(2, "0");

/** A date as written: year and the two others in the order they stood in, or a month by name. */
interface RawDate {
  year: number;
  a: number;
  b: number;
  /** The order is known: the year came first, or the month was a word. */
  sure: boolean;
  guessed?: boolean;
  text: string;
}

const YEAR_FIRST = /(?:^|[^\d])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/;
const YEAR_LAST = /(?:^|[^\d])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/;
const DAY_NAMED = /(?:^|[^\d])(\d{1,2})(?:st|nd|rd|th)?[-/. ]*([a-z]{3,9})\.?[-/., ]*(\d{4}|\d{2})(?!\d)/i;
const MONTH_NAMED = /(?:^|[^a-z])([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? +(\d{4})(?!\d)/i;
/** What a spreadsheet makes of "14/7". */
const NO_YEAR = /(?:^|[^\d])(\d{1,2})[-/. ]([a-z]{3,9})\b/i;

const fullYear = (text: string) => (text.length === 2 ? 2000 + Number(text) : Number(text));
const monthNamed = (text: string) => MONTHS.indexOf(text.slice(0, 3).toLowerCase()) + 1;

/** The last time this day came round. */
function latestYear(day: number, month: number): number {
  const now = new Date();
  return now.getFullYear() - (Date.UTC(now.getFullYear(), month - 1, day) > now.getTime() ? 1 : 0);
}

/** The date in a cell, and the cell without it. `a` is the day and `b` the month when `sure`. */
function takeDate(cell: string): [RawDate | null, string] {
  const found = (match: RegExpExecArray, year: number, a: number, b: number, sure: boolean): [RawDate, string] => {
    const text = match[0].replace(/^[^\da-z]/i, "");
    return [{ year, a, b, sure, text }, cell.replace(text, " ")];
  };
  let m = YEAR_FIRST.exec(cell);
  if (m) return found(m, Number(m[1]), Number(m[3]), Number(m[2]), true);
  m = YEAR_LAST.exec(cell);
  if (m) return found(m, fullYear(m[3]), Number(m[1]), Number(m[2]), false);
  m = DAY_NAMED.exec(cell);
  if (m && monthNamed(m[2])) return found(m, fullYear(m[3]), Number(m[1]), monthNamed(m[2]), true);
  m = MONTH_NAMED.exec(cell);
  if (m && monthNamed(m[1])) return found(m, Number(m[3]), Number(m[2]), monthNamed(m[1]), true);
  m = NO_YEAR.exec(cell);
  if (m && monthNamed(m[2])) {
    const [date, rest] = found(m, latestYear(Number(m[1]), monthNamed(m[2])), Number(m[1]), monthNamed(m[2]), true);
    return [{ ...date, guessed: true }, rest];
  }
  return [null, cell];
}

/** Minutes after midnight: "13:00", "1:00 PM", "T13:00:00", "1 pm", "1300h". */
function takeTime(cell: string): number | null {
  const m =
    /(?:^|[^\d.,:])(\d{1,2})[:h](\d{2})(?::\d{2}(?:[.,]\d+)?)?(?:\s*([ap])\.?m\b)?/i.exec(cell) ??
    /(?:^|[^\d.,:])(\d{1,2})()\s*([ap])\.?m\b/i.exec(cell) ??
    /(?:^|[^\d.,:])(\d{2})(\d{2})()\s*(?:h|hrs?|hours)\b/i.exec(cell);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] || 0);
  const half = m[3]?.toLowerCase();
  if (half === "p" && hour < 12) hour += 12;
  if (half === "a" && hour === 12) hour = 0;
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

/** A time under a heading that says so: "13", "13.00" or "13.30". */
function plainTime(cell = ""): number | null {
  const m = /^(\d{1,2})(?:\.([0-5]\d))?$/.exec(cell.trim());
  return m && Number(m[1]) < 24 ? Number(m[1]) * 60 + Number(m[2] ?? 0) : null;
}

/** A figure that stands by itself in its cell, perhaps with its unit: "31.4", "31,4 °C", "88 F". */
function figure(cell: string, decimalComma: boolean): number | null {
  const text = cell.trim().replace(/\s*(?:°|º|deg\.?)?\s*[cf]?$/i, "");
  if (!/^\d{1,3}(?:[.,]\d+)?$/.test(text) || (!decimalComma && text.includes(","))) return null;
  return Number(text.replace(",", "."));
}

/** Cells of each line. A cell in quotes may hold the separator. */
function split(text: string): { rows: string[][]; decimalComma: boolean } {
  const lines = text.replace(/^\ufeff/, "").split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");
  const count = (mark: string) => lines.filter((l) => l.includes(mark)).length;
  const most = Math.max(1, lines.length / 2);
  const by = count("\t") >= most ? "\t" : count(";") >= most ? ";" : count(",") >= most ? "," : null;
  // No separator at all: copied from a page or a message, with spaces between.
  if (!by) return { rows: lines.map((l) => l.trim().split(/\s{2,}|\s+(?=\d+(?:[.,]\d+)?\s*(?:°?\s*[CF])?$)/)), decimalComma: true };
  const cells = (line: string) => {
    const out: string[] = [];
    let cell = "";
    let quoted = false;
    for (const c of line) {
      if (c === '"') quoted = !quoted;
      else if (c === by && !quoted) {
        out.push(cell.trim());
        cell = "";
      } else cell += c;
    }
    return [...out, cell.trim()];
  };
  return { rows: lines.map(cells), decimalComma: by !== "," };
}

/** Which heading is the heat: "WBGT out" before "WBGT in", and never a wet bulb or globe by itself. */
function heatColumn(head: string[]): number {
  const wbgt = head.map((h, i) => ({ i, h: h.toLowerCase() })).filter(({ h }) => /wbgt|w\.b\.g\.t|wet.?bulb globe/.test(h));
  const outside = wbgt.find(({ h }) => /out|sun|ext/.test(h)) ?? wbgt.find(({ h }) => !/\bin\b|indoor|inside|shade/.test(h));
  return (outside ?? wbgt[0])?.i ?? -1;
}

interface Raw {
  date: RawDate;
  minute: number;
  value: number;
}

/** Every reading in the log, with its date as written. */
function gather(text: string): { found: Raw[]; skipped: string[]; column: string | null; saysF: boolean } {
  const { rows, decimalComma } = split(text);
  const found: Raw[] = [];
  const skipped: string[] = [];
  let heat = -1;
  let clock = -1;
  let unclear = 0;
  let column: string | null = null;
  let saysF = false;
  /** Times across the top, or dates, for a log laid out as a grid. */
  let across: { minutes: (number | null)[]; dates: (RawDate | null)[] } | null = null;
  let date: RawDate | null = null;

  for (const row of rows) {
    const dated = row.map(takeDate);
    const minutes = dated.map(([d, rest]) => (d && !/[:hap]/i.test(rest) ? null : takeTime(rest)));
    const figures = dated.map(([d, rest], i) => (d || minutes[i] !== null ? null : figure(rest, decimalComma)));
    const dates = dated.map(([d]) => d);
    const count = (list: unknown[]) => list.filter((x) => x !== null).length;

    if (count(figures) === 0) {
      const [times, days] = [count(minutes), count(dates)];
      if (times >= 3 && days <= 1) {
        across = { minutes, dates: [] };
        date = dates.find((d) => d !== null) ?? date;
        continue;
      }
      if (days >= 2 && times === 0) {
        across = { minutes: [], dates };
        continue;
      }
      const headed = heatColumn(row);
      if (headed >= 0) {
        heat = headed;
        column = row[headed];
        across = null;
      }
      if (headed >= 0 || row.some((c) => /\b(date|day|time|hour)\b/i.test(c))) {
        clock = row.findIndex((c) => /\b(time|hour|hrs?)\b/i.test(c) && !/\bdate\b/i.test(c));
        saysF ||= /°\s*F|\(F\)|fahrenheit/i.test(headed >= 0 ? row[headed] : row.join(" "));
        continue;
      }
    }

    const own = dates.find((d) => d !== null);
    if (own) date = own;
    const before = found.length;
    if (across) {
      const minute = minutes.find((m) => m !== null);
      for (const [i, value] of figures.entries()) {
        const at = across.dates.length ? minute : across.minutes[i];
        const on = across.dates.length ? across.dates[i] : date;
        if (value !== null && at != null && on) found.push({ date: on, minute: at, value });
      }
    } else {
      const minute = minutes.find((m) => m !== null) ?? plainTime(row[clock]);
      const choice = figures.filter((f, i) => f !== null && i !== clock && !isCount(rows, i));
      if (heat < 0 && choice.length > 1) unclear += 1;
      const value = heat >= 0 ? (figures[heat] ?? null) : (choice[0] ?? null);
      // A date in the first row of a day often stands for the rows below it as well.
      if (date && minute !== null && value !== null) found.push({ date, minute, value });
    }
    if (found.length === before) skipped.push(row.join(" ").trim());
  }
  if (unclear > found.length / 10) {
    throw new Error(
      "There is more than one column of figures, and no heading that says WBGT. " +
      "Copy the headings as well, or only the date, the time and the WBGT.",
    );
  }
  return { found, skipped, column, saysF };
}

const counted = new WeakMap<string[][], Map<number, boolean>>();
/** A column of 1, 2, 3, … is a line number and no reading. */
function isCount(rows: string[][], i: number): boolean {
  const known = counted.get(rows) ?? new Map<number, boolean>();
  counted.set(rows, known);
  if (!known.has(i)) {
    const values = rows.map((r) => r[i]).filter((c) => /^\d+$/.test(c ?? "")).slice(0, 20).map(Number);
    known.set(i, values.length > 2 && values.every((v, k) => k === 0 || v === values[k - 1] + 1));
  }
  return known.get(i) ?? false;
}

function iso({ year, a, b, sure }: RawDate, order: "day" | "month"): string | null {
  const [day, month] = sure || order === "day" ? [a, b] : [b, a];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${two(month)}-${two(day)}` : null;
}

/** Days from the first date to the last, and how many dates there is no such day for. */
function spread(dates: RawDate[], order: "day" | "month") {
  const read = dates.map((d) => iso(d, order)).filter((d) => d !== null).sort();
  return {
    wrong: dates.length - read.length,
    days: read.length ? (Date.parse(read[read.length - 1]) - Date.parse(read[0])) / 86_400_000 : 0,
  };
}

/** Day first, unless the dates only make sense the other way round: 7/1, 7/2 and 7/3 are days in July. */
function orderOf(dates: RawDate[]): { order: "day" | "month"; sure: boolean } {
  const day = spread(dates, "day");
  const month = spread(dates, "month");
  if (day.wrong !== month.wrong) return { order: day.wrong < month.wrong ? "day" : "month", sure: true };
  return { order: month.days < day.days ? "month" : "day", sure: false };
}

/** Reads a log that someone pasted or dropped. Throws an Error that says what is missing. */
export function readLog(text: string, asked?: "day" | "month"): MeterLog {
  const { found, skipped, column, saysF } = gather(text);
  if (!found.length) {
    throw new Error("We found no readings. Each line needs a date, a time and a WBGT figure, such as 14/07/2025, 13:00, 31.4.");
  }
  const unsure = [...new Map(found.filter((r) => !r.date.sure).map((r) => [r.date.text, r.date])).values()];
  const { order, sure } = unsure.length ? orderOf(unsure) : { order: "day" as const, sure: true };
  const use = asked && !sure ? asked : order;

  const values = found.map((r) => r.value).sort((a, b) => a - b);
  const fahrenheit = saysF || values[Math.floor(values.length / 2)] >= SURELY_F;
  const read = new Map<string, number[]>();
  for (const r of found) {
    const date = iso(r.date, use);
    const c = fahrenheit ? ((r.value - 32) * 5) / 9 : r.value;
    if (!date || c < 5 || c > 50) {
      skipped.push(`${r.date.text} ${two(Math.floor(r.minute / 60))}:${two(r.minute % 60)} ${r.value}`);
      continue;
    }
    const key = `${date} ${String(r.minute).padStart(4, "0")}`;
    read.set(key, [...(read.get(key) ?? []), c]);
  }
  if (!read.size) throw new Error("None of these figures can be a WBGT reading. Check which columns you copied.");

  let all = [...read].sort(([a], [b]) => (a < b ? -1 : 1)).map(([at, c]) => ({ at, c }));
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
  const kept = all.filter(({ at }) => last - Date.parse(at.slice(0, 10)) < MOST_DAYS * 86_400_000).slice(-MOST_READINGS);
  const days = new Map<string, LogDay>();
  for (const { at, c } of kept) {
    const date = at.slice(0, 10);
    const day = days.get(date) ?? { date, readings: [] };
    day.readings.push([Number(at.slice(11)), Math.round((c.reduce((s, x) => s + x, 0) / c.length) * 100) / 100]);
    days.set(date, day);
  }
  return {
    days: [...days.values()],
    readings: found.length,
    from: kept[0].at.slice(0, 10),
    to: kept[kept.length - 1].at.slice(0, 10),
    order: unsure.length && !sure ? use : null,
    example: unsure.length && !sure ? (unsure.find((d) => d.a !== d.b) ?? unsure[0]).text : null,
    guessedYear: found.some((r) => r.date.guessed),
    fahrenheit,
    column,
    skipped,
    cut: kept.length < all.length,
  };
}
