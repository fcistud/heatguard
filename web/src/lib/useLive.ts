import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { LiveQuestion, LiveResponse } from "../types";
import { boardMinute, keepPromise } from "./board";
import { boardOf, covers, keep, keptAfter, keptFor, sameHours } from "./kept";

const EVERY_MS = 5 * 60_000;
/** Without a connection, until it is back. */
const AGAIN_MS = 30_000;
const WAIT_MS = 400;
/** On a weak connection an answer can take a minute. The kept timetable stands in from here on. */
const SLOW_MS = 2500;
const LATEST_MS = 25_000;
/** Tomorrow's forecast moves slowly. */
const TOMORROW_MS = 2 * 3600e3;

interface State {
  answer: LiveResponse | null;
  /** When it arrived, by this device's clock. */
  at: number;
  /** The last attempt to refresh it failed: the board plays on from the timetable it has. */
  missed: boolean;
  /** The timetable is for other hours than the ones asked for, and there is no connection to change it. */
  otherHours: boolean;
  error: Error | null;
}

const NOTHING: State = { answer: null, at: 0, missed: false, otherHours: false, error: null };

/** A new forecast for the same question never calls a resting crew back early. */
function takeOver(before: LiveResponse, after: LiveResponse): LiveResponse {
  if (!after.now || before.date !== after.date) return after;
  const minute = boardMinute(after.date, after.now);
  return {
    ...after,
    lanes: after.lanes.map((lane) => {
      const was = before.lanes.find((l) => l.task === lane.task && l.new_arrivals === lane.new_arrivals);
      return was ? keepPromise(was, lane, minute) : lane;
    }),
  };
}

/** Somebody took a reading or changed the hours: that counts at once. Anything else is only a fresher forecast. */
const onlyFresher = (before: LiveQuestion, after: LiveQuestion) =>
  boardOf(before) === boardOf(after) && sameHours(before.today, after.today) &&
  (after.reading === null || after.reading.at === before.reading?.at);

/** The question can't be answered as it stands: a connection would not help. */
const refused = (e: Error) => e instanceof ApiError && e.kind === "http" && e.status < 500;

async function askFor(question: LiveQuestion): Promise<LiveResponse> {
  const stop = new AbortController();
  const late = window.setTimeout(() => stop.abort(), LATEST_MS);
  try {
    return await api.live(question, stop.signal);
  } finally {
    window.clearTimeout(late);
  }
}

/**
 * The board's answer, asked for again every five minutes. A replay is asked for once.
 *
 * Without a connection the board goes on with the timetable it has, or opens with the one this browser kept.
 */
export function useLive(question: LiveQuestion | null) {
  const [state, setState] = useState<State>(NOTHING);
  const [loading, setLoading] = useState(false);
  const turn = useRef(0);
  /** What the timetable on the board was the answer to. */
  const answered = useRef<LiveQuestion | null>(null);
  const first = useRef(true);
  const key = question === null ? null : JSON.stringify(question);

  const ask = useCallback(async () => {
    if (key === null) return;
    const id = ++turn.current;
    const asked = JSON.parse(key) as LiveQuestion;

    /** Goes on with a timetable that still holds. False when there is none. */
    const standIn = () => {
      if (asked.replay) return answered.current !== null && JSON.stringify(answered.current) === key;
      const now = Date.now();
      const shown = answered.current && boardOf(answered.current) === boardOf(asked) ? answered.current : null;
      const kept = keptFor(asked, now);
      if (!shown && !kept) return false;
      setState((s) => {
        if (shown && s.answer && covers(s.answer, now)) {
          return { ...s, missed: true, otherHours: !sameHours(shown.today, asked.today) };
        }
        if (!kept) return shown ? { ...s, missed: true } : s;
        return {
          answer: kept.answer, at: kept.at, missed: true, otherHours: !sameHours(kept.today, asked.today), error: null,
        };
      });
      if (!shown && kept) answered.current = { ...asked, today: kept.today };
      return true;
    };

    setLoading(true);
    const slow = window.setTimeout(() => {
      if (id === turn.current && !answered.current) standIn();
    }, SLOW_MS);
    try {
      const answer = await askFor(asked);
      if (id !== turn.current) return;
      const before = answered.current;
      answered.current = asked;
      const at = Date.now();
      setState((s) => ({
        ...NOTHING, at, answer: before && s.answer && onlyFresher(before, asked) ? takeOver(s.answer, answer) : answer,
      }));
      if (!asked.replay) keep(asked, answer, at);
    } catch (e) {
      if (id !== turn.current) return;
      const error = e instanceof Error ? e : new Error("Something went wrong.");
      if (!refused(error) && standIn()) return;
      answered.current = null;
      setState({ ...NOTHING, error });
    } finally {
      window.clearTimeout(slow);
      if (id === turn.current) setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    const timer = window.setTimeout(ask, first.current ? 0 : WAIT_MS);
    first.current = false;
    return () => window.clearTimeout(timer);
  }, [ask]);

  const live = question !== null && !question.replay;
  const { at, missed } = state;
  useEffect(() => {
    if (!live) return;
    const poll = window.setInterval(ask, missed ? AGAIN_MS : EVERY_MS);
    // A device that slept, or lost its connection, catches up as soon as it is back.
    const back = () => {
      if (document.visibilityState === "visible" && (missed || Date.now() - at > EVERY_MS)) void ask();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", ask);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", ask);
    };
  }, [ask, live, at, missed]);

  const tomorrow = useTomorrow(live ? key : null, missed ? null : state.answer?.date ?? null, at);
  return { ...state, loading, retry: ask, tomorrow };
}

/** Tomorrow's timetable, fetched in good time, for a morning without a connection and for the end of today's shift. */
function useTomorrow(key: string | null, date: string | null, at: number): LiveResponse | null {
  const [found, setFound] = useState<{ board: string; answer: LiveResponse } | null>(null);
  const question = key === null ? null : (JSON.parse(key) as LiveQuestion);
  const board = question && boardOf(question);
  useEffect(() => {
    if (key === null || date === null) return;
    const asked: LiveQuestion = {
      ...(JSON.parse(key) as LiveQuestion), today: null, reading: null, new_arrivals_from: null, days_ahead: 1,
    };
    const kept = keptAfter(asked, date);
    if (kept) setFound({ board: kept.board, answer: kept.answer });
    if (kept && Date.now() - kept.at < TOMORROW_MS) return;
    let over = false;
    askFor(asked).then((answer) => {
      if (over) return;
      keep(asked, answer, Date.now());
      setFound({ board: boardOf(asked), answer });
    }, () => undefined); // it is asked for again with the next forecast
    return () => {
      over = true;
    };
  }, [key, date, at]);
  return found && found.board === board ? found.answer : null;
}
