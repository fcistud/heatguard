import { useCallback, useEffect, useRef, useState } from "react";
import { Alarm, askForNotices, notice } from "./alarm";
import type { Cue } from "./alarm";
import type { Now } from "./board";
import { SIGNAL_NAME } from "./lane";

const AGAIN_MS = 12_000;
const LATER_MS = 60_000;
const INSIST_FOR_MS = 120_000;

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

/** A crew on the board, with its task. */
export interface Watched {
  /** Another crew or task on the board is not a change of signal. */
  key: string;
  now: Now;
  /** The next stop, once it is five minutes away. */
  stopSoon: string | null;
  about: string;
  /** New arrivals, shown beside the crew. They have one sound of their own, for when they alone rest or stop. */
  aside: boolean;
}

/** One stretch of the day, so that a change of signal sounds once however often the page redraws. */
const nameOf = (now: Now) => `${now.stretch.signal} ${now.stretch.start_min}`;
const resting = (now: Now) => now.stretch.signal === "stop" || now.stretch.reason === "break";

interface Heard {
  stretch: string;
  drink: number | null;
  resting: boolean;
  warned: string | null;
}

const heardOf = ({ now, stopSoon }: Watched, before?: Heard): Heard => ({
  stretch: nameOf(now),
  drink: now.signal === "drink" ? now.start_min : null,
  resting: resting(now),
  warned: stopSoon ?? before?.warned ?? null,
});

/** What the crew on the board has to hear, if anything. */
function cueFor({ now, stopSoon }: Watched, before: Heard): Cue | null {
  const { signal } = now.stretch;
  if (nameOf(now) !== before.stretch) {
    if (signal === "off") return before.resting ? null : "rest"; // the shift is over
    // Nobody is working: the ban begins during the break, or the shift goes on with a rest.
    if (before.resting && signal !== "work") return null;
    return signal;
  }
  if (now.signal === "drink") return now.start_min === before.drink ? null : "drink";
  return stopSoon && stopSoon !== before.warned && signal === "work" ? "soon" : null;
}

/** New arrivals are only called when they must rest or stop and the crew beside them goes on. */
function cueAside({ now }: Watched, before: Heard, crew: Watched | undefined): Cue | null {
  const { signal } = now.stretch;
  if (nameOf(now) === before.stretch || before.resting || (signal !== "rest" && signal !== "stop")) return null;
  const beside = crew?.now.stretch.signal;
  return beside === signal || beside === "stop" ? null : "arrivals";
}

const TITLE = { soon: "Stop in five minutes", arrivals: "New arrivals" };

/**
 * Sounds each change of signal while it is on. A stop keeps sounding until somebody says that everyone has
 * stopped. `clock` is this device's time.
 */
export function useAlarm(watched: Watched[], clock: number) {
  const [on, setOn] = useState(wasOn);
  /** It is on and can't be heard: after a reload, a phone call or a locked screen, until somebody taps the page. */
  const [asleep, setAsleep] = useState(on);
  /** The crews with a stop that nobody has answered yet. */
  const [calling, setCalling] = useState<string[]>([]);
  const alarm = useRef<Alarm | null>(null);
  const heard = useRef(new Map<string, Heard>());
  const called = useRef(new Map<string, { since: number; last: number; aside: boolean }>());

  const turnOn = useCallback(async () => {
    alarm.current ??= new Alarm();
    askForNotices();
    const awake = await alarm.current.wake();
    setAsleep(!awake);
    setOn(true);
    keep(true);
    heard.current = new Map(watched.map((w) => [w.key, heardOf(w)]));
    const signal = watched.find((w) => !w.aside)?.now.signal;
    if (signal && signal !== "off") alarm.current?.play(signal);
  }, [watched]);

  const turnOff = useCallback(() => {
    setOn(false);
    setAsleep(false);
    setCalling([]);
    keep(false);
    alarm.current?.hush();
  }, []);

  const test = useCallback(async (cue: Cue) => {
    alarm.current ??= new Alarm();
    await alarm.current.wake();
    alarm.current.play(cue);
  }, []);

  const answer = useCallback((key: string) => {
    setCalling((c) => c.filter((k) => k !== key));
    alarm.current?.hush();
  }, []);

  useEffect(() => {
    if (!on) return;
    const before = heard.current;
    heard.current = new Map(watched.map((w) => [w.key, heardOf(w, before.get(w.key))]));
    const crew = watched.find((w) => !w.aside);
    const cues: Cue[] = [];
    const calls: string[] = [];
    for (const w of watched) {
      const was = before.get(w.key);
      const cue = was && (w.aside ? cueAside(w, was, crew) : cueFor(w, was)); // just opened: only a change sounds
      if (!cue) continue;
      cues.push(cue);
      const what = SIGNAL_NAME[w.now.signal];
      const stops = w.now.stretch.signal === "stop";
      notice(cue === "soon" ? TITLE.soon : cue === "arrivals" ? `${TITLE.arrivals}: ${what}` : what, w.about, stops);
      if (!stops) continue;
      calls.push(w.key);
      called.current.set(w.key, { since: Date.now(), last: Date.now(), aside: w.aside });
    }
    if (cues.length) alarm.current?.play(...cues);
    // A call is over when the stop is, and when another crew is on the board.
    const stopped = watched.filter((w) => w.now.stretch.signal === "stop").map((w) => w.key);
    setCalling((c) => {
      const still = c.filter((key) => stopped.includes(key) && !calls.includes(key));
      return calls.length || still.length < c.length ? [...still, ...calls] : c;
    });
  }, [on, watched]);

  // By the board's own clock, which keeps time in a background tab.
  useEffect(() => {
    if (!on) return;
    for (const key of calling) {
      const call = called.current.get(key);
      const soon = call && !call.aside && clock - call.since < INSIST_FOR_MS;
      if (!call || Math.abs(clock - call.last) < (soon ? AGAIN_MS : LATER_MS)) continue;
      if (calling.length > 1 && alarm.current?.busy) continue; // one at a time
      call.last = clock;
      alarm.current?.play(call.aside ? "arrivals" : "stop");
    }
  }, [on, calling, clock]);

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

  useAwakeScreen(on);
  return { on, asleep: on && asleep, calling, turnOn, turnOff, test, answer };
}

/** A screen that goes dark can take the sound with it. Not every browser can keep it on. */
function useAwakeScreen(on: boolean) {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let over = false;
    const hold = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then((l) => {
        if (over) void l.release();
        else lock = l;
      }, () => undefined);
    };
    hold();
    document.addEventListener("visibilitychange", hold); // hiding the page lets it go
    return () => {
      over = true;
      document.removeEventListener("visibilitychange", hold);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}
