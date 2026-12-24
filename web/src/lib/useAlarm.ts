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

/** One stretch of the day, so that a change of signal sounds once however often the page redraws. */
const nameOf = (now: Now) => `${now.stretch.signal} ${now.stretch.start_min}`;
const resting = (now: Now) => now.stretch.signal === "stop" || now.stretch.reason === "break";

interface Heard {
  stretch: string;
  drink: number | null;
  resting: boolean;
  warned: string | null;
}

const heardOf = (now: Now, warned: string | null): Heard => ({
  stretch: nameOf(now),
  drink: now.signal === "drink" ? now.start_min : null,
  resting: resting(now),
  warned,
});

/**
 * Sounds each change of signal while it is on. A stop keeps sounding until somebody says that everyone has
 * stopped. `stopSoon` names the next stop once it is five minutes away, `clock` is this device's time, and
 * `about` says which crew it is.
 */
export function useAlarm(now: Now | null, stopSoon: string | null, clock: number, about: string) {
  const [on, setOn] = useState(wasOn);
  /** It is on and can't be heard: after a reload, a phone call or a locked screen, until somebody taps the page. */
  const [asleep, setAsleep] = useState(on);
  /** The stop that nobody has answered yet. */
  const [calling, setCalling] = useState<string | null>(null);
  const alarm = useRef<Alarm | null>(null);
  const heard = useRef<Heard | null>(null);
  const called = useRef({ since: 0, last: 0 });

  const turnOn = useCallback(async () => {
    alarm.current ??= new Alarm();
    askForNotices();
    const awake = await alarm.current.wake();
    setAsleep(!awake);
    setOn(true);
    keep(true);
    if (!now) return;
    heard.current = heardOf(now, null);
    if (now.signal !== "off") alarm.current?.play(now.signal);
  }, [now]);

  const turnOff = useCallback(() => {
    setOn(false);
    setAsleep(false);
    setCalling(null);
    keep(false);
    alarm.current?.hush();
  }, []);

  const test = useCallback(async (cue: Cue) => {
    alarm.current ??= new Alarm();
    await alarm.current.wake();
    alarm.current.play(cue);
  }, []);

  const answer = useCallback(() => {
    setCalling(null);
    alarm.current?.hush();
  }, []);

  useEffect(() => {
    if (!on || !now) return;
    const before = heard.current;
    const current = heardOf(now, stopSoon ?? before?.warned ?? null);
    heard.current = current;
    if (!before) return; // just opened: only a change sounds
    const sound = (cue: Cue) => {
      alarm.current?.play(cue);
      notice(cue === "soon" ? "Stop in five minutes" : SIGNAL_NAME[now.signal], about, cue === "stop");
    };
    if (current.stretch !== before.stretch) {
      setCalling(null);
      if (now.stretch.signal === "off") {
        if (!before.resting) sound("rest"); // the shift is over
      } else if (now.stretch.signal === "stop") {
        if (before.resting) return; // nobody is working: the ban begins during the break
        sound("stop");
        setCalling(current.stretch);
        called.current = { since: Date.now(), last: Date.now() };
      } else if (!(before.resting && now.stretch.signal === "rest")) {
        sound(now.stretch.signal);
      }
    } else if (current.drink !== null && current.drink !== before.drink) sound("drink");
    else if (stopSoon && stopSoon !== before.warned && now.stretch.signal === "work") sound("soon");
  }, [on, now, stopSoon, about]);

  // By the board's own clock, which keeps time in a background tab.
  useEffect(() => {
    if (!on || !calling) return;
    const { since, last } = called.current;
    if (Math.abs(clock - last) < (clock - since < INSIST_FOR_MS ? AGAIN_MS : LATER_MS)) return;
    called.current.last = clock;
    alarm.current?.play("stop");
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
  return { on, asleep: on && asleep, calling: calling !== null, turnOn, turnOff, test, answer };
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
