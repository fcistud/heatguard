import type { TimeBlock } from "../types";

/** Minutes after midnight to "04:30". Past 1440 wraps to the next morning. */
export function hhmm(min: number): string {
  const h = Math.floor(min / 60) % 24;
  return `${String(h).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

export function span({ start_min, end_min }: TimeBlock): string {
  return `${hhmm(start_min)}–${hhmm(end_min)}`;
}

/** "16–18", for a bar too short for "16:00–18:00". Nothing when it starts or ends on the half hour. */
export function wholeHours(b: TimeBlock): string {
  return b.start_min % 60 || b.end_min % 60 ? "" : `${hhmm(b.start_min).slice(0, 2)}–${hhmm(b.end_min).slice(0, 2)}`;
}

/** "04:00–09:00 and 16:00–18:00" */
export function spans(blocks: TimeBlock[]): string {
  return blocks.map(span).join(" and ");
}

/** Half-hour choices for a select. */
export function halfHours(from: number, to: number): { value: number; label: string }[] {
  const out = [];
  for (let m = from; m <= to; m += 30) {
    out.push({ value: m, label: m > 1440 ? `${hhmm(m)} next day` : m === 1440 ? "24:00" : hhmm(m) });
  }
  return out;
}

/** This device's date: "2026-06-21". */
export function dateToday(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

const asDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);

/** "Sun 21 Jun" */
export function dayLabel(iso: string): string {
  return asDate(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

/** "Sunday 21 June" */
export function longDay(iso: string): string {
  return asDate(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

/** "21 to 24 June 2026", or "30 June to 3 July 2026" */
export function dayRange(from: string, to: string): string {
  const [a, b] = [from, to].map(longDate);
  if (a === b) return a;
  const [day, month, year] = a.split(" ");
  const [, otherMonth, otherYear] = b.split(" ");
  if (year !== otherYear) return `${a} to ${b}`;
  return month === otherMonth ? `${day} to ${b}` : `${day} ${month} to ${b}`;
}

/** "21 June 2026" */
export function longDate(iso: string): string {
  return asDate(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/** "21 June" */
export function shortDate(iso: string): string {
  return asDate(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}

export function daysBetween(from: string, to: string): number {
  return Math.round((asDate(to).getTime() - asDate(from).getTime()) / 864e5);
}

/** "2025-07" to "July" */
export function monthLabel(month: string): string {
  return asDate(`${month}-01`).toLocaleDateString("en-GB", { month: "long" });
}

/** For a column of figures: 5 → "5.0 h" */
export function perDay(h: number): string {
  return `${h.toFixed(1)}\u00a0h`;
}

/** 1 → "1 hour", 2.5 → "2.5 hours" */
export function hours(h: number): string {
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}
