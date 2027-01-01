import { useCallback, useEffect, useRef, useState } from "react";
import type { Doing, Now } from "./board";
import { isArrivals } from "./lane";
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

interface Seen {
  /** The site and the day, or the replay. */
  scope: string;
  /** What every crew of the day was last seen doing. */
  crews: Record<string, Doing>;
  /** Those on the board then. */
  here: string[];
  calls: Call[];
}

const KEY = "heatguard-stops";
const fresh = (scope: string): Seen => ({ scope, crews: {}, here: [], calls: [] });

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
    if (key in before.crews) continue;
    const was = left.findIndex((k) => isArrivals(k) === isArrivals(key));
    if (was >= 0) names.set(left.splice(was, 1)[0], key);
  }
  return names;
}

/**
 * The stops nobody has answered. They outlive a reload, a fresher forecast, a renamed task, another site on this
 * screen and a stop missed while the page was closed. `scope` is null while there is no signal, and a replay keeps
 * nothing.
 */
export function useCalls(
  scope: string | null, crews: { key: string; now: Now; doing: Doing }[], keep: boolean, clock: number,
) {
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
    const before = first ? { ...fresh(scope), ...(keep ? loadFor<Seen>(KEY, scope) : null) } : seen.current!;
    const here = crews.map((c) => c.key);
    const names = renamed(before, here);
    const was: Seen["crews"] = { ...before.crews };
    for (const [old, name] of names) was[name] = was[old];
    const now: Seen["crews"] = { ...was, ...Object.fromEntries(crews.map((c) => [c.key, c.doing])) };
    const still = before.calls.map((c) => ({ ...c, crew: names.get(c.crew) ?? c.crew })).filter((c) => now[c.crew] === "stop");
    const begun = crews
      .filter((c) => c.doing === "stop" && ["work", "rest", "break"].includes(was[c.key]) && !still.some((s) => s.crew === c.key))
      .map((c): Call => ({ crew: c.key, at_min: c.now.stretch.start_min, since: clock, later: null }));
    const same = still.length === before.calls.length && !begun.length && !names.size && here.join() === before.here.join() &&
      Object.keys(now).every((k) => now[k] === before.crews[k]);
    if (first || !same) put({ scope, crews: now, here, calls: [...still, ...begun] });
  }, [scope, crews, keep, clock, put]);

  const change = useCallback((with_: (calls: Call[]) => Call[]) => {
    if (seen.current) put({ ...seen.current, calls: with_(seen.current.calls) });
  }, [put]);
  /** Everyone in these crews has stopped. */
  const answer = useCallback((keys: string[]) => change((all) => all.filter((c) => !keys.includes(c.crew))), [change]);
  /** Somebody is still at work: ask again later. */
  const notYet = useCallback((keys: string[], at: number) =>
    change((all) => all.map((c) => (keys.includes(c.crew) ? { ...c, later: at } : c))), [change]);

  return { calls, answer, notYet };
}
