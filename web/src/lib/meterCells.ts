/** What one cell of a pasted heat-meter log says: a date, a time, a figure or a heading. */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Which part of a date like "25/07/14" comes first. */
export type Order = "day" | "month" | "year";

/** A date as written: its two parts in the order they stood in, and the year. */
export interface RawDate {
  text: string;
  /** "fixed": the year can only be the first part. "named": the month was a word, and `a` is the day. */
  kind: "fixed" | "named" | "numbers";
  a: number;
  b: number;
  /** Null when the log gives none. */
  year: number | null;
  /** The year had two digits, so it may be the day, with the year in front: "25/07/14". */
  short: boolean;
}

export interface Clock {
  minute: number;
  /** AM or PM stood beside it, or it is a full time stamp of a logger. */
  marked: boolean;
  /** Minutes ahead of UTC, when the time says so itself: "10:00Z", "13:00+03:00". */
  zone: number | null;
}

/** Ways to write a date with its year, and where its day, its month and its year stand. */
const FULL: [RegExp, RawDate["kind"], number, number, number][] = [
  [/(?:^|[^\d])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/, "fixed", 3, 2, 1],
  [/(?:^|[^\d])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/, "numbers", 1, 2, 3],
  // "25/7/4": a year has no single figure, so it can only be the first.
  [/(?:^|[^\d])(\d{2})[-/](\d{1,2})[-/](\d)(?!\d)/, "fixed", 3, 2, 1],
  // The last part is the hour, and no year, in "14 Jul 13:00" and "14 Jul 10 AM".
  [/(?:^|[^\d])(\d{1,2})(?:st|nd|rd|th)?[-/. ]*([a-z]{3,9})\.?[-/., ]*(\d{4}|\d{2})(?!\d|[:h]\d|\s*[ap]\.?m\b)/i,
    "named", 1, 2, 3],
  [/(?:^|[^a-z])([a-z]{3,9})\.?[- ](\d{1,2})(?:st|nd|rd|th)?,?[- ]+(\d{4})(?!\d)/i, "named", 2, 1, 3],
];
/** What a spreadsheet makes of "14/7". */
const NO_YEAR = /(?:^|[^\d])(\d{1,2})[-/. ]([a-z]{3,9})\b/i;
const NO_YEAR_NUMBERS = /^(?:[a-z]{3,9}[.,]? +)?(\d{1,2})([-/.])(\d{1,2})\.?(?=$|[\sT,])/i;

const monthNamed = (text: string) => MONTHS.indexOf(text.slice(0, 3).toLowerCase()) + 1;

