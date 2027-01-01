import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { LiveQuestion, LiveResponse } from "../types";
import { boardMinute, keepPromise } from "./board";
import { boardOf, covers, keep, keptAfter, keptFor, sameHours } from "./kept";
import { apart, earlier, since, tick } from "./useTick";
import type { Tick } from "./useTick";

const EVERY_MS = 5 * 60_000;
/** Without a connection, until it is back. */
const AGAIN_MS = 30_000;
const WAIT_MS = 400;
/** On a weak connection an answer can take a while. The kept timetable stands in from here on. */
const SLOW_MS = 2500;
const LATEST_MS = 20_000;
/** Opened again within this time, the board still keeps what it promised the crew before. */
const JUST_NOW_MS = 30 * 60_000;
/** Tomorrow's forecast moves slowly. */
const TOMORROW_MS = 2 * 3600e3;

interface State {
  answer: LiveResponse | null;
  /** The same answer without the time a crew has been promised, when it would call somebody back sooner. */
  eased: LiveResponse | null;
  /** When it was true, by this device's clocks. */
  at: Tick;
  /** The last attempt to refresh it failed: the board plays on from the timetable it has. */
  missed: boolean;
  /** The timetable is for other hours than the ones asked for, and there is no connection to change it. */
  otherHours: boolean;
  error: Error | null;
}

const NOTHING: State = { answer: null, eased: null, at: earlier(0), missed: false, otherHours: false, error: null };

/** A new forecast for the same question never calls a resting crew back before the time it was given. */
function takeOver(before: LiveResponse, after: LiveResponse): LiveResponse {
  if (!after.now || before.date !== after.date) return after;
  const minute = boardMinute(after.date, after.now);
  let changed = false;
  const lanes = after.lanes.map((lane) => {
    const was = before.lanes.find((l) => l.task === lane.task && l.new_arrivals === lane.new_arrivals);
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

/** The question can't be answered as it stands: a connection would not help. */
const refused = (e: Error) => e instanceof ApiError && e.kind === "http" && e.status < 500;

/** The answer, and the moment its clock was right: halfway between asking and hearing. */
async function askFor(question: LiveQuestion): Promise<{ answer: LiveResponse; at: Tick }> {
  const stop = new AbortController();
  const late = window.setTimeout(() => stop.abort(), LATEST_MS);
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
 * The board's answer, asked for again every five minutes. A replay is asked for once.
 *
 * Without a connection the board goes on with the timetable it has, or opens with the one this browser kept.
 */
export function useLive(question: LiveQuestion | null, now: Tick) {
  const [state, setState] = useState<State>(NOTHING);
  const turn = useRef(0);
  /** What is on the board, and the question it answers. */
  const shown = useRef<LiveResponse | null>(null);
  const answered = useRef<LiveQuestion | null>(null);
  const first = useRef(true);
  const key = question === null ? null : JSON.stringify(question);

  const ask = useCallback(async () => {
    if (key === null) return;
    const id = ++turn.current;
    const asked = JSON.parse(key) as LiveQuestion;
    const put = (next: State) => {
      shown.current = next.answer;
      setState(next);
    };

    /** Goes on with a timetable that still holds. False when there is none. */
    const standIn = () => {
      if (asked.replay) return answered.current !== null && JSON.stringify(answered.current) === key;
      const date = Date.now();
      const mine = answered.current && boardOf(answered.current) === boardOf(asked) ? answered.current : null;
      if (mine && shown.current && covers(shown.current, date)) {
        setState((s) => ({ ...s, missed: true, otherHours: !sameHours(mine.today, asked.today) }));
        return true;
      }
      const kept = keptFor(asked, date);
      if (!kept) return false;
      answered.current = { ...asked, today: kept.today };
      put({
        ...NOTHING, answer: kept.answer, at: earlier(kept.at), missed: true,
        otherHours: !sameHours(kept.today, asked.today),
      });
      return true;
    };

    const slow = window.setTimeout(() => {
      if (id === turn.current && !answered.current) standIn();
    }, SLOW_MS);
    try {
      const { answer, at } = await askFor(asked);
      if (id !== turn.current) return;
      const before = answered.current;
      const kept = before || asked.replay ? null : keptFor(asked, at.date);
      const told = before
        ? (onlyFresher(before, asked) ? shown.current : null)
        : kept && at.date - kept.at < JUST_NOW_MS && sameHours(kept.today, asked.today) ? kept.answer : null;
      const next = told ? takeOver(told, answer) : answer;
      answered.current = asked;
      put({ ...NOTHING, at, answer: next, eased: next === answer ? null : answer });
      if (!asked.replay) keep(asked, next, at.date);
    } catch (e) {
      if (id !== turn.current) return;
      const error = e instanceof Error ? e : new Error("Something went wrong.");
      if (!refused(error) && standIn()) return;
      answered.current = null;
      put({ ...NOTHING, error });
    } finally {
      window.clearTimeout(slow);
    }
  }, [key]);

  /** The supervisor calls the crew back before the time it was given. */
  const release = useCallback(() => setState((s) => {
    if (!s.eased) return s;
    shown.current = s.eased;
    return { ...s, answer: s.eased, eased: null };
  }), []);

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
      if (document.visibilityState === "visible" && (missed || since(at, tick()) > EVERY_MS)) void ask();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", ask);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", ask);
    };
  }, [ask, live, at, missed]);

  // Somebody set this device's clock, or it slept: what time it is at the site has to be asked again.
  const lost = live && state.answer !== null && apart(at, now);
  useEffect(() => {
    if (lost) void ask();
  }, [lost, ask]);

  const tomorrow = useTomorrow(live ? key : null, missed ? null : state.answer?.date ?? null, at.date);
  return { ...state, retry: ask, release, tomorrow };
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
    askFor(asked).then(({ answer }) => {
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
