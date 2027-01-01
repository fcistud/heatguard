import { useCallback, useEffect, useRef, useState } from "react";
import { Alarm, askForNotices, notice } from "./alarm";
import type { Cue } from "./alarm";
import type { Doing, Now } from "./board";
import { crewKey, SIGNAL_NAME } from "./lane";
import { asksNow, NOT_YET_MS } from "./useCalls";
import type { Call } from "./useCalls";

const AGAIN_MS = 12_000;
const LATER_MS = 60_000;
const INSIST_FOR_MS = 120_000;
/** What has to be heard first when several crews change at once. */
const FIRST: Cue[] = ["stop", "soon", "rest", "arrivals", "drink", "work"];

/** Whether the alarm was on when this page was last open. */
const KEY = "heatguard-alarm";
function wasOn(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}
function keep(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
  } catch {
    /* private browsing: it lasts as long as the page is open */
  }
}

/** A crew on the board. */
export interface Watched {
  key: string;
  name: string;
  now: Now;
  doing: Doing;
  /** The stop its last stretch of work leads to, once that stretch is nearly over. */
  soon: string | null;
  /** New arrivals have one sound of their own, for when they alone rest or stop. */
  newcomers: boolean;
}

interface Heard {
  doing: Doing;
  drink: number | null;
  warned: string | null;
}

/** A warning that comes during a drink waits for the end of it. */
const heardOf = ({ now, doing, soon }: Watched, before?: Heard): Heard => {
  const drink = now.signal === "drink" ? now.start_min : null;
  return { doing, drink, warned: (drink === null ? soon : null) ?? before?.warned ?? null };
};

/** Whether a crew that was at work, or about to be, now has to put its tools down. A rest after a rest is nothing new. */
function halts(now: Doing, was: Doing): boolean {
  if (now === was) return false;
  // Also when a break ends and the heat or the ban keeps them out: they would go back to work.
  if (now === "stop") return true;
  return now !== "work" && (was === "work" || (was === "off" && now !== "off") || (was === "rest" && now === "off"));
}

/** What a crew has to hear, if anything. A fresher forecast that only moves a signal's start is no change. */
function cueFor(w: Watched, was: Heard): Cue | null {
  if (w.doing !== was.doing) {
    if (w.doing === "work") return "work";
    if (!halts(w.doing, was.doing)) return null;
    return w.doing === "stop" ? "stop" : "rest"; // the end of the shift sounds like a rest
  }
  const { drink } = heardOf(w);
  if (drink !== null) return drink === was.drink ? null : "drink";
  return w.soon && w.soon !== was.warned ? "soon" : null;
}

/** New arrivals are only called when they must rest or stop. */
const cueForNewcomers = (w: Watched, was: Heard): Cue | null =>
  (w.doing !== "off" && halts(w.doing, was.doing) ? "arrivals" : null);

const TITLE: Record<Cue, string> = {
  work: SIGNAL_NAME.work, drink: SIGNAL_NAME.drink, rest: SIGNAL_NAME.rest, stop: SIGNAL_NAME.stop,
  soon: "Last work before the stop", arrivals: "New arrivals rest or stop",
};

/**
 * Sounds every change of signal while it is on. A stop keeps sounding until somebody answers it. `scope` is the
 * board on show: another site, day or task is not a change of signal. `clock` is this device's time.
 */