/** The log with one way to write each thing: its digits, its degrees, and AM and PM in other languages. */
function plain(text: string): string {
  const same = text.replace(/(\d ?)(?:noon|nn)\b/gi, "$1 PM").replace(/(\d ?)midnight\b/gi, "$1 AM");
  if (!/[^\0-\x7f]/.test(same)) return same;
  return same
    .replace(/[\ufeff\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/(\d)٫(?=\d)/g, "$1.")
    .replace(/℃/g, "°C").replace(/℉/g, "°F").replace(/˚/g, "°")
    .replace(/(\d{4})\s?[年년]\s?(\d{1,2})\s?[月월]\s?(\d{1,2})\s?[日일]/g, "$1-$2-$3")
    .replace(/(?:下午|午後|晚上|오후) ?/g, "PM ").replace(/(?:上午|午前|早上|오전) ?/g, "AM ")
    .replace(/(^|[^\u0600-\u06ff])(?:قبل الظهر|(?:ال)?صباح[\u0600-\u06ff]*|ص(?![\u0600-\u06ff]))/g, "$1 AM")
    .replace(/(^|[^\u0600-\u06ff])(?:(?:بعد )?(?:ال)?(?:مساء|ظهر)[\u0600-\u06ff]*|م(?![\u0600-\u06ff]))/g, "$1 PM");
}

const HALF = "([ap])\\.?\\s?m\\b\\.?";
/** A time with AM or PM before it or behind it, and perhaps the end of its period: "PM 2:00", "1-2pm", "1300h". */
const CLOCK = new RegExp(
  `(?:^|[^\\d.,:])(?:\\b${HALF}\\W{0,2})?(\\d{1,2})(?:([:.h])?([0-5]\\d)(?!\\d)(?::\\d{2}(?:[.,]\\d+)?)?)?` +
  `(?:\\s*${HALF}|\\s?([ap])\\b|\\s*(h|hrs?|hours)\\b)?` +
  `(?:\\s*(?:[-–—~]|to)\\s*(\\d{1,2})(?:[:h]([0-5]\\d)(?::\\d{2})?(?:\\s*${HALF})?|(?:\\.?([0-5]\\d))?\\s*${HALF}))?`,
  "gi",
);

/** The first time in a cell. */
function clockIn(cell: string): { text: string; hour: number; minute: number; half: string } | null {
  if (/^[\d.,]*$/.test(cell)) return null;
  CLOCK.lastIndex = 0;
  for (let m = CLOCK.exec(cell); m; m = CLOCK.exec(cell)) {
    const [text, before, h, mark, min, behind, letter, hours, endHour, , endHalf, , lastHalf] = m;
    const colon = mark === ":" || mark?.toLowerCase() === "h";
    const end = (endHalf ?? lastHalf ?? "").toLowerCase();
    let half = (before ?? behind ?? (colon ? letter : undefined) ?? "").toLowerCase();
    if (colon || half || end || (hours && min && !mark)) {
      // "11-1pm" begins before noon, and "1-2pm" after it.
      if (!half && end) half = Number(h) % 12 <= Number(endHour) % 12 ? end : end === "p" ? "a" : "p";
      return { text, hour: Number(h), minute: Number(min ?? 0), half };
    }
    CLOCK.lastIndex = m.index + 1;
  }
  return null;
}

/** The cell without its times. */
export function untimed(cell: string): string {
  let rest = takeZone(cell)[1];
  for (let c = clockIn(rest); c; c = clockIn(rest)) rest = rest.replace(c.text, " ");
  return rest;
}

/** "Sun" alone may be where the meter stands. */
const WEEKDAY = /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|mon|tues?|wed|thu(?:rs?)?|fri|sat)\b\.?/i;
/** What a cell with a date says besides the date, its time and the day of the week. */
export const beside = (rest: string) =>
  (/[\p{L}\p{N}]/u.test(rest) ? untimed(rest).replace(WEEKDAY, "") : rest).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Something is written here besides a time: "########", "Tuesday". Marks for "the same" do not count. */
export const saysMore = (cell: string) =>
  /[\p{L}\p{N}#]/u.test(untimed(cell).replace(/^\W*(?:do|ditto|same)\W*$/i, ""));

/** Meant as a date, although it cannot be read: "########", "15/072025", "1 Agustus 2025", "Tuesday". */
export const likeDate = (cell: string) =>
  /#{3,}|\d{1,2}[-/.]\d{1,2}[-/.]?\d{3,}|\d{1,2}[-. ]+\p{L}{3,}[-., ]+20\d\d/u.test(untimed(cell)) ||
  (WEEKDAY.test(cell) && beside(cell) === "");

/** A date and no more, perhaps with its time. "1/4" is one, and "45/15" is not. */
export function isDate(cell: string): boolean {
  const [date, rest] = takeDate(cell, true);
  return !!date && beside(rest) === "" && Math.min(date.a, date.b) <= 12 && Math.max(date.a, date.b) <= 31;
}

type Taken = [RawDate | null, string];
/** The date in a cell, and the cell without it. In the column of dates, "15-07" and "15.07" are dates too. */
export function takeDate(cell: string, dates = false): Taken {
  const found = (m: RegExpExecArray, kind: RawDate["kind"], a: number, b: number, year: string): Taken => {
    const text = m[0].replace(/^[^\da-z]/i, "").trim();
    // A spreadsheet's day zero stands beside a time that has no date.
    if (year === "1899" || year === "1900") return [null, cell.replace(text, " ")];
    const full = year === "" ? null : year.length === 2 ? 2000 + Number(year) : Number(year);
    return [{ text, kind, a, b, year: full, short: year.length === 2 }, cell.replace(text, " ")];
  };
  // Most cells are a plain figure, a time or a word. A log can have a million of them.
  if (!dates && /^(?:\D*|\d+(?:[.:]\d+)?)$/.test(cell)) return [null, cell];
  for (const [pattern, kind, day, month, year] of FULL) {
    const m = pattern.exec(cell);
    const b = m && (kind === "named" ? monthNamed(m[month]) || null : Number(m[month]));
    if (m && b !== null) return found(m, kind, Number(m[day]), b, m[year]);
  }
  let m = NO_YEAR.exec(cell);
  let short = m && monthNamed(m[2]) ? found(m, "named", Number(m[1]), monthNamed(m[2]), "") : null;
  m = NO_YEAR_NUMBERS.exec(cell);
  if (m && (dates || m[2] === "/")) short = found(m, "numbers", Number(m[1]), Number(m[3]), "");
  // More figures beside it, as in "15 Jul 20255", and it is no date that we know.
  return short && !/\d/.test(untimed(short[1])) ? short : [null, cell];
}

const ZONE_NAME = /(^|[^a-z]|time|stamp)(?:utc|gmt|zulu)(?![a-z])\)?(?:\s?([+−-])(\d{1,2})(?::?([0-5]\d))?(?!\d))?/i;
/** A minus only counts behind a full time stamp: "12:00-13:00" is a period. */
const ZONE_BEHIND = /(:\d{2}(?:[.,]\d+)?)\s?(?:z(?![a-z])|(\+)(\d{1,2})(?::?([0-5]\d))?(?![\d:]))/i;
const ZONE_MINUS = /(T\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?)(-)(\d{2}):?([0-5]\d)$/i;

