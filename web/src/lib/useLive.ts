import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { LiveQuestion, LiveResponse } from "../types";
import { boardMinute, keepPromise } from "./board";
import { real } from "./clock";
import { boardOf, covers, keep, keptAfter, keptFor, sameHours } from "./kept";
import { laneKey } from "./lane";
import { apart, earlier, since, tick } from "./useTick";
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
  /** The same answer without the time a crew has been promised, when it would call somebody back sooner. */
  eased: LiveResponse | null;
  /** When it was true, by this device's clocks. */
  at: Tick;
  /** The last attempt to refresh it failed: the board plays on from the timetable it has. */
  missed: Missed | null;
  /** That timetable has other hours, or other tasks, than the ones asked for. */
  other: "hours" | "tasks" | null;
  error: Error | null;
}

const NOTHING: State = {
  scope: "", answer: null, question: null, eased: null, at: earlier(0), missed: null, other: null, error: null,
};

/** A new forecast for the same question never calls a resting crew back before the time it was given. */
function takeOver(before: LiveResponse, after: LiveResponse): LiveResponse {
  if (!after.now || before.date !== after.date) return after;
  const minute = boardMinute(after.date, after.now);
  let changed = false;
  const lanes = after.lanes.map((lane) => {
    const was = before.lanes.find((l) => laneKey(l) === laneKey(lane));
    const kept = was ? keepPromise(was, lane, minute, after.drink_minutes) : lane;
    changed ||= kept !== lane;
    return kept;
  });
  return changed ? { ...after, lanes } : after;
}

/** Somebody took a reading or changed the hours: that counts at once. Anything else is only a fresher forecast. */
const onlyFresher = (before: LiveQuestion, after: LiveQuestion) =>
  boardOf(before) === boardOf(after) && sameHours(before.today, after.today) &&
  (after.reading === null || after.reading.at === before.reading?.at);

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

  const put = useCallback((next: State) => {
    shown.current = { ...next, scope };
    setState(shown.current);
  }, [scope]);

  /** Goes on with a timetable that still holds, and with what the meter on site says. False when there is none. */
  const standIn = useCallback((asked: LiveQuestion, missed: Missed, error: Error | null = null): boolean => {
    const mine = shown.current.scope === scope ? shown.current : NOTHING;
    if (asked.replay) return mine.question !== null && JSON.stringify(mine.question) === JSON.stringify(asked);
    const date = real();
    let { answer, question: answered, at, eased } = mine;
    if (!answer || !answered || answered.replay || !covers(answer, date)) {
      const kept = keptFor(scope, asked, date);
      if (!kept) return false;
      [answer, answered, at, eased] = [kept.answer, kept.question, earlier(kept.at), null];
    }
    const { reading } = asked;
    if (reading && reading.at !== answered.reading?.at) {
      answer = withReading(answer, real(at.date), reading);
      answered = { ...answered, reading };
      eased = null;
      keep(scope, answered, answer, at.date);
    }
    const other = boardOf(answered) !== boardOf(asked) ? "tasks" : sameHours(answered.today, asked.today) ? null : "hours";
    put({ scope, answer, question: answered, eased, at, missed, other, error });
    return true;
  }, [scope, put]);

  const ask = useCallback(async () => {
    if (key === null) return;
    const id = ++turn.current;
    const asked = JSON.parse(key) as LiveQuestion;
    const mine = () => (shown.current.scope === scope ? shown.current : NOTHING);

    /** What the crews have been told, if this is the same board with a fresher forecast. */
    const told = (at: number): LiveResponse | null => {
      const before = mine();
      if (before.answer && before.question) return onlyFresher(before.question, asked) ? before.answer : null;
      const kept = asked.replay ? null : keptFor(scope, asked, real(at));
      return kept?.scope === scope && at - kept.at < JUST_NOW_MS && onlyFresher(kept.question, asked) ? kept.answer : null;
    };

    const slow = window.setTimeout(() => {
      if (id === turn.current && !mine().answer) standIn(asked, "connection");
    }, SLOW_MS);
    try {
      const { answer, at } = await askFor(asked);
      if (id !== turn.current) return;
      const before = told(at.date);
      const next = before ? takeOver(before, answer) : answer;
      put({ ...NOTHING, question: asked, at, answer: next, eased: next === answer ? null : answer });
      if (!asked.replay) keep(scope, asked, next, at.date);
    } catch (e) {
      if (id !== turn.current) return;
      const error = e instanceof Error ? e : new Error("Something went wrong.");
      const missed = missedBy(error);
      if (!standIn(asked, missed, missed === "question" ? error : null)) put({ ...NOTHING, error });
    } finally {
      window.clearTimeout(slow);
    }
  }, [key, scope, put, standIn]);

  /** The supervisor calls these crews back before the time they were given. */
  const release = useCallback((keys: string[]) => {
    const { answer, eased, question: answered, at } = shown.current;
    if (!answer || !eased || !answered || shown.current.scope !== scope) return;
    const freed = (key: string) => (keys.includes(key) ? eased.lanes.find((l) => laneKey(l) === key) : undefined);
    const next = { ...answer, lanes: answer.lanes.map((l) => freed(laneKey(l)) ?? l) };
    put({ ...shown.current, answer: next });
    if (!answered.replay) keep(scope, answered, next, at.date); // or a reload would stop them again
  }, [scope, put]);

  /** Puts up an answer that somebody has looked at first. Whatever is still on its way knows nothing of it. */
  const take = useCallback((asked: LiveQuestion, { answer, at }: Heard) => {
    turn.current++;
    put({ ...NOTHING, question: asked, answer, at });
    keep(scope, asked, answer, at.date);
  }, [scope, put]);
  /** Does what this browser can with a question that got no answer. */
  const goOn = useCallback((asked: LiveQuestion, missed: Missed) => {
    turn.current++;
    return standIn(asked, missed);
  }, [standIn]);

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
      if (document.visibilityState === "visible" && (hurry || since(at, tick()) > EVERY_MS)) void ask();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", ask);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", ask);
    };
  }, [ask, live, at, hurry]);

  // Somebody set this device's clock, or it slept: what time it is at the site has to be asked again.
  const lost = live && mine.answer !== null && apart(at, now);
  useEffect(() => {
    if (lost) void ask();
  }, [lost, ask]);

  const tomorrow = useTomorrow(scope, live ? key : null, missed ? null : mine.answer?.date ?? null, at.date);
  return { ...mine, retry: ask, release, take, goOn, tomorrow };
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