export function useAlarm(scope: string, watched: Watched[], calls: Call[], clock: number, where: string) {
  const [on, setOn] = useState(wasOn);
  /** It is on and can't be heard: after a reload, a phone call or a locked screen, until somebody taps the page. */
  const [asleep, setAsleep] = useState(on);
  const alarm = useRef<Alarm | null>(null);
  const heard = useRef<{ scope: string; crews: Map<string, Heard> }>({ scope: "", crews: new Map() });
  /** When each unanswered stop last sounded. */
  const called = useRef(new Map<string, number>());

  const turnOn = useCallback(async (quietly = false) => {
    alarm.current ??= new Alarm();
    askForNotices();
    const awake = await alarm.current.wake();
    setAsleep(!awake);
    setOn(true);
    keep(true);
    const signals = watched.map((w) => w.now.signal);
    const now = FIRST.find((cue) => signals.includes(cue as Now["signal"]));
    if (now && !quietly) alarm.current?.play(now);
  }, [watched]);

  const turnOff = useCallback(() => {
    setOn(false);
    setAsleep(false);
    keep(false);
    alarm.current?.hush();
  }, []);

  const test = useCallback(async (...cues: Cue[]) => {
    alarm.current ??= new Alarm();
    await alarm.current.wake();
    alarm.current.play(...cues);
  }, []);
  const hush = useCallback(() => alarm.current?.hush(), []);

  useEffect(() => {
    const before = heard.current.scope === scope ? heard.current.crews : null;
    heard.current = { scope, crews: new Map(watched.map((w) => [w.key, heardOf(w, before?.get(w.key))])) };
    if (!on || !before) return; // just opened: only a change sounds
    const cues = new Map<Cue, string[]>();
    for (const w of watched) {
      // New arrivals who get a row of their own were at work with the crew until then.
      const was = before.get(w.key) ?? (w.newcomers ? before.get(crewKey(w.key)) : undefined);
      const cue = was && (w.newcomers ? cueForNewcomers(w, was) : cueFor(w, was));
      if (cue) cues.set(cue, [...(cues.get(cue) ?? []), w.name]);
    }
    const order = FIRST.filter((cue) => cues.has(cue) && (cue !== "arrivals" || (!cues.has("stop") && !cues.has("rest"))));
    if (!order.length) return;
    alarm.current?.play(...order.slice(0, order[0] === "stop" ? 1 : 2));
    notice(TITLE[order[0]], [cues.get(order[0])!.join(", "), where].join(", "), order[0] === "stop");
  }, [on, scope, watched, where]);

  // By the board's own clock, which keeps time in a background tab.
  const waiting = calls.length > 0;
  useEffect(() => {
    const names = calls.map((c) => `${scope} ${c.crew} ${c.since}`);
    for (const name of called.current.keys()) if (!names.includes(name)) called.current.delete(name);
    if (!on) return;
    const due: string[] = [];
    let again: Cue | null = null;
    calls.forEach((call, i) => {
      const crew = watched.find((w) => w.key === call.crew);
      if (crew?.doing !== "stop" || !asksNow(call, clock)) return;
      const began = clock - (call.later === null ? call.since : call.later + NOT_YET_MS);
      // It insists, then calls every minute. Less than no time has gone by when the device's clock was set back.
      const every = !crew.newcomers && began >= 0 && began < INSIST_FOR_MS ? AGAIN_MS : LATER_MS;
      const waited = clock - (called.current.get(names[i]) ?? call.since);
      if (waited >= 0 && waited < every) return;
      due.push(names[i]);
      if (again !== "stop") again = crew.newcomers ? "arrivals" : "stop";
    });
    if (again && alarm.current?.insist(again) !== false) for (const name of due) called.current.set(name, clock);
  }, [on, calls, clock, scope, watched]);
  useEffect(() => {
    if (!waiting) alarm.current?.relent();
  }, [waiting]);

  // A screen that is set up for it may sound the alarm again after a reload without being touched.
  useEffect(() => {
    if (!wasOn()) return;
    alarm.current ??= new Alarm();
    void alarm.current.wake().then((awake) => setAsleep(!awake));
  }, []);

  // Found out at once, not at the next signal.
  useEffect(() => {
    if (!on || !alarm.current || alarm.current.awake !== asleep) return;
    setAsleep(!asleep);
    if (!asleep) void alarm.current.wake();
  }, [on, asleep, clock]);

  // Any other browser keeps the page silent until somebody touches it, anywhere.
  useEffect(() => {
    if (!on || !asleep) return;
    const touched = (e: Event) => {
      if (e.type === "keydown" && e.target instanceof HTMLButtonElement) return; // its click comes next
      // The answer to a stop does not call for it once more.
      void turnOn(e.composedPath().some((on) => on instanceof Element && on.classList.contains("answers")));
    };
    window.addEventListener("click", touched);
    window.addEventListener("keydown", touched);
    return () => {
      window.removeEventListener("click", touched);
      window.removeEventListener("keydown", touched);
    };
  }, [on, asleep, turnOn]);

  useEffect(() => () => {
    alarm.current?.close();
    alarm.current = null;
  }, []);

  const dims = useAwakeScreen(on);
  return { on, asleep: on && asleep, dims, turnOn, turnOff, test, hush };
}

const HOLD_AGAIN_MS = 30_000;

/** Keeps the screen on: one that goes dark can take the sound with it. True when the device will not promise it. */
function useAwakeScreen(on: boolean): boolean {
  const [held, setHeld] = useState(true);
  useEffect(() => {
    if (!on) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const hold = () => {
      if (lock || document.visibilityState !== "visible") return;
      if (!("wakeLock" in navigator)) {
        setHeld(false);
        return;
      }
      navigator.wakeLock.request("screen").then((l) => {
        if (over) {
          void l.release();
          return;
        }
        lock = l;
        setHeld(true);
        l.addEventListener("release", () => {
          lock = null;
          hold(); // a battery saver takes it back; hiding the page does too
        });
      }, () => !over && setHeld(false));
    };
    hold();
    const again = window.setInterval(hold, HOLD_AGAIN_MS);
    document.addEventListener("visibilitychange", hold);
    window.addEventListener("pointerdown", hold);
    return () => {
      over = true;
      window.clearInterval(again);
      document.removeEventListener("visibilitychange", hold);
      window.removeEventListener("pointerdown", hold);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
  return on && !held;
}