const ahead = (sign = "+", hours = "0", minutes = "0") =>
  (sign === "+" ? 1 : -1) * (Number(hours) * 60 + Number(minutes));

/** How far a time is ahead of UTC, if the cell says so, and the cell without it. */
function takeZone(cell: string): [number | null, string] {
  let m = ZONE_NAME.exec(cell);
  if (m) return [ahead(m[2], m[3], m[4]), cell.replace(m[0], `${m[1]} `)];
  m = ZONE_BEHIND.exec(cell) ?? ZONE_MINUS.exec(cell);
  return m ? [ahead(m[2], m[3], m[4]), cell.replace(m[0], `${m[1]} `)] : [null, cell];
}

/** The same in a heading or a title: "Time (UTC)", "Date Time, GMT+03:00", "Time (+04:00)". */
export function zoneOf(heading: string): number | null {
  const m = /\(z\)|(\+)(\d{1,2}):([0-5]\d)/i.exec(heading);
  return takeZone(heading)[0] ?? (m ? ahead(m[1], m[2], m[3]) : null);
}

/** "13:00", "1:00 PM", "T13:00:00Z", "1 pm", "12 noon", "1300h". */
export function takeTime(cell: string): Clock | null {
  const [zone, text] = takeZone(cell);
  const clock = clockIn(text);
  if (!clock) return null;
  let { hour } = clock;
  if (clock.half === "p" && hour < 12) hour += 12;
  if (clock.half === "a" && hour === 12) hour = 0;
  const marked = clock.half !== "" || zone !== null || /T\d/.test(text);
  return hour < 24 ? { minute: hour * 60 + clock.minute, marked, zone } : null;
}

/** A time under a heading that says so: "13", "13.00", "13.30" or "1330". */
export function plainTime(cell = ""): Clock | null {
  const m = /^(\d{1,2})(?:\.?([0-5]\d))?$/.exec(cell.trim());
  return m && Number(m[1]) < 24 ? { minute: Number(m[1]) * 60 + Number(m[2] ?? 0), marked: false, zone: null } : null;
}

/** A cell with AM or PM and no more, or A or P under a heading that says AM/PM. */
export function halfOf(cell: string, heading = ""): "AM" | "PM" | null {
  const m = /^\(?([ap])\.?\s?(m\.?)?\)?$/i.exec(cell);
  const isHalf = m && (m[2] || /\ba\.?\s?m?\.?\s*(?:\/|or|-|\|)?\s*p\.?\s?m?\b/i.test(heading));
  return !isHalf ? null : /p/i.test(m[1]) ? "PM" : "AM";
}

/** A heading that says AM or PM for all that is under it: "Time (pm)". */
export function halfOver(heading: string): "AM" | "PM" | null {
  const [am, pm] = [/\ba\.?m\b/i.test(heading), /\bp\.?m\b/i.test(heading)];
  return am === pm ? null : pm ? "PM" : "AM";
}

