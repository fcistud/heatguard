import { useCallback, useEffect, useRef, useState } from "react";
import { Alarm } from "./alarm";
import type { Cue } from "./alarm";
import type { Now } from "./board";

const AGAIN_MS = 12_000;
const LATER_MS = 60_000;
const INSIST_FOR_MS = 120_000;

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
 * stopped. `stopSoon` names the next stop once it is five minutes away.
 */
export function useAlarm(now: Now | null, stopSoon: string | null) {
  const [on, setOn] = useState(false);
  const [asleep, setAsleep] = useState(false);
  /** The stop that nobody has answered yet. */
  const [calling, setCalling] = useState<string | null>(null);
  const alarm = useRef<Alarm | null>(null);
  const heard = useRef<Heard | null>(null);

  const turnOn = useCallback(async () => {
    alarm.current ??= new Alarm();
    const awake = await alarm.current.wake();
    setAsleep(!awake);
    setOn(true);
    if (now && now.signal !== "off") {
      alarm.current.play(now.signal);
      heard.current = heardOf(now, null);
    }
  }, [now]);

  const turnOff = useCallback(() => {
    setOn(false);
    setCalling(null);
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
    const sound = (cue: Cue) => {
      alarm.current?.play(cue);
      setAsleep(!alarm.current?.awake);
    };
    if (current.stretch !== before?.stretch) {
      setCalling(null);
      if (now.stretch.signal === "off") {
        if (before && !before.resting) sound("rest"); // the shift is over
      } else if (now.stretch.signal === "stop") {
        if (before?.resting) return; // nobody is working: the ban begins during the break
        sound("stop");
        setCalling(current.stretch);
      } else if (!(before?.resting && now.stretch.signal === "rest")) {
        sound(now.stretch.signal);
      }
    } else if (current.drink !== null && current.drink !== before.drink) sound("drink");
    else if (stopSoon && stopSoon !== before.warned && now.stretch.signal === "work") sound("soon");
  }, [on, now, stopSoon]);

  useEffect(() => {
    if (!on || !calling) return;
    const since = Date.now();
    let timer = 0;
    const insist = () => {
      timer = window.setTimeout(() => {
        alarm.current?.play("stop");
        insist();
      }, Date.now() - since < INSIST_FOR_MS ? AGAIN_MS : LATER_MS);
    };
    insist();
    return () => window.clearTimeout(timer);
  }, [on, calling]);

  useEffect(() => () => {
    alarm.current?.close();
    alarm.current = null;
  }, []);

  useAwakeScreen(on);
  return { on, asleep, calling: calling !== null, turnOn, turnOff, test, answer };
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
