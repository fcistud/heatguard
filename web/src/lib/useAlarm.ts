import { useCallback, useEffect, useRef, useState } from "react";
import { Alarm, askForNotices, notice } from "./alarm";
import type { Cue } from "./alarm";
import type { Now } from "./board";
import { SIGNAL_NAME } from "./lane";
import type { Call } from "./useCalls";

const AGAIN_MS = 12_000;
const LATER_MS = 60_000;
const INSIST_FOR_MS = 120_000;
/** After somebody has said that not everyone has stopped. */
export const NOT_YET_MS = 10 * 60_000;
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
  /** The stop its last stretch of work leads to, once that stretch is nearly over. */
  soon: string | null;
  /** New arrivals have one sound of their own, for when they alone rest or stop. */
  newcomers: boolean;
}

interface Heard {
  signal: string;
  /** On a break or stopped already: nobody is working. */
  still: boolean;
  drink: number | null;
  warned: string | null;
}

const heardOf = ({ now, soon }: Watched, before?: Heard): Heard => ({
  signal: now.stretch.signal,
  still: now.stretch.signal === "stop" || now.stretch.reason === "break",
  drink: now.signal === "drink" ? now.start_min : null,
  warned: soon ?? before?.warned ?? null,
});

/** What a crew has to hear, if anything. A fresher forecast that only moves a signal's start is no change. */
function cueFor(w: Watched, was: Heard): Cue | null {
  const is = heardOf(w);
  const { signal } = w.now.stretch;
  if (signal !== was.signal) {
    if (signal === "off") return was.still ? null : "rest"; // the shift is over
    // Nobody is working: the ban begins during the break, or the shift goes on with a rest.
    return was.still && signal !== "work" ? null : signal;
  }
  if (is.drink !== null) return is.drink === was.drink ? null : "drink";
  return w.soon && w.soon !== was.warned ? "soon" : null;
}

/** New arrivals are only called when they must rest or stop. */
function cueForNewcomers(w: Watched, was: Heard): Cue | null {
  const { signal } = w.now.stretch;
  return signal !== was.signal && !was.still && (signal === "rest" || signal === "stop") ? "arrivals" : null;
}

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

  const turnOn = useCallback(async () => {
    alarm.current ??= new Alarm();
    askForNotices();
    const awake = await alarm.current.wake();
    setAsleep(!awake);
    setOn(true);
    keep(true);
    const signals = watched.map((w) => w.now.signal);
    const now = FIRST.find((cue) => signals.includes(cue as Now["signal"]));
    if (now) alarm.current?.play(now);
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
      const was = before.get(w.key);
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
    let again: Cue | null = null;
    calls.forEach((call, i) => {
      const newcomers = watched.find((w) => w.key === call.crew)?.newcomers ?? false;
      if (call.later !== null && clock - call.later < NOT_YET_MS) return;
      const from = call.later === null ? call.since : call.later + NOT_YET_MS; // it insists, then calls every minute
      const last = Math.max(called.current.get(names[i]) ?? 0, call.later ?? call.since);
      if (clock - last < (!newcomers && clock - from < INSIST_FOR_MS ? AGAIN_MS : LATER_MS)) return;
      called.current.set(names[i], clock);
      if (again !== "stop") again = newcomers ? "arrivals" : "stop";
    });
    if (again) alarm.current?.play(again);
  }, [on, calls, clock, scope, watched]);
  useEffect(() => {
    if (!waiting) alarm.current?.hush();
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
      void turnOn();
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