/** A figure that stands by itself in its cell, perhaps with its unit: "31.4", "31,4 °C", "88 F". */
export function figure(cell: string): number | null {
  const text = cell.trim().replace(/\s*(?:°|º|deg\.?)?\s*[cf]?$/i, "");
  return /^\d{1,3}(?:[.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : null;
}

/**
 * A reading among words: "Ravi: WBGT 28.4", "32.4 sunny". Without the word WBGT it comes first and is the only figure,
 * with a decimal or a degree sign: "12 men" and "bus leaves 12.30" are none.
 */
export function figureIn(text: string): number | null {
  const all = text.match(/\d+(?:[.,:]\d+)*/g) ?? [];
  const m = /(?:wbgt|tgbh|isbb)\D{0,15}(\d{1,3}(?:[.,]\d+)?)/i.exec(text) ??
    (all.length === 1 ? /^(?:[^:\d]*:)?[^\p{L}\d]*(\d{1,3}(?:[.,]\d+|(?= ?°)))/u.exec(text) : null);
  if (!m || isNoReading(m[0].slice(0, -m[1].length))) return null;
  const behind = text.slice(m.index + m[0].length);
  return /^(?:\d|\s*(?:%|l\b|lit|m\b|m\/s|km|kg))/i.test(behind) ? null : Number(m[1].replace(",", "."));
}

/** "WBGT_out" and "WBGTo" in separate words. A limit in brackets behind the name is only a note. */
const words = (heading: string) =>
  heading.toLowerCase().replace(/\([^)]*\d[^)]*\)/g, (note) => (LIMIT.test(note) ? " " : note))
    .replace(/wbgt/g, " wbgt ").replace(/[_()[\]/,:;-]+/g, " ").replace(/\s+/g, " ").trim();

const LIMIT = new RegExp(
  "limit|threshold|action|alarm|alert|warn|target|allow|permi|\\btlv|\\bt\\.l\\.v|\\brel\\b|ceiling|trigger|\\bstop|" +
  "set ?point|legal|exceed|criteri|standard|forecast|predict|offset|differ|\\bdiff\\b|deviation|\\bstd\\b",
);
const QUANTITY = new RegExp(
  "temp(?!orar|le)|^air\\b|^dry$|dry.?bulb|humid|heat ?index|globe|wet.?bulb|feels|apparent|dew ?point|\\butci\\b|" +
  "^(?:db|dbt|wb|wbt|nwb|bg|gt|tg|ta|tw|tnwb|hi|rh)(?: [°%cf].*)?$",
);
const THING = new RegExp(
  "%|wind|speed|pressure|solar|radiat|noise|dust|worker|people|persons|crew|staff|head ?count|water|pulse|heart|" +
  "duration|minutes|\\brest\\b|\\bbreak|batter|volt",
);

/** The heading is about WBGT, or about limits for it. */
export const saysWbgt = (heading: string) => /wbgt|w\.b\.g\.t|wet.?bulb.?globe|tgbh|\bisbb\b/i.test(heading);
/** A row or a column of this name holds another measure, or a limit. */
export const isOtherMeasure = (name: string) =>
  saysWbgt(name) ? LIMIT.test(words(name)) : QUANTITY.test(words(name));
/** The heading clearly names something that is no reading of WBGT. */
export const isNoReading = (heading: string) =>
  isOtherMeasure(heading) || LIMIT.test(words(heading)) || (!saysWbgt(heading) && THING.test(words(heading)));

/** Which of two WBGT columns to take: the lower. Outdoors first, then the average, and the least of a period last. */
export function rank(heading: string): number {
  const h = words(heading).replace(/\bin (?=°|deg|[cf]\b|celsius|fahrenheit)|\d+ ?min\w*/g, "");
  const shaded = /\b(?:no|without) (?:sun|solar)/.test(h);
  const outdoors = !shaded && /\bo(?:d|ut\w*)?\b|\bsun\b|\bext/.test(h);
  const indoors = shaded || /\bi(?:d|n|nt|ndoors?|nside|nternal)?\b|shade/.test(h);
  const part = /\bav(?:g|e|erage)?\b|average|\bmean\b|\btwa\b|weighted/.test(h) ? 0
    : /\bmin|\blow/.test(h) ? 3
    : /\bmax|peak|\bhigh/.test(h) ? 2
    : 1;
  return (outdoors ? 0 : indoors ? 8 : 4) + part;
}
/** The same column in °C and in °F. */
export const sameReading = (a: string, b: string) => {
  const name = (h: string) => words(h).replace(/°|\b(?:deg\w*|celsius|fahrenheit|[cf])\b|[. ]/g, "");
  return saysF(a) !== saysF(b) && name(a) === name(b);
};
export const saysF = (heading: string) =>
  /(?:°|º|\bdeg\w*\.?)\s*F\b|[([]F[)\]]|fahrenheit|(?:^|[^a-z])F$/i.test(heading);

