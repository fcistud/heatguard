import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { LiveQuestion, LiveResponse } from "../types";
import { boardMinute } from "./board";
import { real, setRight } from "./clock";
import { begun, carryOn } from "./hour";
import { boardOf, covers, keep, keptAfter, keptFor, keptSince, putUp, sameHours, TIMETABLES_KEY } from "./kept";
import type { Kept } from "./kept";
import { laneKey } from "./lane";
import { useOthers } from "./useOthers";
import { apart, earlier, moved, since, tick } from "./useTick";
import type { Tick } from "./useTick";
import { withReading } from "./withReading";

const EVERY_MS = 5 * 60_000;
/** Without a connection, until it is back. */
const AGAIN_MS = 30_000;
const WAIT_MS = 400;
/** On a weak connection an answer can take a while. What this browser has stands in from here on. */
export const SLOW_MS = 2500;
const LATEST_MS = 20_000;
/** Opened again within this time, the board still keeps what it promised the crew before. */
const JUST_NOW_MS = 30 * 60_000;
/** Tomorrow's forecast moves slowly. */
const TOMORROW_MS = 2 * 3600e3;

/** Why there is no fresh answer: no connection, a server that has none for now, or a question it can't answer. */
export type Missed = "connection" | "server" | "question";

interface State {
  /** The site that it is for. */
  scope: string;
  /** What is on the board, and the question it answers. */
  answer: LiveResponse | null;
  question: LiveQuestion | null;
  /** The server's own answer, when it would call somebody back before the time they have been given. */
  eased: LiveResponse | null;
  /** When it was true, by this device's clocks. */
  at: Tick;
  /** When it was put up, in this window or another. */
  up: number;
  /** The last attempt to refresh it failed: the board plays on from the timetable it has. */
  missed: Missed | null;
  /** That timetable has other hours, or other tasks, than the ones asked for. */
  other: "hours" | "tasks" | null;
  error: Error | null;
}

const NOTHING: State = {
  scope: "", answer: null, question: null, eased: null, at: earlier(0), up: 0, missed: null, other: null, error: null,
};

/** What the crews have been told, and the question that it answers. */
type Told = Pick<Kept, "answer" | "question">;

/** Somebody took a reading or changed the hours: that counts at once. Anything else is only a fresher forecast. */
const onlyFresher = (before: LiveQuestion, after: LiveQuestion) =>
  boardOf(before) === boardOf(after) && sameHours(before.today, after.today) &&
  (after.reading === null || after.reading.at === before.reading?.at);

/**
 * A new answer in place of the one before it. In the same shift every crew's hour of work and rest goes on, and a
 * fresher forecast never calls a resting crew back before the time it was given.
 */
function takeOver(told: Told | null, asked: LiveQuestion, after: LiveResponse): Pick<State, "answer" | "eased"> {
  const { now, date, shift } = after;
  if (!told || now === null || told.answer.date !== date || told.answer.shift.start_min !== shift.start_min) {
    return { answer: begun(after, now === null ? 0 : boardMinute(date, now)), eased: null };
  }
  const minute = boardMinute(date, now);
  const answer = carryOn(told.answer, after, minute, { promised: onlyFresher(told.question, asked) });
  const held = answer.lanes.some((l) => l.stretches.some((s) => s.held && s.end_min > minute));
  return { answer, eased: held ? after : null };
}

export function missedBy(e: unknown): Missed {
  if (!(e instanceof ApiError)) return "server";
  if (e.kind === "network") return "connection";
  return e.status === 400 || e.status === 422 ? "question" : "server";
}

interface Heard {
  answer: LiveResponse;
  /** The moment its clock was right: halfway between asking and hearing. */
  at: Tick;
}

export async function askFor(question: LiveQuestion, latestMs = LATEST_MS): Promise<Heard> {
  const stop = new AbortController();
  const late = window.setTimeout(() => stop.abort(), latestMs);
  const sent = tick();
  try {
    const answer = await api.live(question, stop.signal);
    const heard = tick();
    return { answer, at: { date: (sent.date + heard.date) / 2, count: (sent.count + heard.count) / 2 } };
  } finally {
    window.clearTimeout(late);
  }
}

/**
 * The board's answer for the site `scope`, asked for again every five minutes. A replay is asked for once.
 *
 * Without an answer the board goes on with the timetable it has, or opens with the one this browser kept.
 */
