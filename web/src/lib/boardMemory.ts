/** What the live board remembers in this browser: a reading, hours changed for one day, and how it is set up. */
import type { MeterReading, TodayHours } from "../types";
import { DAY, localTime } from "./board";
import type { SiteForm } from "./question";

export interface BoardMemory {
  /** The place all this belongs to. Another place has other weather, and starts afresh. */
  place: string;
  hours: { date: string; tz: string; today: TodayHours } | null;
  /** The shift was ended by hand. */
  ended: { date: string; at_min: number } | null;
  reading: MeterReading | null;
  /** When new arrivals began work today: a new forecast must not hand them a second share. */
  arrivals: { date: string; from_min: number } | null;
}

const KEY = "heatguard-board";

export const placeOf = (form: SiteForm) => form.key || `${form.lat},${form.lon},${form.country}`;

const empty = (form: SiteForm): BoardMemory => ({
  place: placeOf(form), hours: null, ended: null, reading: null, arrivals: null,
});

export function recall(form: SiteForm): BoardMemory {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as BoardMemory | null;
    return saved?.place === placeOf(form) ? { ...empty(form), ...saved } : empty(form);
  } catch {
    return empty(form);
  }
}

export function remember(memory: BoardMemory): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    /* private browsing: it lasts as long as the page is open */
  }
}

/** The hours to run by, if they were changed for today, or for last night's shift while it is still on. */
export function hoursNow({ hours }: BoardMemory, at: number): TodayHours | null {
  if (!hours) return null;
  const { date, minute } = localTime(hours.tz, at);
  if (date === hours.date) return hours.today;
  const nextDay = Date.parse(date) - Date.parse(hours.date) === 864e5;
  return nextDay && minute < hours.today.end_min - DAY ? hours.today : null;
}

/** A reading says little after three hours. */
export function readingNow({ reading }: BoardMemory, at: number): MeterReading | null {
  return reading && at - Date.parse(reading.at) < 3 * 3600e3 ? reading : null;
}