// What a heading of times or dates may say besides: a unit in brackets, a zone, or AM and PM.
const bare = (heading: string) =>
  heading.replace(/_|\blocal\b/gi, " ").replace(/\s*(?:[([,:/-]|\b(?:utc|gmt|[ap]\.?m)\b).*$/i, "").trim();
const DAY_WORD = /^(?:dates?|day|dated|datum|dato|tarikh|tarih|tanggal|fecha|jour|hari|petsa|التاريخ|تاريخ|日期|날짜)$/i;
const TIME_WORD =
  /^(?:times?|hours?|hrs?|(?:uhr)?zeit|heure|h?ora|saat|masa|jam|waktu|pukul|oras|tijd|(?:ال)?وقت|الساعة|时间|時間|시간)$/i;
// Dates and times that are not those of a reading.
export const NOT_DAY = new RegExp(
  "calib|\\bcal\\b|\\bdue\\b|next|\\blast\\b|issue|print|sign|serial|\\bs ?/? ?n\\b|\\brev|version|check|approv|" +
  "valid|\\bform (?:no|num)|\\bend|stop|finish|export|upload|download|creat|expir|certif|deliver|purchas|" +
  "manufact|birth|contract|project|until",
  "i",
);
export const NOT_CLOCK = /elapsed|duration|\brest|break|shift|worked|interval|total|\brun\b|exposure|zone/i;

/** How well a heading names the day, or the time, of a reading: 2 for the word itself, 1 when it only contains it. */
export const namesDay = (h: string) =>
  DAY_WORD.test(bare(h)) ? 2 : /\bdate\b|time ?stamp/i.test(h.replace(/_/g, " ")) && !NOT_DAY.test(h) ? 1 : 0;
export const namesTime = (h: string) =>
  TIME_WORD.test(bare(h)) ? 2
    : !/\b(time|hour|hrs?)\b/i.test(h.replace(/_/g, " ")) || /\bdate\b/i.test(h) || saysWbgt(h) ? 0
    : NOT_CLOCK.test(h) ? 0 : /\bend|stop|finish/i.test(h) ? 0.5 : 1;

const SUMMARY =
  /^(?:[a-z]+ )?(?:av(?:g|e|erage)?|mean|(?:max|min)(?:imum)?|(?:sub)?total|sum|peak|highest)\b(?:\.? [a-z]+)?\W*$/i;
/** A row of averages or totals says so: "Average", "Daily max". */
export const isSummary = (cell: string) => SUMMARY.test(untimed(cell).replace(/^\W+/, ""));

/** Cells of each line, and what parts them. A cell in quotes may hold the separator. */
export function split(text: string): { rows: string[][]; by: string | null } {
  const lines = plain(text).split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");
  const count = (mark: string) => lines.filter((l) => l.includes(mark)).length;
  const most = Math.max(1, lines.length / 2);
  // "14.07.2026 12:00 32,6" has spaces between its cells, and its commas are decimal.
  const parted = lines.filter((l) => l.replace(/\s\d{1,3},\d{1,2}(?=\s|°|[cf]\b|$)/gi, "").includes(",")).length;
  const commas = count(",") >= most && parted * 2 > count(",");
  const by = ["\t", ";", "|"].find((mark) => count(mark) >= most) ?? (commas ? "," : null);
  // No separator at all: copied from a page or a message. Each figure at the end is a cell, and a wide margin a blank.
  if (!by) {
    const gap = /\s{2,}|\s+(?=(?:\d+(?:[.,]\d+)?(?:\s?°?[CF%])?(?:\s+|$))+$)/;
    return { rows: lines.map((l) => l.trimEnd().split(gap)), by };
  }
  // A separator between quotation marks is part of the cell. Marks around the separators themselves say "as above".
  const cells = (line: string) =>
    line.replace(/"([^"]*)"/g, (all, cell: string) => (cell.startsWith(by) ? all : cell.split(by).join("\uffff")))
      .split(by).map((cell) => cell.split("\uffff").join(by).trim());
  const line = (l: string) =>
    by === "|" ? l.trim().replace(/^\||\|$/g, "") : l.includes(by) ? l : l.replace(/ \| /g, by); // a title
  return { rows: lines.map((l) => cells(line(l))), by };
}
