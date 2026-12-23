import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { LiveQuestion, LiveResponse } from "../types";
import { boardMinute, keepPromise } from "./board";

const EVERY_MS = 5 * 60_000;
const WAIT_MS = 400;

interface State {
  answer: LiveResponse | null;
  /** When it arrived, by this device's clock. */
  at: number;
  /** The last attempt to refresh it failed: the board plays on from the timetable it has. */
  missed: boolean;
  error: Error | null;
}

const NOTHING: State = { answer: null, at: 0, missed: false, error: null };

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

/** The board's answer, asked for again every five minutes. A replay is asked for once. */
export function useLive(question: LiveQuestion | null) {
  const [state, setState] = useState<State>(NOTHING);
  const [loading, setLoading] = useState(false);
  const turn = useRef(0);
  const answered = useRef<string | null>(null);
  const first = useRef(true);
  const key = question === null ? null : JSON.stringify(question);

  const ask = useCallback(async () => {
    if (key === null) return;
    const id = ++turn.current;
    setLoading(true);
    try {
      const answer = await api.live(JSON.parse(key) as LiveQuestion);
      if (id !== turn.current) return;
      const again = answered.current === key;
      answered.current = key;
      setState((s) => ({
        answer: again && s.answer ? takeOver(s.answer, answer) : answer, at: Date.now(), missed: false, error: null,
      }));
    } catch (e) {
      if (id !== turn.current) return;
      const error = e instanceof Error ? e : new Error("Something went wrong.");
      // The timetable for this question still holds. One for another site or other hours does not.
      if (answered.current === key) setState((s) => ({ ...s, missed: true }));
      else {
        answered.current = null;
        setState({ ...NOTHING, error });
      }
    } finally {
      if (id === turn.current) setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    const timer = window.setTimeout(ask, first.current ? 0 : WAIT_MS);
    first.current = false;
    return () => window.clearTimeout(timer);
  }, [ask]);

  const live = question !== null && !question.replay;
  const { at } = state;
  useEffect(() => {
    if (!live) return;
    const poll = window.setInterval(ask, EVERY_MS);
    // A device that slept, or lost its connection, catches up as soon as it is back.
    const back = () => {
      if (document.visibilityState === "visible" && Date.now() - at > EVERY_MS) void ask();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", ask);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", ask);
    };
  }, [ask, live, at]);

  return { ...state, loading, retry: ask };
}
