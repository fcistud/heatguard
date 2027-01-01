import { useCallback, useEffect, useRef, useState } from "react";
import type { Doing, Now } from "./board";
import { crewKey, isArrivals } from "./lane";
import { keepFor, loadFor } from "./scoped";

/** A stop that nobody has answered yet. */
export interface Call {
  /** The crew it is for. */
  crew: string;
  /** When the stop began on the board, and when this browser showed it. */
  at_min: number;
  since: number;
  /** When somebody said that not everyone had stopped. */
  later: number | null;
}

/** A crew on the board. */
interface Crew {
  key: string;
  now: Now;
  doing: Doing;
  /** It had work in this shift before the signal it has now. */
  worked: boolean;
  /** When it goes to work next, if it does. */
  back: number | null;
}

/** A crew as it was last on the board. */
interface Last {
  /** Nobody is at work: everyone has stopped, or the shift has yet to begin. */
  idle: boolean;
  back: number | null;
}

interface Seen {
  /** The site and the day, or the replay. */
  scope: string;
  /** Every crew of the day. */
  last: Record<string, Last>;
  /** Those on the board now. */
  here: string[];
  calls: Call[];
}

const KEY = "heatguard-stops";
const fresh = (scope: string): Seen => ({ scope, last: {}, here: [], calls: [] });
const saved = (scope: string): Seen => ({ ...fresh(scope), ...loadFor<Seen>(KEY, scope) });

/** After somebody has said that not everyone has stopped, the alarm asks again. */
export const NOT_YET_MS = 5 * 60_000;
/** The stop asks for an answer now. A clock that was set back is no reason to wait. */
export const asksNow = ({ later }: Call, clock: number) =>
  later === null || clock < later || clock - later >= NOT_YET_MS;

/** The new names of crews that just left the board: a task that was renamed is still the same people. */
function renamed(before: Seen, keys: string[]): Map<string, string> {
  const called = (k: string) => before.calls.some((c) => c.crew === k);
  const left = before.here.filter((k) => !keys.includes(k)).sort((a, b) => Number(called(b)) - Number(called(a)));
  const names = new Map<string, string>();
  for (const key of keys) {
    if (before.here.includes(key)) continue;
    const was = left.findIndex((k) => isArrivals(k) === isArrivals(key));
    if (was >= 0) names.set(left.splice(was, 1)[0], key);
  }
  return names;
}

/** New arrivals who get a row of their own were at work with the crew until then. */
const lastOf = ({ last }: Seen, key: string): Last | undefined => last[key] ?? (isArrivals(key) ? last[crewKey(key)] : undefined);

/**
 * Whether somebody may be at work when a crew has to stop, and nobody has been asked. The page may have been closed when
 * the stop began, or when the crew was to go back to work and did not know that the stop went on.
 */
function begins(crew: Crew, seen: Seen, minute: number): boolean {
  if (crew.doing !== "stop") return false;
  const was = lastOf(seen, crew.key);
  return was ? !was.idle || (was.back !== null && minute >= was.back) : crew.worked;
}

/**
 * How a crew is now. At the end of a break it goes back to work, unless it is told otherwise. Changing the hours can take
 * it off shift for a moment, and then nobody has stopped because of that.
 */
function lastly({ key, doing, back }: Crew, seen: Seen, called: boolean): Last {
  if (doing === "work" || doing === "break") return { idle: false, back };
  if (doing === "stop") return { idle: !called, back };
  return { idle: lastOf(seen, key)?.idle ?? doing === "off", back };
}

/** Everyone in these crews has stopped. */
const stopped = (seen: Seen, keys: string[]): Seen => ({
  ...seen,
  last: { ...seen.last, ...Object.fromEntries(keys.map((k) => [k, { back: seen.last[k]?.back ?? null, idle: true }])) },
  calls: seen.calls.filter((c) => !keys.includes(c.crew)),
});

/**
 * The stops nobody has answered. They outlive a reload, a fresher forecast, a renamed task, another site on this
 * screen and a stop missed while the page was closed. `scope` is null while there is no signal, and a replay keeps
 * nothing.
 */
export function useCalls(scope: string | null, crews: Crew[], minute: number, keep: boolean, clock: number) {
  const [calls, setCalls] = useState<Call[]>([]);
  const seen = useRef<Seen | null>(null);

  const put = useCallback((next: Seen) => {
    seen.current = next;
    setCalls(next.calls);
    if (keep) keepFor(KEY, next);
  }, [keep]);

  useEffect(() => {
    if (scope === null) return;
    const first = seen.current?.scope !== scope;
    const before = !first ? seen.current! : keep ? saved(scope) : fresh(scope);
    const here = crews.map((c) => c.key);
    const names = renamed(before, here);
    const was: Seen = { ...before, last: { ...before.last } };
    for (const [old, name] of names) was.last[name] = was.last[old];
    // A crew that is not on the board now may be back later, with its stop.
    const still = before.calls.map((c) => ({ ...c, crew: names.get(c.crew) ?? c.crew }))
      .filter((c) => crews.every((x) => x.key !== c.crew || x.doing === "stop"));
    const begun = crews.filter((c) => begins(c, was, minute) && !still.some((s) => s.crew === c.key))
      .map((c): Call => ({ crew: c.key, at_min: c.now.stretch.start_min, since: clock, later: null }));
    const calls = [...still, ...begun];
    const now = Object.fromEntries(crews.map((c) => [c.key, lastly(c, was, calls.some((x) => x.crew === c.key))]));
    const same = still.length === before.calls.length && !begun.length && !names.size && here.join() === before.here.join() &&
      here.every((k) => now[k].idle === before.last[k]?.idle && now[k].back === before.last[k].back);
    if (first || !same) put({ scope, last: { ...was.last, ...now }, here, calls });
  }, [scope, crews, minute, keep, clock, put]);

  // An answer in another window on the same site counts here too.
  useEffect(() => {
    if (!keep) return;
    const changed = (e: StorageEvent) => {
      const mine = seen.current;
      if (e.key !== KEY || !mine?.calls.length) return;
      const { last } = saved(mine.scope);
      const keys = mine.calls.map((c) => c.crew).filter((k) => last[k]?.idle);
      if (keys.length) put(stopped(mine, keys));
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [keep, put]);

  /** Everyone in these crews has stopped. */
  const answer = useCallback((keys: string[]) => {
    if (seen.current) put(stopped(seen.current, keys));
  }, [put]);
  /** Somebody is still at work: ask again later. */
  const notYet = useCallback((keys: string[], at: number) => {
    const mine = seen.current;
    if (mine) put({ ...mine, calls: mine.calls.map((c) => (keys.includes(c.crew) ? { ...c, later: at } : c)) });
  }, [put]);

  return { calls, answer, notYet };
}
