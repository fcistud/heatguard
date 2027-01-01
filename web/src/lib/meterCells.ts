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
  /** AM or PM stood beside it. */
  marked: boolean;
  /** Minutes ahead of UTC, when the time says so itself: "10:00Z", "13:00+03:00". */
  zone: number | null;
}

const YEAR_FIRST = /(?:^|[^\d])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/;
const YEAR_LAST = /(?:^|[^\d])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/;
/** "25/7/4": a year has no single figure, so it can only be the first. */
const SHORT_FIRST = /(?:^|[^\d])(\d{2})[-/](\d{1,2})[-/](\d)(?!\d)/;
// The last part is the hour, and no year, in "14 Jul 13:00" and "14 Jul 10 AM".
const DAY_NAMED =
  /(?:^|[^\d])(\d{1,2})(?:st|nd|rd|th)?[-/. ]*([a-z]{3,9})\.?[-/., ]*(\d{4}|\d{2})(?!\d|[:h]\d|\s*[ap]\.?m\b)/i;
const MONTH_NAMED = /(?:^|[^a-z])([a-z]{3,9})\.?[- ](\d{1,2})(?:st|nd|rd|th)?,?[- ]+(\d{4})(?!\d)/i;
/** What a spreadsheet makes of "14/7". */
const NO_YEAR = /(?:^|[^\d])(\d{1,2})[-/. ]([a-z]{3,9})\b/i;
const NO_YEAR_NUMBERS = /^(?:[a-z]{3,9}[.,]? +)?(\d{1,2})([-/.])(\d{1,2})\.?(?=$|[\sT,])/i;

const monthNamed = (text: string) => MONTHS.indexOf(text.slice(0, 3).toLowerCase()) + 1;

/** AM and PM as an Arabic spreadsheet writes them, and noon and midnight by name. */
const plainHalves = (cell: string) =>
  cell.replace(/\bnoon\b|(^|[\s\d])م(?=\s|$)/i, "$1 PM").replace(/\bmidnight\b|(^|[\s\d])ص(?=\s|$)/i, "$1 AM");

/** The cell without its times. */
function untimed(cell: string): string {
  let rest = plainHalves(takeZone(cell)[1]);
  for (let m = timeIn(rest); m; m = timeIn(rest)) rest = rest.replace(m[0], " ");
  return rest;
}

/** Something is written here besides a time: "########", "Tuesday". Marks for "the same" do not count. */
export const saysMore = (cell: string) =>
  /[\p{L}\p{N}#]/u.test(untimed(cell).replace(/^\s*(do\.?|ditto|same)\s*$/i, ""));

/** Meant as a date, although it cannot be read: "########", "15/072025", "1 Agustus 2025". */
export const likeDate = (cell: string) =>
  /#{3,}|\d{1,2}[-/.]\d{1,2}[-/.]?\d{3,}|\d{1,2}[-. ]+\p{L}{3,}[-., ]+20\d\d/u.test(untimed(cell));

/** The date in a cell, and the cell without it. In the column of dates, "15-07" and "15.07" are dates too. */
export function takeDate(cell: string, dates = false): [RawDate | null, string] {
  const found = (m: RegExpExecArray, kind: RawDate["kind"], a: number, b: number, year: string): [RawDate, string] => {
    const text = m[0].replace(/^[^\da-z]/i, "").trim();
    const full = year === "" ? null : year.length === 2 ? 2000 + Number(year) : Number(year);
    return [{ text, kind, a, b, year: full, short: year.length === 2 }, cell.replace(text, " ")];
  };
  // Most cells are a plain figure, a time or a word. A log can have a million of them.
  if (!dates && /^(?:\D*|\d+(?:[.:]\d+)?)$/.test(cell)) return [null, cell];
  let m = YEAR_FIRST.exec(cell);
  if (m) return found(m, "fixed", Number(m[3]), Number(m[2]), m[1]);
  m = YEAR_LAST.exec(cell);
  if (m) return found(m, "numbers", Number(m[1]), Number(m[2]), m[3]);
  m = SHORT_FIRST.exec(cell);
  if (m) return found(m, "fixed", Number(m[3]), Number(m[2]), m[1]);
  m = DAY_NAMED.exec(cell);
  if (m && monthNamed(m[2])) return found(m, "named", Number(m[1]), monthNamed(m[2]), m[3]);
  m = MONTH_NAMED.exec(cell);
  if (m && monthNamed(m[1])) return found(m, "named", Number(m[2]), monthNamed(m[1]), m[3]);
  m = NO_YEAR.exec(cell);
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

const timeIn = (cell: string) =>
  /(?:^|[^\d.,:])(\d{1,2})[:h](\d{2})(?::\d{2}(?:[.,]\d+)?)?(?:\s*([ap])\.?\s?m\b\.?|([ap])\b)?/i.exec(cell) ??
  /(?:^|[^\d.,:])(\d{1,2})(?:\.([0-5]\d))?\s*([ap])\.?\s?m\b\.?/i.exec(cell) ??
  /(?:^|[^\d.,:])(\d{2})(\d{2})()\s*(?:h|hrs?|hours)\b/i.exec(cell);

/** "13:00", "1:00 PM", "T13:00:00Z", "1 pm", "12 noon", "1300h". */
export function takeTime(cell: string): Clock | null {
  const [zone, text] = takeZone(cell);
  const m = timeIn(plainHalves(text));
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] || 0);
  const half = (m[3] || m[4])?.toLowerCase();
  if (half === "p" && hour < 12) hour += 12;
  if (half === "a" && hour === 12) hour = 0;
  return hour < 24 && minute < 60 ? { minute: hour * 60 + minute, marked: !!half, zone } : null;
}

