import { useCallback, useEffect, useRef, useState } from "react";

const WAIT_MS = 400;

/**
 * Ask the server whenever the question changes, once typing pauses. The last answer stays up
 * while the next one is worked out, and an answer that arrives late is dropped.
 */
export function useAnswer<Q, A>(question: Q | null, ask: (question: Q) => Promise<A>) {
  const [answer, setAnswer] = useState<A | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const asked = useRef(0);
  const first = useRef(true);
  const key = question === null ? null : JSON.stringify(question);

  useEffect(() => {
    const id = ++asked.current;
    if (key === null) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(() => {
      ask(JSON.parse(key) as Q)
        .then((a) => {
          if (id !== asked.current) return;
          setAnswer(a);
          setError(null);
        })
        .catch((e: unknown) => {
          if (id !== asked.current) return;
          // An old plan beside a new question would mislead, so it goes.
          setAnswer(null);
          setError(e instanceof Error ? e : new Error("Something went wrong."));
        })
        .finally(() => {
          if (id === asked.current) setLoading(false);
        });
    }, first.current ? 0 : WAIT_MS);
    first.current = false;
    return () => window.clearTimeout(timer);
  }, [key, ask, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { answer, error, loading, retry };
}
