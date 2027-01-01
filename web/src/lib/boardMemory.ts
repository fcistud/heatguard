/** What the live board remembers in this browser for each site: a reading, hours changed for one day, and so on. */
import { useCallback, useEffect, useState } from "react";
import type { MeterReading, TodayHours } from "../types";
import { DAY, localTime } from "./board";
import type { SiteForm } from "./question";
import { keepFor, loadFor } from "./scoped";

export interface BoardMemory {
  /** The site and the place all this belongs to. Another place has other weather, and starts afresh. */
  scope: string;
  hours: { date: string; tz: string; today: TodayHours } | null;
  /** The shift was ended by hand. */
  ended: { date: string; at_min: number } | null;
  reading: MeterReading | null;
  /** When that was, by the clock at the site. */
  read_at: string | null;
  /** It was taken without a connection, so the server has yet to work it in. */
  waits: boolean;
  /** When new arrivals began work today: a new forecast must not hand them a second share. */
  arrivals: { date: string; from_min: number } | null;
  /** Somebody is ill from the heat: when that began, by this device's clock. */
  ill: number | null;
}

const KEY = "heatguard-boards";
const PICKED = "heatguard-task";

export const placeOf = (form: SiteForm) => form.key || `${form.lat},${form.lon},${form.country}`;
export const scopeOf = (form: SiteForm) => `${form.id} ${placeOf(form)}`.trim();

const empty = (scope: string): BoardMemory => ({
  scope, hours: null, ended: null, reading: null, read_at: null, waits: false, arrivals: null, ill: null,
});

export const recall = (scope: string): BoardMemory => ({ ...empty(scope), ...loadFor<BoardMemory>(KEY, scope) });

/** Changes only what is given: another window on the same site may have changed the rest. */
const keep = (scope: string, change: Partial<BoardMemory>): void => keepFor(KEY, { ...recall(scope), ...change });

/** The same from another page of this window. The board may be running behind it. */
export function remember(scope: string, change: Partial<BoardMemory>): void {
  keep(scope, change);
  window.dispatchEvent(new CustomEvent<Partial<BoardMemory>>(KEY, { detail: { ...change, scope } }));
}

/** The memory of one site, shared by every window of this browser. */
export function useMemory(scope: string): [BoardMemory, (change: Partial<BoardMemory>) => void] {
  const [memory, setMemory] = useState<BoardMemory>(() => recall(scope));
  if (memory.scope !== scope) setMemory(recall(scope));
  const save = useCallback((change: Partial<BoardMemory>) => {
    keep(scope, change);
    setMemory((m) => (m.scope === scope ? { ...m, ...change } : m)); // another site may have been opened since
  }, [scope]);
  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === KEY) setMemory(recall(scope));
    };
    const told = (e: Event) => {
      const { detail } = e as CustomEvent<Partial<BoardMemory>>;
      if (detail.scope === scope) setMemory((m) => ({ ...m, ...detail }));
    };
    window.addEventListener("storage", changed);
    window.addEventListener(KEY, told);
    return () => {
      window.removeEventListener("storage", changed);
      window.removeEventListener(KEY, told);
    };
  }, [scope]);
  return [memory, save];
}

/** The one task this window shows, or null for all of them. Another window on the same site may show another. */
export function usePicked(scope: string): [string | null, (task: string | null) => void] {
  const load = () => loadFor<{ scope: string; task: string | null }>(PICKED, scope, "sessionStorage") ?? { scope, task: null };
  const [picked, setPicked] = useState(load);
  if (picked.scope !== scope) setPicked(load);
  const pick = useCallback((task: string | null) => {
    keepFor(PICKED, { scope, task }, "sessionStorage");
    setPicked({ scope, task });
  }, [scope]);
  return [picked.task, pick];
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
