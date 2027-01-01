import { useEffect, useState } from "react";
import { ticking } from "./ticking";

/** The device's two clocks: the one on its wall, which somebody can set, and one that only counts. */
export interface Tick {
  date: number;
  count: number;
}

export const tick = (): Tick => ({ date: Date.now(), count: performance.now() });

/** A moment known only by the clock on the wall, from before this page was opened. */
export const earlier = (date: number): Tick => ({ date, count: Infinity });

/** Milliseconds from one to the other. Turning the device's clock back never makes it less. */
export const since = (then: Tick, now: Tick) => Math.max(0, now.date - then.date, now.count - then.count);

/** How much further the clock on the wall has gone than the other one. */
export const moved = (then: Tick, now: Tick) => now.date - then.date - (now.count - then.count);

/** The two clocks no longer agree: somebody set the time, or the device slept and only one of them went on. */
export const apart = (then: Tick, now: Tick) => Number.isFinite(then.count) && Math.abs(moved(then, now)) > 30_000;

/** Now, at a steady pace. */
export function useTick(everyMs: number): Tick {
  const [now, setNow] = useState(tick);
  useEffect(() => ticking(everyMs, () => setNow(tick())), [everyMs]);
  return now;
}
