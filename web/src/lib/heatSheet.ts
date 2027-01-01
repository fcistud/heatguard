/**
 * One page a day for a site's safety file: the heat hour by hour, what the board told every crew, each stop and when
 * the crew had stopped. An hour is written down while it runs and then left alone, so a later forecast never changes
 * it. Kept in this browser.
 */
import type { LiveLane, LiveResponse, Place, TodayHours } from "../types";
import { boardMinute, DAY, heatAt, stretchAt } from "./board";
import { howHard, isArrivals, laneKey, laneName, REASON, SIGNAL_NAME, taskOf } from "./lane";
import type { Entry } from "./record";
import { hhmm, span } from "./time";

export interface SheetHour {
  start_min: number;
  /** When the board last wrote this hour down. */
  to_min: number;
  /** The highest figure the board showed in the hour, for every kind of place in use. */
  heat: { place: Place; wbgt_c: number }[];
  tdb_c: number | null;
  rh_pct: number | null;
  wind_ms: number | null;
  from: string;
  /** The last reading somebody typed in that was taken in this hour. */
  meter: { at: string; wbgt_c: number } | null;
  /** Minutes of work the board gave each crew, or why there were none. */
  work: Record<string, number | string>;
  /** Of these, what had been given by `to_min`, and whether the crew was at work then. */
  given?: Record<string, { min: number; at_work: boolean }>;
}

export interface SheetStop {
  crew: string;
  from_min: number;
  why: string;
  wbgt_c: number | null;
  /** The board asked whether everyone had stopped. It does not ask a crew that is on a break or has not begun. */
  asked: boolean;
  /** When somebody answered that everyone had. */
  stopped_min: number | null;
  /** "15:30", "Shift over" or "Off the board at 15:30". */
  again: string | null;
}

export interface SheetDay {
  date: string;
  site: string;
  start_min: number;
  end_min: number;
  sample: boolean;
  /** People outdoors, typed in. */
  people: string;
  crews: { key: string; name: string; how: string }[];
  hours: SheetHour[];
  stops: SheetStop[];
}

/** What stays the same from day to day, typed in once for each site. */
export interface SheetAbout {
  client: string;
  meter: string;
  calibrated: string;
}

interface Sheets {
  about: SheetAbout;
  days: SheetDay[];
}

const KEY = "heatguard-days";
const MOST_DAYS = 31;
const NONE: SheetAbout = { client: "", meter: "", calibrated: "" };

function load(): Record<string, Sheets> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Sheets>;
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

export function loadSheets(scope: string): Sheets {
  const saved = load()[scope];
  return { about: { ...NONE, ...saved?.about }, days: Array.isArray(saved?.days) ? saved.days : [] };
}

/** Another window on the same site keeps the same sheets, so they are read again before every change. */
export function changeSheets(scope: string, change: (sheets: Sheets) => Sheets): Sheets {
  const all = load();
  const next = change(loadSheets(scope));
  next.days = next.days.slice(-MOST_DAYS);
  for (const keep of [MOST_DAYS, 7, 1]) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...all, [scope]: { ...next, days: next.days.slice(-keep) } }));
      break;
    } catch {
      /* full, or private browsing: try again with fewer days */
    }
  }
  return next;
}

/** What the heat figure stood on when the board showed it. */
export function heatFrom({ reading, nearby, weather }: LiveResponse): string {
  if (reading) return `meter on site at ${reading.at.slice(11, 16)}`;
  if (nearby?.kind === "sensors") return `government sensors at ${nearby.at.slice(11, 16)}`;
  if (nearby) return `forecast and ${nearby.name} at ${nearby.at.slice(11, 16)}`;
  if (weather.source === "sample") return "sample weather";
  return weather.source === "archive" ? "recorded weather" : "forecast";
}

/** "forecast", or "06:00–09:00 forecast; 09:00–12:00 meter on site" when it changed. */
export function sources(hours: SheetHour[]): string {
  const runs: { start_min: number; end_min: number; what: string }[] = [];
  for (const h of hours) {
    const what = h.from.replace(/ at \d\d:\d\d$/, "");
    const last = runs[runs.length - 1];
    if (last?.what === what && last.end_min === h.start_min) last.end_min += 60;
    else runs.push({ start_min: h.start_min, end_min: h.start_min + 60, what });
  }
  return runs.length === 1 ? runs[0].what : runs.map((r) => `${span(r)} ${r.what}`).join("; ");
}

