import { useCallback, useEffect, useRef, useState } from "react";
import type { Doing, Now } from "./board";
import { crewKey, isArrivals } from "./lane";
import { keepFor, loadFor } from "./scoped";
import { useOthers } from "./useOthers";

/** A stop that nobody has answered yet. */
export interface Call {
  /** The crew it is for. */
  crew: string;
  /** When the stop began on the board. */
  at_min: number;
  /** When this browser showed it, on the board and by this device's clock. */
  shown_min: number;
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
  /** The minute on the board from which that is known: its last one at work, or the answer. */
  at: number;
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
/** That was said in another window, and this one has not looked at the clock since. */
const BEHIND_MS = 60_000;
/** The stop asks for an answer now. A clock that was set back is no reason to wait. */
export const asksNow = ({ later }: Call, clock: number) =>
  later === null || later - clock > BEHIND_MS || clock - later >= NOT_YET_MS;

/** What is known, under the new names of crews that just left the board: a renamed task is still the same people. */
function renamed(before: Seen, keys: string[]): Seen {
  const called = (k: string) => before.calls.some((c) => c.crew === k);
  const left = before.here.filter((k) => !keys.includes(k)).sort((a, b) => Number(called(b)) - Number(called(a)));
  const names = new Map<string, string>();
  const last = { ...before.last };
  for (const key of keys) {
    if (before.here.includes(key)) continue;
    const was = left.findIndex((k) => isArrivals(k) === isArrivals(key));
    if (was < 0) continue;
    const [old] = left.splice(was, 1);
    names.set(old, key);
    if (last[old]) last[key] = last[old];
  }
  return { ...before, last, calls: before.calls.map((c) => ({ ...c, crew: names.get(c.crew) ?? c.crew })) };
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

/** Everyone in these crews has stopped. */
const stopped = (seen: Seen, keys: string[], at: number): Seen => ({
  ...seen,
  last: {
    ...seen.last,
    ...Object.fromEntries(keys.map((k) => [k, { back: seen.last[k]?.back ?? null, idle: true, at: Math.max(at, seen.last[k]?.at || 0) }])),
  },
  calls: seen.calls.filter((c) => !keys.includes(c.crew)),
});

const later = (a: number | null, b: number | null = null) => (a === null || b === null ? a ?? b : Math.max(a, b));

/** Two windows need not show a stop at the very same moment. An answer given in one counts for the other all the same. */
const SLACK_MIN = 0.5;

/** With what another window on the same site knows. For every crew the newest counts: an answer ends no later stop. */
function withTheirs(mine: Seen, theirs: Seen): Seen {
  const last = { ...mine.last };
  for (const [key, its] of Object.entries(theirs.last)) {
    if (!last[key] || its.at + (its.idle ? SLACK_MIN : 0) > last[key].at) last[key] = its;
  }
  return {
    ...mine, last,
    calls: mine.calls.filter((c) => !last[c.crew]?.idle)
      .map((c) => ({ ...c, later: later(c.later, theirs.calls.find((x) => x.crew === c.crew)?.later) })),
  };
}

const told = ({ last, here, calls }: Seen) => JSON.stringify([
  here, calls.map((c) => [c.crew, c.since, c.later]), Object.entries(last).map(([key, { idle, back }]) => [key, idle, back]),
]);

/**
 * The stops nobody has answered. They outlive a reload, a fresher forecast, a renamed task, another site on this
 * screen and a stop missed while the page was closed or asleep. Every window on the same site has the same ones.
 * `scope` is null while there is no signal, and a replay keeps nothing.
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
    const mine = seen.current?.scope === scope ? seen.current : null;
    const others = keep ? saved(scope) : fresh(scope);
    const here = crews.map((c) => c.key);
    const was = withTheirs(renamed(mine ?? others, here), others);
    // New arrivals without a row of their own do as the crew on their task does.
    const asCrew = (key: string) => isArrivals(key) && !here.includes(key) && here.includes(crewKey(key));
    // A crew that is not on the board now may be back later, with its stop.
    const still = was.calls.filter((c) => !asCrew(c.crew) && crews.every((x) => x.key !== c.crew || x.doing === "stop"));
    const begun = crews.filter((c) => begins(c, was, minute) && !still.some((s) => s.crew === c.key))
      .map((c): Call => ({ crew: c.key, at_min: c.now.stretch.start_min, shown_min: minute, since: clock, later: null }));
    /**
     * At the end of a break a crew goes back to work, unless it is told otherwise. Changing the hours can take it off
     * shift for a moment, and then nobody has stopped because of that.
     */
    const lastly = ({ key, doing, back }: Crew): Last => {
      if (doing === "work" || doing === "break" || begun.some((c) => c.crew === key)) return { idle: false, back, at: minute };
      const its = lastOf(was, key);
      const idle = doing === "stop" ? !still.some((c) => c.crew === key) : its?.idle ?? doing === "off";
      return { idle, back, at: its?.at ?? minute };
    };
    const last = { ...was.last, ...Object.fromEntries(crews.map((c) => [c.key, lastly(c)])) };
    for (const key of Object.keys(last)) if (asCrew(key)) last[key] = last[crewKey(key)];
    const next: Seen = { scope, last, here, calls: [...still, ...begun] };
    if (mine && told(next) === told(mine)) seen.current = next; // only the time has moved on
    else put(next);
  }, [scope, crews, minute, keep, clock, put]);

  /** An answer in another window on the same site counts here too, and at once. */
  const gather = useCallback(() => {
    if (!keep || !seen.current) return;
    seen.current = withTheirs(seen.current, saved(seen.current.scope));
    setCalls(seen.current.calls);
  }, [keep]);
  useOthers(KEY, gather);

  /** Everyone in these crews has stopped by this minute. */
  const answer = useCallback((keys: string[], at: number) => {
    gather();
    if (seen.current) put(stopped(seen.current, keys, at));
  }, [gather, put]);
  /** Somebody is still at work: ask again later. */
  const notYet = useCallback((keys: string[], at: number) => {
    gather();
    const mine = seen.current;
    if (mine) put({ ...mine, calls: mine.calls.map((c) => (keys.includes(c.crew) ? { ...c, later: at } : c)) });
  }, [gather, put]);

  return { calls, answer, notYet };
}
