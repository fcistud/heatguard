/** What the live board remembers in this browser for each site: a reading, hours changed for one day, and so on. */
import { useCallback, useEffect, useState } from "react";
import type { MeterReading, TodayHours } from "../types";
import { DAY, localTime } from "./board";
import type { SiteForm } from "./question";

export interface BoardMemory {
  /** The site and the place all this belongs to. Another place has other weather, and starts afresh. */
  scope: string;
  hours: { date: string; tz: string; today: TodayHours } | null;
  /** The shift was ended by hand. */
  ended: { date: string; at_min: number } | null;
  reading: MeterReading | null;
  /** When that was, by the clock at the site. */
  read_at: string | null;
  /** The site takes a meter reading every hour, and the board says when one is due. */
  hourly: boolean;
  /** When new arrivals began work today: a new forecast must not hand them a second share. */
  arrivals: { date: string; from_min: number } | null;
  /** The one task this screen shows, or null for all of them. */
  task: string | null;
  /** Somebody is ill from the heat: when that began, by this device's clock. */
  ill: number | null;
}

const KEY = "heatguard-boards";
const MOST = 8;

export const placeOf = (form: SiteForm) => form.key || `${form.lat},${form.lon},${form.country}`;
export const scopeOf = (form: SiteForm) => `${form.id} ${placeOf(form)}`.trim();

const empty = (scope: string): BoardMemory => ({
  scope, hours: null, ended: null, reading: null, read_at: null, hourly: false, arrivals: null, task: null, ill: null,
});

function all(): BoardMemory[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]") as BoardMemory[];
    return Array.isArray(saved) ? saved.filter((m) => typeof m?.scope === "string") : [];
  } catch {
    return [];
  }
}

export const recall = (scope: string): BoardMemory => ({ ...empty(scope), ...all().find((m) => m.scope === scope) });

/** Changes only what is given: another window on the same site may have changed the rest. */
export function remember(scope: string, change: Partial<BoardMemory>): void {
  try {
    const others = all().filter((m) => m.scope !== scope);
    localStorage.setItem(KEY, JSON.stringify([...others, { ...recall(scope), ...change }].slice(-MOST)));
  } catch {
    /* private browsing: it lasts as long as the page is open */
  }
}

/** The memory of one site, shared by every window of this browser. */
export function useMemory(scope: string): [BoardMemory, (change: Partial<BoardMemory>) => void] {
  const [memory, setMemory] = useState<BoardMemory>(() => recall(scope));
  if (memory.scope !== scope) setMemory(recall(scope));
  const save = useCallback((change: Partial<BoardMemory>) => {
    remember(scope, change);
    setMemory((m) => ({ ...m, ...change }));
  }, [scope]);
  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === KEY) setMemory(recall(scope));
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [scope]);
  return [memory, save];
}

/** The hours to run by, if they were changed for today, or for last night's shift while it is still on. */
export function hoursNow({ hours }: Pick<BoardMemory, "hours">, at: number): TodayHours | null {
  if (!hours) return null;
  const { date, minute } = localTime(hours.tz, at);
  if (date === hours.date) return hours.today;
  const nextDay = Date.parse(date) - Date.parse(hours.date) === 864e5;
  return nextDay && minute < hours.today.end_min - DAY ? hours.today : null;
}

/** A reading says little after six hours. */
export function readingNow({ reading }: Pick<BoardMemory, "reading">, at: number): MeterReading | null {
  return reading && at - Date.parse(reading.at) < 6 * 3600e3 ? reading : null;
}