const partsOf = (lane: LiveLane, from: number, to: number) => lane.stretches
  .map((s) => ({ ...s, for_min: Math.min(s.end_min, to) - Math.max(s.start_min, from) }))
  .filter((s) => s.for_min > 0);

/** Minutes of work in a lane's timetable between two times. */
export const workIn = (lane: LiveLane, from: number, to: number) =>
  partsOf(lane, from, to).reduce((sum, s) => sum + (s.signal === "work" ? s.for_min : 0), 0);

/** Why a crew has no work between two times: what most of the time is for. */
export function noWork(lane: LiveLane, from: number, to: number): string {
  const [longest] = partsOf(lane, from, to).filter((s) => s.signal !== "work").sort((a, b) => b.for_min - a.for_min);
  if (!longest || longest.signal === "off") return "";
  return REASON[longest.reason] || SIGNAL_NAME[longest.signal];
}

/** The board writes itself down every minute. After a longer gap it was closed, and only the timetable knows. */
const GAP_MIN = 1.5;

/** The work that a crew has been given in this hour. A new timetable says nothing about the minutes already gone. */
function givenBy(before: SheetHour | undefined, lane: LiveLane, minute: number) {
  const was = before?.given?.[laneKey(lane)];
  const from = before && was ? before.to_min : Math.floor(minute / 60) * 60;
  const since = was && minute - from <= GAP_MIN ? (was.at_work ? minute - from : 0) : workIn(lane, from, minute);
  return { min: (was?.min ?? 0) + since, at_work: stretchAt(lane, minute).signal === "work" };
}

/** The hour as the board shows it at `minute`, on top of what it showed earlier in the same hour. */
export function hourAt(before: SheetHour | undefined, board: LiveResponse, lanes: LiveLane[], minute: number): SheetHour {
  const start_min = Math.floor(minute / 60) * 60;
  const places = [...new Set(lanes.map((l) => l.place))];
  const now = places.flatMap((place) => {
    const wbgt_c = heatAt(lanes.find((l) => l.place === place)!, minute);
    return wbgt_c === null ? [] : [{ place, wbgt_c }];
  });
  const old = before?.heat ?? [];
  const hotter = now.some((n) => n.wbgt_c > (old.find((o) => o.place === n.place)?.wbgt_c ?? -Infinity));
  const slot = board.slots.find((s) => s.min === Math.floor(minute / 30) * 30);
  const end_min = start_min + 60;
  const given = Object.fromEntries(lanes.map((l) => [laneKey(l), givenBy(before, l, minute)]));
  /** What a crew that is no longer on the board had been given by then. */
  const left = Object.entries(before?.work ?? {}).filter(([key]) => !(key in given)).map(([key, was]) => {
    const had = before?.given?.[key];
    return [key, had && typeof was === "number" ? Math.round(had.min) : was];
  });
  const workOf = (l: LiveLane) => Math.round(given[laneKey(l)].min + workIn(l, minute, end_min)) || noWork(l, start_min, end_min);
  return {
    start_min,
    to_min: minute,
    heat: now.map((n) => ({ ...n, wbgt_c: Math.max(n.wbgt_c, old.find((o) => o.place === n.place)?.wbgt_c ?? -Infinity) })),
    tdb_c: hotter || !before ? slot?.tdb_c ?? null : before.tdb_c,
    rh_pct: hotter || !before ? slot?.rh_pct ?? null : before.rh_pct,
    wind_ms: hotter || !before ? slot?.wind_ms ?? null : before.wind_ms,
    from: hotter || !before ? heatFrom(board) : before.from,
    meter: before?.meter ?? null,
    work: Object.fromEntries([...left, ...lanes.map((l) => [laneKey(l), workOf(l)])]),
    given,
  };
}

