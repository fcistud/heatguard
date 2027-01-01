import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, api } from "../api";
import { real } from "../lib/clock";
import { DEFAULT_FORM, liveQuestion } from "../lib/question";

const replies = (body: string, init?: ResponseInit) =>
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(body, init)));

describe("ApiError parse_error", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("raises typed parse_error when success-path JSON is invalid", async () => {
    replies("<html>");
    await expect(api.sites()).rejects.toEqual(
      expect.objectContaining({
        name: "ApiError",
        kind: "parse_error",
        status: 200,
      }),
    );
  });

  it("keeps http kind for non-OK responses", async () => {
    replies('{"detail": "down"}', { status: 503 });
    try {
      await api.sites();
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).kind).toBe("http");
      expect((e as ApiError).status).toBe(503);
    }
  });

  it("defaults kind to network when status is 0 and kind is omitted", () => {
    const err = new ApiError("offline", 0);
    expect(err.kind).toBe("network");
    expect(new ApiError("boom", 500).kind).toBe("http");
    expect(new ApiError("parse", 200, "parse_error").kind).toBe("parse_error");
  });

  it("takes the real time from every answer, and leaves a clock that is right alone", async () => {
    const ask = () => api.live(liveQuestion(DEFAULT_FORM)).catch(() => undefined);
    const said = async (ahead_ms: number, status = 200, get: () => Promise<unknown> = ask) => {
      replies("{}", { status, headers: { Date: new Date(Date.now() + ahead_ms).toUTCString() } });
      await get();
      return Math.round((real(0) / 3600e3) * 100) / 100;
    };
    expect(await said(12 * 3600e3)).toBe(12);
    expect(localStorage.getItem("heatguard-clock")).not.toBeNull();
    replies("{}"); // no time in it: what is known still holds
    await ask();
    expect(real(0)).toBeGreaterThan(11 * 3600e3);
    expect(await said(-48 * 3600e3, 200, api.sites)).toBe(12); // this one may come from a cache
    expect(await said(-3600e3, 503)).toBe(-1);
    expect(await said(20_000)).toBe(0);
    expect(localStorage.getItem("heatguard-clock")).toBeNull();
  });
});