export function useLive(scope: string, question: LiveQuestion | null, now: Tick) {
  const [state, setState] = useState<State>(NOTHING);
  /** The same, for an answer that comes in later. */
  const shown = useRef(state);
  const turn = useRef(0);
  const first = useRef(true);
  const key = question === null ? null : JSON.stringify(question);
  /** The site that is open when an answer comes in. */
  const open = useRef(scope);
  useEffect(() => {
    open.current = scope;
  }, [scope]);

  const put = useCallback((next: State) => {
    if (open.current !== scope) return;
    shown.current = { ...next, scope };
    setState(shown.current);
  }, [scope]);

  /** Goes on from what another window on this site has put up since: the crews there see one board. */
  const follow = useCallback(() => {
    const { scope: mine, answer, at, up, missed } = shown.current;
    const now = tick();
    if (key === null || mine !== scope || !answer || answer.now === null || apart(at, now)) return;
    const kept = keptSince(scope, JSON.parse(key) as LiveQuestion, answer, up);
    if (!kept) return;
    put({
      ...NOTHING, answer: kept.answer, question: kept.question, eased: kept.eased ?? null, up: putUp(kept),
      at: { date: kept.at, count: now.count - (now.date - kept.at) }, missed: missed === "question" ? null : missed,
    });
  }, [key, scope, put]);
  useOthers(TIMETABLES_KEY, follow);
  useEffect(follow, [follow]);

  /** Goes on with a timetable that still holds, and with what the meter on site says. False when there is none. */
  const standIn = useCallback((asked: LiveQuestion, missed: Missed, error: Error | null = null): boolean => {
    const mine = shown.current.scope === scope ? shown.current : NOTHING;
    if (asked.replay) return mine.question !== null && JSON.stringify(mine.question) === JSON.stringify(asked);
    const date = real();
    let { answer, question: answered, at, up, eased } = mine;
    if (!answer || !answered || answered.replay || !covers(answer, date)) {
      const kept = keptFor(scope, asked, date);
      if (!kept) return false;
      [answer, answered, at, up, eased] = [kept.answer, kept.question, earlier(kept.at), putUp(kept), kept.eased ?? null];
    }
    const { reading } = asked;
    if (reading && reading.at !== answered.reading?.at) {
      answer = withReading(answer, real(at.date), reading);
      answered = { ...answered, reading };
      eased = null;
      up = Date.now();
      keep(scope, answered, answer, at.date);
    }
    const other = boardOf(answered) !== boardOf(asked) ? "tasks" : sameHours(answered.today, asked.today) ? null : "hours";
    put({ scope, answer, question: answered, eased, at, up, missed, other, error });
    return true;
  }, [scope, put]);

  const ask = useCallback(async () => {
    if (key === null) return;
    const id = ++turn.current;
    const asked = JSON.parse(key) as LiveQuestion;
    const mine = () => (shown.current.scope === scope ? shown.current : NOTHING);

    const told = (at: number): Told | null => {
      const { answer, question: answered } = mine();
      if (answer && answered) return { answer, question: answered };
      const kept = asked.replay ? null : keptFor(scope, asked, real(at));
      return kept?.scope === scope && at - kept.at < JUST_NOW_MS ? kept : null;
    };

    const slow = window.setTimeout(() => {
      if (id === turn.current && !mine().answer) standIn(asked, "connection");
    }, SLOW_MS);
    try {
      const { answer, at } = await askFor(asked);
      if (id !== turn.current) return;
      follow(); // this window may have slept while another went on
      const next = takeOver(told(at.date), asked, answer);
      put({ ...NOTHING, question: asked, at, up: Date.now(), ...next });
      if (!asked.replay) keep(scope, asked, next.answer!, at.date, next.eased);
    } catch (e) {
      if (id !== turn.current) return;
      const error = e instanceof Error ? e : new Error("Something went wrong.");
      const missed = missedBy(error);
      if (!standIn(asked, missed, missed === "question" ? error : null)) put({ ...NOTHING, error });
    } finally {
      window.clearTimeout(slow);
    }
  }, [key, scope, put, follow, standIn]);

  /** The supervisor calls these crews back before the time they were given. */
  const release = useCallback((keys: string[], minute: number) => {
    const { answer, eased, question: answered, at } = shown.current;
    if (!answer || !eased || !answered || shown.current.scope !== scope) return;
    const { lanes } = carryOn(answer, eased, minute);
    const freed = (key: string) => (keys.includes(key) ? lanes.find((l) => laneKey(l) === key) : undefined);
    const next = { ...answer, lanes: answer.lanes.map((l) => freed(laneKey(l)) ?? l) };
    put({ ...shown.current, answer: next, up: Date.now() });
    if (!answered.replay) keep(scope, answered, next, at.date, eased); // or a reload would stop them again
  }, [scope, put]);

  /** Puts up an answer that somebody has looked at first. Whatever is still on its way knows nothing of it. */
  const take = useCallback((asked: LiveQuestion, { answer, at }: Heard) => {
    if (open.current === scope) turn.current++;
    const { answer: before, question: answered } = shown.current.scope === scope ? shown.current : NOTHING;
    const next = takeOver(before && answered ? { answer: before, question: answered } : null, asked, answer);
    put({ ...NOTHING, question: asked, at, up: Date.now(), ...next });
    keep(scope, asked, next.answer!, at.date, next.eased);
  }, [scope, put]);
  /** Does what this browser can with a question that got no answer. */
  const goOn = useCallback((asked: LiveQuestion, missed: Missed) => {
    if (open.current !== scope) return false;
    turn.current++;
    return standIn(asked, missed);
  }, [scope, standIn]);

  useEffect(() => {
    const timer = window.setTimeout(ask, first.current ? 0 : WAIT_MS);
    first.current = false;
    return () => window.clearTimeout(timer);
  }, [ask]);

  const live = question !== null && !question.replay;
  // Another site's answer is no answer for this one.
  const mine = state.scope === scope ? state : NOTHING;
  const { at, missed, error } = mine;
  const hurry = missed === "connection" || missed === "server" || (error !== null && missedBy(error) !== "question");
  useEffect(() => {
    if (!live) return;
    const poll = window.setInterval(ask, hurry ? AGAIN_MS : EVERY_MS);
    // A device that slept, or lost its connection, catches up as soon as it is back.
    const back = () => {
      if (document.visibilityState !== "visible") return;
      follow();
      if (hurry || since(at, tick()) > EVERY_MS) void ask();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", ask);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", ask);
    };
  }, [ask, follow, live, at, hurry]);

  // Somebody set this device's clock, or it slept: what time it is at the site has to be asked again. The board waits
  // for that a moment, so that a clock set wrong never puts a stop on it that nobody has to make.
  const lost = live && mine.answer !== null && apart(at, now);
  const [doubt, setDoubt] = useState<{ at: Tick; from: number } | null>(null);
  if (lost && doubt?.at !== at) setDoubt({ at, from: now.count });
  useEffect(() => {
    if (!lost) return;
    const { answer, question: answered, eased } = shown.current;
    const by = moved(at, tick());
    if (answer && answered && setRight(by)) { // no doubt then: nothing has changed on site
      put({ ...shown.current, at: { ...at, date: at.date + by }, up: Date.now() });
      keep(scope, answered, answer, at.date + by, eased);
    }
    void ask();
  }, [lost, at, ask, put, scope]);
  const unsure = lost && missed === null && doubt?.at === at && now.count - doubt.from < SLOW_MS;

  const tomorrow = useTomorrow(scope, live ? key : null, missed ? null : mine.answer?.date ?? null, at.date);
  return {
    ...mine, retry: ask, release, take, goOn, tomorrow,
    /** How old the answer is, in milliseconds. */
    age: unsure ? now.count - at.count : since(at, now),
  };
}

/** Tomorrow's timetable, fetched in good time, for a morning without a connection and for the end of today's shift. */
function useTomorrow(scope: string, key: string | null, date: string | null, at: number): LiveResponse | null {
  const [found, setFound] = useState<{ board: string; answer: LiveResponse } | null>(null);
  const question = key === null ? null : (JSON.parse(key) as LiveQuestion);
  const board = question && scope + boardOf(question);
  useEffect(() => {
    if (key === null || date === null) return;
    const asked: LiveQuestion = {
      ...(JSON.parse(key) as LiveQuestion), today: null, reading: null, new_arrivals_from: null, days_ahead: 1,
    };
    const kept = keptAfter(scope, asked, date);
    if (kept) setFound({ board: scope + boardOf(asked), answer: kept.answer });
    if (kept && Date.now() - kept.at < TOMORROW_MS) return;
    let over = false;
    askFor(asked).then(({ answer }) => {
      if (over) return;
      keep(scope, asked, answer, Date.now());
      setFound({ board: scope + boardOf(asked), answer });
    }, () => undefined); // it is asked for again with the next forecast
    return () => {
      over = true;
    };
  }, [scope, key, date, at]);
  return found && found.board === board ? found.answer : null;
}