/** New arrivals whose hours have yet to begin have not been stopped. */
const halted = (lane: LiveLane, minute: number) => {
  const stretch = stretchAt(lane, minute);
  return stretch.signal === "stop" && stretch.reason !== "later" ? stretch : null;
};

/**
 * The stops so far, with one that has just begun or ended. A stop whose reason changes is still one stop, but one that
 * began during the break ends with it: the crew has to be stopped only then. `looked` is when the board was last
 * written down: a fresh reading can say that a signal should have changed before that, and then it changed on the
 * board only now. `asCrew`: new arrivals without a row of their own, whose stop ends when the crew is at work.
 */
function stopsAt(
  before: SheetStop[], lanes: LiveLane[], asCrew: LiveLane[], minute: number, asked: string[], looked: number, shift: TodayHours,
): SheetStop[] {
  const shown = (start_min: number) => Math.floor(start_min < looked ? minute : start_min);
  const stops = before.map((s) => ({ ...s }));
  const over = shift.break_start_min === null ? null : shift.break_start_min + shift.break_min;
  const inBreak = (at: number) => over !== null && minute >= over && at >= shift.break_start_min! && at < over;
  const all = [...lanes, ...asCrew];
  for (const s of stops) {
    if (s.again === null && !all.some((l) => laneKey(l) === s.crew)) s.again = `Off the board at ${hhmm(Math.floor(minute))}`;
  }
  for (const lane of all) {
    const crew = laneKey(lane);
    let open = stops.find((s) => s.crew === crew && s.again === null);
    const stop = halted(lane, minute);
    if (!open && asCrew.includes(lane)) continue;
    if (open && stop && inBreak(open.from_min)) {
      open.again = hhmm(over!);
      open = undefined;
    }
    if (stop) {
      const why = REASON[stop.reason];
      if (!open) {
        const from = inBreak(stop.start_min) ? over! : stop.start_min;
        const wbgt_c = heatAt(lane, Math.max(from, 0));
        stops.push({ crew, from_min: shown(from), why, wbgt_c, asked: asked.includes(crew), stopped_min: null, again: null });
        continue;
      }
      if (!open.why.toLowerCase().includes(why.toLowerCase())) open.why += `, then ${why.toLowerCase()}`;
      open.asked ||= asked.includes(crew);
    } else if (open) {
      const { signal, start_min } = stretchAt(lane, minute);
      open.again = signal === "off" ? "Shift over" : hhmm(shown(start_min));
    }
  }
  return stops;
}

export const onShift = (lanes: LiveLane[], minute: number) => lanes.some((l) => stretchAt(l, minute).signal !== "off");

/** A task that was given another name is still the same crew: the whole day stands under the new one. */
function renamed(day: SheetDay, lanes: LiveLane[]): SheetDay {
  const last = day.hours[day.hours.length - 1];
  const left = Object.keys(last?.given ?? {}).filter((key) => !isArrivals(key) && !lanes.some((l) => laneKey(l) === key));
  const names = new Map<string, string>();
  for (const lane of lanes) {
    if (lane.new_arrivals || day.crews.some((c) => c.key === laneKey(lane))) continue;
    const was = left.findIndex((key) => day.crews.find((c) => c.key === key)?.how === howHard(lane));
    if (was >= 0) names.set(taskOf(left.splice(was, 1)[0]), lane.task);
  }
  if (!names.size) return day;
  const to = (key: string) => `${names.get(taskOf(key)) ?? taskOf(key)} ${isArrivals(key)}`;
  const keys = <T>(its: Record<string, T>) => Object.fromEntries(Object.entries(its).map(([key, value]) => [to(key), value]));
  return {
    ...day,
    crews: day.crews.map((c) => ({ ...c, key: to(c.key) })),
    hours: day.hours.map((h) => ({ ...h, work: keys(h.work), given: h.given && keys(h.given) })),
    stops: day.stops.map((s) => ({ ...s, crew: to(s.crew) })),
  };
}

