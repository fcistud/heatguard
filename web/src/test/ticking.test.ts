import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ticking } from "../lib/ticking";

let worker: { onmessage: (() => void) | null; terminate: () => void };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", function () {
    return (worker = { onmessage: null, terminate: vi.fn() });
  });
  URL.createObjectURL = () => "blob:clock";
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("goes by the worker while the page is hidden, and by the page's own timer otherwise", () => {
  const tick = vi.fn();
  const stop = ticking(500, tick);
  vi.advanceTimersByTime(1000);
  worker.onmessage?.();
  expect(tick).toHaveBeenCalledTimes(2);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  worker.onmessage?.();
  expect(tick).toHaveBeenCalledTimes(3);
  stop();
  expect(worker.terminate).toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(tick).toHaveBeenCalledTimes(3);
});

it("makes do without a worker", () => {
  vi.stubGlobal("Worker", function () {
    throw new Error("not allowed here");
  });
  const tick = vi.fn();
  const stop = ticking(500, tick);
  vi.advanceTimersByTime(1000);
  expect(tick).toHaveBeenCalledTimes(2);
  stop();
});
