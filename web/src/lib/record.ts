/** What the board showed and when everyone had stopped, for whoever answers for the day later. Kept in this browser. */

export interface Entry {
  /** At the site: "2026-06-21" and "10:02". */
  date: string;
  time: string;
  /** The site as it was called then. */
  site: string;
  /** The site itself. The oldest entries do not have it. */
  scope?: string;
  task: string;
  what: string;
  wbgt_c: number | null;
  /** Where the heat figure came from. */
  source: string;
}

export const RECORD_KEY = "heatguard-record";
/** A day with three tasks is about 150 entries, so this is some two months of them. */
const MOST = 10_000;

export function loadRecord(): Entry[] {
  try {
    const saved = JSON.parse(localStorage.getItem(RECORD_KEY) ?? "[]") as Entry[];
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveRecord(entries: Entry[]): void {
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(entries));
  } catch {
    /* private browsing: it lasts as long as the page is open */
  }
}

const when = (e: Pick<Entry, "date" | "time">) => `${e.date} ${e.time}`;

/** Whether an entry is about this site. Two sites can have the same name, and a site can be given another. */
export const isOf = (e: Entry, { scope, site }: Pick<Entry, "scope" | "site">) =>
  (e.scope === undefined || scope === undefined ? e.site === site : e.scope === scope);

/**
 * Adds an entry, unless the same one has been made `since` the signal began: a page that is reloaded shows it
 * again, and so does the board after a drink.
 */
export function added(entries: Entry[], entry: Entry, since: Pick<Entry, "date" | "time">): Entry[] {
  const known = entries.some(
    (e) => isOf(e, entry) && e.task === entry.task && e.what === entry.what && when(e) >= when(since),
  );
  return known ? entries : [...entries, entry].slice(-MOST);
}

const HEAD = ["Date", "Time", "Site", "Task", "Entry", "WBGT °C", "Heat figure from"];

/** One cell of a CSV file. A name that starts like a formula must not run as one in a spreadsheet. */
function cell(value: string | number | null): string {
  const text = value === null ? "" : String(value);
  const plain = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(plain) ? `"${plain.replaceAll('"', '""')}"` : plain;
}

export const csvOf = (rows: (string | number | null)[][]) => rows.map((r) => r.map(cell).join(",")).join("\r\n");

export const toCsv = (entries: Entry[]) =>
  csvOf([HEAD, ...entries.map((e) => [e.date, e.time, e.site, e.task, e.what, e.wbgt_c, e.source])]);

/** Hands the file to the browser. The mark in front tells a spreadsheet that it is not plain English text. */
export function download(name: string, csv: string): void {
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