/** A sheet with what the board shows at this minute written down. `asked`: the crews with a stop to answer. */
export function noted(
  before: SheetDay | undefined, board: LiveResponse, lanes: LiveLane[], minute: number, site: string, asked: string[] = [],
): SheetDay {
  const { start_min, end_min } = board.shift;
  const day: SheetDay = before ? renamed(before, lanes) : {
    date: board.date, site, start_min, end_min, sample: board.weather.source === "sample", people: "", crews: [], hours: [], stops: [],
  };
  // New arrivals who had a row of their own earlier today, and work as the crew does now.
  const asCrew = !board.new_arrivals_as_crew ? [] : lanes.map((l) => ({ ...l, new_arrivals: true }))
    .filter((l) => day.crews.some((c) => c.key === laneKey(l)));
  const looked = Math.max(-Infinity, ...day.hours.map((h) => h.to_min));
  const seen = new Map(day.crews.map((c) => [c.key, c]));
  for (const l of lanes) seen.set(laneKey(l), { key: laneKey(l), name: laneName(l), how: howHard(l) });
  const next: SheetDay = {
    ...day, site, start_min: Math.min(day.start_min, start_min), end_min: Math.max(start_min, end_min),
    crews: [...seen.values()], stops: stopsAt(day.stops, lanes, asCrew, minute, asked, looked, board.shift),
  };
  if (minute < start_min || minute >= end_min) return next;
  const now = Math.floor(minute / 60) * 60;
  const hours = new Map(day.hours.map((h) => [h.start_min, h]));
  hours.set(now, hourAt(hours.get(now), board, [...lanes, ...asCrew], minute));
  if (board.reading) {
    const { at, wbgt_c } = board.reading;
    const taken = boardMinute(board.date, at);
    const hour = hours.get(Math.floor(taken / 60) * 60);
    if (hour && taken >= start_min && (hour.meter === null || hour.meter.at <= at.slice(11, 16))) {
      hours.set(hour.start_min, { ...hour, meter: { at: at.slice(11, 16), wbgt_c } });
    }
  }
  next.hours = [...hours.values()].sort((a, b) => a.start_min - b.start_min);
  return next;
}

/** A sheet for a past day, as the board would have filled it. Nobody answered anything, so those boxes stay empty. */
export function exampleDay(board: LiveResponse, site: string): SheetDay {
  let day: SheetDay | undefined;
  const { start_min, end_min } = board.shift;
  for (let minute = start_min; minute <= end_min; minute += 5) day = noted(day, board, board.lanes, minute, site);
  return day!;
}

/** Everyone in these crews has stopped. */
export const answered = (day: SheetDay, keys: string[], minute: number): SheetDay => ({
  ...day,
  stops: day.stops.map((s) => (keys.includes(s.crew) && s.again === null && s.stopped_min === null
    ? { ...s, stopped_min: Math.floor(minute) } : s)),
});

const SAID = Object.values(SIGNAL_NAME);
const isSignal = (what: string) => SAID.some((name) => what === name || what.startsWith(`${name}, `));

/** Crews that stopped together, for the same reason and until the same time, share a line. */
export function stopLines(stops: SheetStop[]): { crews: string[]; stop: SheetStop }[] {
  const lines = new Map<string, { crews: string[]; stop: SheetStop }>();
  for (const stop of [...stops].sort((a, b) => a.from_min - b.from_min)) {
    const same = JSON.stringify({ ...stop, crew: "" });
    const line = lines.get(same);
    if (line) line.crews.push(stop.crew);
    else lines.set(same, { crews: [stop.crew], stop });
  }
  return [...lines.values()];
}

/** What else the record of the site has for that day: gaps, missed meter readings, changes of hours. */
export function changesOn(day: SheetDay, entries: Entry[]): Entry[] {
  const at = (e: Entry) => boardMinute(day.date, `${e.date}T${e.time}:00`);
  const inTable = (e: Entry) => day.hours.some(({ meter }) =>
    meter && e.time === meter.at && e.what.startsWith(`Meter reading ${meter.wbgt_c.toFixed(1)}`));
  return entries.filter((e) => !inTable(e) && at(e) >= day.start_min - 60 && at(e) <= Math.max(day.end_min, DAY) &&
    !isSignal(e.what) && e.what !== "Everyone has stopped");
}
