import type { TimeBlock } from "../types";

/** Minutes after midnight to "04:30". Past 1440 wraps to the next morning. */
export function hhmm(min: number): string {
  const h = Math.floor(min / 60) % 24;
  return `${String(h).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

export function span({ start_min, end_min }: TimeBlock): string {
  return `${hhmm(start_min)}–${hhmm(end_min)}`;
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

const asDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);

/** "Sun 21 Jun" */
export function dayLabel(iso: string): string {
  return asDate(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

/** "21 June 2026" */
export function longDate(iso: string): string {
  return asDate(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/** "2025-07" to "July" */
export function monthLabel(month: string): string {
  return asDate(`${month}-01`).toLocaleDateString("en-GB", { month: "long" });
}

/** 1 → "1 hour", 2.5 → "2.5 hours" */
export function hours(h: number): string {
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}