/** A time under a heading that says so: "13", "13.00", "13.30" or "1330". */
export function plainTime(cell = ""): Clock | null {
  const m = /^(\d{1,2})(?:\.?([0-5]\d))?$/.exec(cell.trim());
  return m && Number(m[1]) < 24 ? { minute: Number(m[1]) * 60 + Number(m[2] ?? 0), marked: false, zone: null } : null;
}

/** A cell with AM or PM and no more, or A or P under a heading that says AM/PM. */
export function halfOf(cell: string, heading = ""): "AM" | "PM" | null {
  const m = /^\(?([ap])\.?\s?(m\.?)?\)?$/i.exec(cell) ?? /^(?:(م)|ص)$/.exec(cell);
  if (!m || (/^[ap]$/i.test(cell) && !/\ba\.?\s?m?\.?\s*(?:\/|or|-|\|)?\s*p\.?\s?m?\b/i.test(heading))) return null;
  return /^[pم]$/i.test(m[1] ?? "") ? "PM" : "AM";
}

/** A figure that stands by itself in its cell, perhaps with its unit: "31.4", "31,4 °C", "88 F". */
export function figure(cell: string): number | null {
  const text = cell.trim().replace(/\s*(?:°|º|deg\.?)?\s*[cf]?$/i, "");
  return /^\d{1,3}(?:[.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : null;
}

/** "WBGT_out" and "WBGTo" in separate words. */
const words = (heading: string) =>
  heading.toLowerCase().replace(/wbgt/g, " wbgt ").replace(/[_()[\]/,:;-]+/g, " ").replace(/\s+/g, " ").trim();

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
/** A column of plain WBGT, or its average, needs no word about which one it is. */
export const isPlain = (heading: string) => [4, 5].includes(rank(heading));

/** Cells of each line, and whether commas part them. A cell in quotes may hold the separator. */
export function split(text: string): { rows: string[][]; commas: boolean } {
  const lines = text.replace(/[\ufeff\u200e\u200f]/g, "").split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");
  const count = (mark: string) => lines.filter((l) => l.includes(mark)).length;
  const most = Math.max(1, lines.length / 2);
  const by = count("\t") >= most ? "\t" : count(";") >= most ? ";" : count(",") >= most ? "," : null;
  // No separator at all: copied from a page or a message, with spaces between. Each figure at the end is a cell.
  if (!by) {
    const gap = /\s{2,}|\s+(?=(?:\d+(?:[.,]\d+)?(?:\s?°?[CF%])?(?:\s+|$))+$)/;
    return { rows: lines.map((l) => l.trim().split(gap)), commas: false };
  }
  const cells = (line: string) => {
    const out: string[] = [];
    let cell = "";
    let quoted = false;
    // One quotation mark alone is no pair: it says "as above".
    const pairs = line.split('"').length % 2 === 1;
    for (const c of line) {
      if (c === '"' && pairs) quoted = !quoted;
      else if (c === by && !quoted) {
        out.push(cell.trim());
        cell = "";
      } else cell += c;
    }
    return [...out, cell.trim()];
  };
  return { rows: lines.map(cells), commas: by === "," };
}
