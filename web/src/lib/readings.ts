/** What a site's own meter has shown, kept in this browser so that the board can learn from it. */
import type { LiveResponse, PastReading } from "../types";
import { real } from "./clock";

export const READINGS_KEY = "heatguard-readings";
const KEEP_MS = 30 * 864e5;
const MOST = 200;

type Sites = Record<string, PastReading[]>;

function load(): Sites {
  try {
    const saved = JSON.parse(localStorage.getItem(READINGS_KEY) ?? "{}") as Sites;
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

function store(sites: Sites): void {
  try {
    localStorage.setItem(READINGS_KEY, JSON.stringify(sites));
  } catch {
    /* private browsing: nothing is learned */
  }
}

/** The readings of the last month at one site, the oldest first. */
export const pastReadings = (scope: string, now = real()): PastReading[] =>
  (load()[scope] ?? []).filter((r) => now - Date.parse(r.at) < KEEP_MS);

export function learnFrom(scope: string, { reading }: LiveResponse): PastReading[] {
  const before = pastReadings(scope);
  if (!reading || before.some((r) => r.at === reading.at)) return before;
  const after = [...before, { at: reading.at, above_c: reading.above_c, place: reading.place }].slice(-MOST);
  store({ ...load(), [scope]: after });
  return after;
}

export function forgetReadings(scope: string): void {
  const sites = load();
  delete sites[scope];
  store(sites);
}
