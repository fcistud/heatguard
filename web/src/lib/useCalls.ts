import { useCallback, useEffect, useRef, useState } from "react";
import type { Now } from "./board";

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
  crews: Record<string, string>;
  calls: Call[];
}

const KEY = "heatguard-stops";

function load(scope: string): Seen {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Seen | null;
    if (saved?.scope === scope && saved.crews && Array.isArray(saved.calls)) return saved;
  } catch {
    /* private browsing */
  }
  return { scope, crews: {}, calls: [] };
}

function store(seen: Seen): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    /* private browsing: it lasts as long as the page is open */
  }
}

/** On a break nobody is working, so there is nobody to stop. */
const doing = ({ stretch }: Now) => (stretch.reason === "break" ? "break" : stretch.signal);

/**
 * The stops nobody has answered. They outlive a reload, a fresher forecast and a stop missed while the page was
 * closed. `scope` is null while there is no signal, and a replay keeps nothing.
 */
export function useCalls(scope: string | null, crews: { key: string; now: Now }[], keep: boolean, clock: number) {
  const [calls, setCalls] = useState<Call[]>([]);
  const seen = useRef<Seen | null>(null);

  const put = useCallback((next: Seen) => {
    seen.current = next;
    setCalls(next.calls);
    if (keep) store(next);
  }, [keep]);

  useEffect(() => {
    if (scope === null) return;
    const first = seen.current?.scope !== scope;
    const before = first ? (keep ? load(scope) : { scope, crews: {}, calls: [] }) : seen.current!;
    const now = { ...before.crews, ...Object.fromEntries(crews.map((c) => [c.key, doing(c.now)])) };
    const still = before.calls.filter((c) => now[c.crew] === "stop");
    const begun = crews
      .filter((c) => now[c.key] === "stop" && ["work", "rest"].includes(before.crews[c.key]))
      .map((c): Call => ({ crew: c.key, at_min: c.now.stretch.start_min, since: clock, later: null }));
    const same = still.length === before.calls.length && !begun.length &&
      Object.keys(now).every((k) => now[k] === before.crews[k]);
    if (first || !same) put({ scope, crews: now, calls: [...still, ...begun] });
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
