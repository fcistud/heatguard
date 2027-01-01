import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../api";
import { LiveView } from "../components/live/LiveView";
import { DEFAULT_FORM } from "../lib/question";
import type { LiveResponse } from "../types";
import { liveAnswer, replayAnswer } from "./fixtures/answers";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, live: vi.fn() } };
});
const live = vi.mocked(api.live);

/** Enough of the browser's sound to count what is played. */
const tones: { type: string; pitch: number }[] = [];
/** What the browser says about sound: a page that was just loaded has to wait for a tap. */
let sound: "running" | "suspended" = "running";
class FakeAudio {
  get state() {
    return sound;
  }
  currentTime = 0;
  destination = {};
  resume = () => Promise.resolve();
  close = () => Promise.resolve();
  createDynamicsCompressor = () => ({ connect: () => undefined });
  createGain = () => ({
    gain: { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined },
    connect: (next: unknown) => next,
  });
  createOscillator = () => {
    const tone = { type: "", frequency: { value: 0 }, connect: (next: unknown) => next, stop: () => undefined,
      start: () => { if (sound === "running") tones.push({ type: tone.type, pitch: tone.frequency.value }); } };
    return tone;
  };
}
/** The stop's own sound is the only one with a square wave. */
const played = () => tones.splice(0);

/** In half minutes, so that the page redraws on the way as it would in a browser. */
async function minutes(n: number) {
  for (let i = 0; i < n * 2; i++) await act(() => vi.advanceTimersByTimeAsync(30_000));
}
/** Long enough for a changed question to be asked and answered. */
async function settle() {
  for (let i = 0; i < 3; i++) await act(() => vi.advanceTimersByTimeAsync(500));
}
/** The server answers with the time at the site, which moves on with the test's clock, and for tomorrow when asked. */
function serve(answer: LiveResponse) {
  live.mockImplementation(async ({ days_ahead }) => {
    const at = new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 19);
    const date = new Date(Date.parse(answer.date) + days_ahead * 864e5).toISOString().slice(0, 10);
    return structuredClone(answer.now ? { ...answer, date, now: `${at}+04:00` } : answer);
  });
}
const offline = () => live.mockRejectedValue(new ApiError("Could not reach the HeatGuard API.", 0));
/** The questions about today, the last one first. */
const asked = () => live.mock.calls.map(([question]) => question).filter((q) => !q.days_ahead).reverse();
const heat = () => screen.getByRole("region", { name: "Heat at the site" }).textContent?.replaceAll("\u00a0", " ");
const word = () => document.querySelector(".board-word")?.textContent;
const tile = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".tiles li")].find((li) => li.textContent?.startsWith(name))!;

async function show(time: string | null, change: (answer: LiveResponse) => void = () => undefined, replay = "2025-05-17") {
  const answer = time ? liveAnswer(time) : replayAnswer();
  change(answer);
  if (time) vi.setSystemTime(new Date(`2025-05-17T${time}+04:00`));
  serve(answer);
  const onReplay = vi.fn();
  const view = render(
    <LiveView form={DEFAULT_FORM} onChange={vi.fn()} replay={time ? null : replay} onReplay={onReplay} />,
  );
  await settle();
  return { ...view, onReplay };
}

describe("LiveView", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", FakeAudio);
    localStorage.clear();
    live.mockReset();
    tones.length = 0;
    sound = "running";
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("says what the crew does now, what comes next, and at what heat", async () => {
    await show("06:10:00");
    expect(word()).toBe("Work");
    expect(screen.getByText("Rest at 06:45")).toBeInTheDocument();
    expect(tile("Work")).toHaveTextContent("NowUntil 06:45");
    expect(tile("Drink")).toHaveTextContent("06:18in 8 min");
    expect(tile("Rest")).toHaveTextContent("06:45in 35 min");
    expect(tile("Stop")).toHaveTextContent("10:00Too hot, in 3 h 50 min");
    expect(heat()).toContain("Heat in the sun now25.6 °C WBGT");
    expect(heat()).toContain("Forecast for the site from 05:55, renewed every hour. Usually within 2 °C.");
    expect(document.title).toBe("Work until 06:45 | HeatGuard");
  });

  it("changes with the clock at the site", async () => {
    await show("06:17:30");
    expect(word()).toBe("Work");
    await minutes(1);
    expect(word()).toBe("Drink");
    expect(tile("Back to work")).toHaveTextContent("06:20in 2 min");
    await minutes(2);
    expect(word()).toBe("Work");
    await minutes(25);
    expect(word()).toBe("Rest");
    expect(screen.getByText("Work again at 07:00")).toBeInTheDocument();
  });

  it("shows the signal in the crew's languages, and says which words are drafts", async () => {
    await show("10:10:00");
    expect(word()).toBe("Stop");
    expect(screen.getByText("توقفوا عن العمل")).toHaveAttribute("dir", "rtl");
    expect(screen.getByText("काम रोकें")).toHaveAttribute("lang", "hi");
    expect(screen.getByText(/words are drafts/)).toBeInTheDocument();
  });

  it("puts any task on the board", async () => {
    await show("10:10:00");
    expect(word()).toBe("Stop");
    fireEvent.click(screen.getByRole("button", { name: /^Snagging/ }));
    expect(word()).toBe("Work");
    expect(screen.getByText(/^Snagging, by the WBGT/)).toBeInTheDocument();
  });

  it.each([
    [{ kind: "airport" as const, name: "Dubai International Airport", km: 11, count: 1 },
      /corrected with the 09:30 report from Dubai International Airport, 11 km away\. Usually within 2 °C/],
    [{ kind: "sensors" as const, name: "Bishan Street", km: 2, count: 3 },
      /Measured at 09:30 at Bishan Street, 2 km away: the highest of the 3 nearest government heat sensors\. Usually within 2 °C/],
  ])("says who measured the heat nearby: %j", async (near, says) => {
    await show("09:40:00", (a) => {
      a.nearby = { ...near, at: "2025-05-17T09:30+04:00", tdb_c: null, dew_point_c: null, wbgt_c: null, attribution: "Theirs" };
    });
    expect(heat()).toMatch(says);
    expect(screen.getByText(/interpreted by HeatGuard\. Theirs\./)).toBeInTheDocument();
  });

  it("carries on without a connection, and says so", async () => {
    await show("06:10:00");
    offline();
    await minutes(5);
    expect(asked()).toHaveLength(2);
    expect(screen.getByText(/No connection since 06:10/)).toBeInTheDocument();
    await minutes(4);
    expect(word()).toBe("Drink");
  });

  it("never takes the board down because a reading ran out without a connection", async () => {
    vi.setSystemTime(new Date("2025-05-17T06:10:00+04:00"));
    const at = new Date("2025-05-17T03:12:00+04:00").toISOString();
    localStorage.setItem("heatguard-board", JSON.stringify({ place: "dubai", reading: { wbgt_c: 26, at, place: "sun" } }));
    await show("06:10:00");
    expect(asked()[0].reading).toMatchObject({ wbgt_c: 26 });
    offline();
    await minutes(4);
    expect(asked()[0].reading).toBeNull();
    expect(word()).toBe("Work");
    expect(screen.getByText(/No connection since 06:10/)).toBeInTheDocument();
  });

  it("opens without a connection, the same day and the next morning", async () => {
    const open = async (time: string) => {
      vi.setSystemTime(new Date(`${time}+04:00`));
      const view = render(<LiveView form={DEFAULT_FORM} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
      await settle();
      return view;
    };
    const first = await show("06:10:00");
    first.unmount();
    offline();
    const again = await open("2025-05-17T06:50:00");
    expect(word()).toBe("Rest");
    expect(screen.getByText(/No connection since 06:10/)).toBeInTheDocument();
    again.unmount();
    const next = await open("2025-05-18T07:10:00");
    expect(word()).toBe("Work");
    expect(screen.getByText(/No connection since yesterday at 06:10/)).toBeInTheDocument();
    next.unmount();
    await open("2025-05-19T07:10:00"); // a forecast that never saw this day
    expect(word()).toBeUndefined();
    expect(screen.getByRole("alert")).toHaveTextContent(/cannot reach HeatGuard/);
  });

  it("uses the timetable it kept while a weak connection takes its time", async () => {
    (await show("06:10:00")).unmount();
    live.mockImplementation(() => new Promise(() => undefined));
    render(<LiveView form={DEFAULT_FORM} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
    await settle();
    expect(word()).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(word()).toBe("Work");
  });

  it("says so when new hours need a connection", async () => {
    await show("04:40:00");
    offline();
    fireEvent.click(screen.getByRole("button", { name: "Start work now" }));
    await settle();
    expect(screen.getByText(/06:00–18:00: other hours need a connection/)).toBeInTheDocument();
    expect(word()).toBe("Off shift");
  });

  it("shows tomorrow once today's shift is over", async () => {
    await show("17:58:00");
    expect(screen.queryByRole("heading", { name: "Tomorrow’s shift" })).not.toBeInTheDocument();
    await minutes(3);
    expect(word()).toBe("Off shift");
    expect(screen.getByRole("heading", { name: "Tomorrow’s shift" })).toBeInTheDocument();
  });

  describe("with new arrivals beside the crew", () => {
    const strip = () => screen.queryByRole("region", { name: "New arrivals" });
    const withArrivals = ({ lanes }: LiveResponse) => {
      lanes[0].stretches = [
        { signal: "work", reason: "", start_min: 360, end_min: 560 }, { signal: "stop", reason: "heat", start_min: 560, end_min: 1080 },
        { signal: "off", reason: "", start_min: 1080, end_min: 1800 },
      ];
      lanes[0].drinks = [];
      lanes.push({
        ...structuredClone(lanes[2]), new_arrivals: true, new_arrival_day: 1, drinks: [], stretches: [
          { signal: "work", reason: "", start_min: 360, end_min: 540 }, { signal: "stop", reason: "new", start_min: 540, end_min: 1080 },
          { signal: "off", reason: "", start_min: 1080, end_min: 1800 },
        ],
      });
    };

    it("stops them while the crew goes on, with a sound of its own, until somebody answers", async () => {
      await show("08:58:00", withArrivals);
      fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
      await act(() => vi.advanceTimersByTimeAsync(50));
      played();
      expect(strip()).toHaveTextContent(/New arrivalsSnagging, day 2 in the heatWork/);
      await minutes(2.5);
      expect(word()).toBe("Work");
      expect(strip()).toHaveTextContent("New arrivals have done their hours in the heat for today.");
      expect(played().every((t) => t.type === "triangle")).toBe(true); // not the crew's own stop
      await minutes(3);
      expect(played().length).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole("button", { name: "New arrivals have stopped" }));
      await minutes(3);
      expect(played()).toHaveLength(0);
      const kept = JSON.parse(localStorage.getItem("heatguard-record") ?? "[]") as { what: string; task: string }[];
      expect(kept.filter((e) => e.task === "New arrivals: Snagging").map((e) => e.what)).toEqual([
        "Work", "Stop, hours done", "New arrivals have stopped",
      ]);
    });

    it("lets the crew's own stop speak for everyone", async () => {
      await show("09:18:00", (a) => {
        withArrivals(a);
        a.lanes[3].stretches[0].end_min = 560;
        a.lanes[3].stretches[1].start_min = 560;
      });
      fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
      await minutes(2.5);
      expect(word()).toBe("Stop");
      expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "New arrivals have stopped" })).not.toBeInTheDocument();
    });

    it("leaves the strip out when theirs is the signal on the board", async () => {
      await show("09:10:00", withArrivals);
      fireEvent.click(screen.getByRole("button", { name: /^New arrivals: Snagging/ }));
      expect(word()).toBe("Stop");
      expect(strip()).not.toBeInTheDocument();
    });
  });

  it("offers to try again when there is no answer at all", async () => {
    offline();
    vi.setSystemTime(new Date("2025-05-17T06:10:00+04:00"));
    render(<LiveView form={DEFAULT_FORM} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(/cannot reach HeatGuard.*own meter and local law/);
    serve(liveAnswer("06:10:00"));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(word()).toBe("Work");
  });

  it("does not call a resting crew back early when the forecast eases", async () => {
    await show("06:46:00");
    expect(word()).toBe("Rest");
    const easier = liveAnswer("06:51:00");
    easier.lanes[0].stretches = [
      { signal: "work", reason: "", start_min: 360, end_min: 660 }, { signal: "off", reason: "", start_min: 660, end_min: 1800 },
    ];
    serve(easier);
    await minutes(5);
    expect(word()).toBe("Rest");
    await minutes(9);
    expect(word()).toBe("Work");
  });

  it("takes a meter reading, and keeps it for the next question", async () => {
    await show("09:40:00");
    fireEvent.change(screen.getByLabelText("WBGT, °C"), { target: { value: "33,5" } });
    const answer = liveAnswer("09:40:01");
    answer.reading = { wbgt_c: 33.5, at: "2025-05-17T09:40+04:00", place: "sun", ours_c: 30.1 };
    serve(answer);
    fireEvent.click(screen.getByRole("button", { name: "Use this reading" }));
    await settle();
    expect(asked()[0].reading).toMatchObject({ wbgt_c: 33.5, place: "sun" });
    expect(heat()).toMatch(
      /Your meter read 33\.5 °C in the sun at 09:40, 3\.4 °C above our figure.*next one by 10:40/,
    );
    expect(heat()).not.toMatch(/not air temperature/);
    fireEvent.click(screen.getByRole("button", { name: "Remove the last reading" }));
    await settle();
    expect(asked()[0].reading).toBeNull();
  });

  it("asks whether a very high reading is the air temperature", async () => {
    await show("09:40:00", (a) => {
      a.reading = { wbgt_c: 38, at: "2025-05-17T09:30+04:00", place: "sun", ours_c: 30.1 };
    });
    expect(heat()).toMatch(/7\.9 °C above our figure.*check that the meter shows WBGT, not air temperature/);
  });

  it("questions a slip of the finger without taking the board down", async () => {
    await show("09:40:00");
    live.mockRejectedValueOnce(new ApiError("12.0 °C is far below our figure of 30.1 °C.", 422));
    fireEvent.change(screen.getByLabelText("WBGT, °C"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this reading" }));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("far below our figure");
    expect(word()).toBe("Rest");
    expect(JSON.parse(localStorage.getItem("heatguard-board") ?? "{}").reading ?? null).toBeNull();
  });

  it("sounds each change of signal once", async () => {
    await show("06:43:00");
    fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(played().length).toBeGreaterThan(0); // so that they know it works
    await minutes(1);
    expect(played()).toHaveLength(0);
    await minutes(2);
    const rest = played();
    expect(rest).toHaveLength(4);
    expect(rest.every((t) => t.type === "triangle")).toBe(true);
    await minutes(5); // a fresh forecast in between changes nothing
    expect(asked()).toHaveLength(2);
    expect(played()).toHaveLength(0);
  });

  it("warns five minutes before a stop, and calls it until somebody answers", async () => {
    await show("08:54:00", ({ lanes }) => {
      lanes[0].stretches = [
        { signal: "work", reason: "", start_min: 360, end_min: 540 },
        { signal: "stop", reason: "heat", start_min: 540, end_min: 600 },
        { signal: "off", reason: "", start_min: 600, end_min: 1800 },
      ];
      lanes[0].drinks = [];
    });
    fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    played();
    expect(screen.queryByText(/Make the work safe now/)).not.toBeInTheDocument();
    await minutes(2);
    expect(screen.getByText("Stop at 09:00. Make the work safe now.")).toBeInTheDocument();
    expect(played()).toHaveLength(2); // the warning
    await minutes(4.5);
    expect(word()).toBe("Stop");
    expect(played().every((t) => t.type === "square")).toBe(true);
    await minutes(1);
    expect(played().length).toBeGreaterThan(12); // still calling
    await minutes(10);
    expect(played().length).toBeGreaterThan(12);
    fireEvent.click(screen.getByRole("button", { name: "Everyone has stopped" }));
    await minutes(3);
    expect(played()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();

    // All of it is on record, the latest first.
    const rows = within(screen.getByRole("table", { name: /Signals and answers today/ })).getAllByRole("row");
    const [early, late] = replayAnswer().lanes[0].wbgt_c.slice(17, 19); // the half hours before and after 09:00
    expect(rows.slice(1).map((r) => r.textContent?.replaceAll("\u00a0", " "))).toEqual([
      "09:11Everyone has stopped (Rebar and formwork)",
      `09:00Stop, too hot (Rebar and formwork)${late?.toFixed(1)} °C`,
      `08:54Work (Rebar and formwork)${early?.toFixed(1)} °C`,
    ]);
    expect(JSON.parse(localStorage.getItem("heatguard-record") ?? "[]")).toHaveLength(3);
  });

  it("blinks when the signal changes, and until somebody answers a stop", async () => {
    const blinks = () => document.querySelector(".board")!.hasAttribute("data-blink");
    await show("08:54:00", ({ lanes }) => {
      lanes[0].stretches = [
        { signal: "work", reason: "", start_min: 360, end_min: 535 }, { signal: "rest", reason: "cycle", start_min: 535, end_min: 537 },
        { signal: "work", reason: "", start_min: 537, end_min: 540 }, { signal: "stop", reason: "heat", start_min: 540, end_min: 600 },
        { signal: "off", reason: "", start_min: 600, end_min: 1800 },
      ];
      lanes[0].drinks = [];
    });
    expect(blinks()).toBe(false);
    await minutes(0.5);
    await act(() => vi.advanceTimersByTimeAsync(30_500));
    expect(word()).toBe("Rest");
    expect(blinks()).toBe(true); // with the alarm off too
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(blinks()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
    await minutes(5.5);
    expect(word()).toBe("Stop");
    expect(blinks()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Everyone has stopped" }));
    expect(blinks()).toBe(false);
  });

  it("remembers that the alarm was on, and gets it back with the first touch after a reload", async () => {
    const strip = () => screen.queryByRole("button", { name: /^The alarm is silent/ });
    const first = await show("06:43:00");
    expect(strip()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    first.unmount();
    played();
    sound = "suspended";
    await show("06:44:00");
    expect(strip()).toHaveTextContent("Tap anywhere to bring it back.");
    await minutes(1.5);
    expect(word()).toBe("Rest");
    expect(played()).toHaveLength(0);
    sound = "running";
    fireEvent.click(document.body);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(played()).toHaveLength(4); // the rest signal, so that they know it works
    expect(strip()).not.toBeInTheDocument();

    sound = "suspended"; // a phone call
    await settle();
    expect(strip()).toBeInTheDocument();
    sound = "running";
    await settle();
    expect(strip()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Alarm on" }));
    expect(localStorage.getItem("heatguard-alarm")).toBeNull();
  });

  it("wakes a screen that may sound the alarm without a touch", async () => {
    localStorage.setItem("heatguard-alarm", "on");
    await show("06:44:00");
    expect(screen.getByRole("button", { name: "Alarm on" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^The alarm is silent/ })).not.toBeInTheDocument();
    expect(played()).toHaveLength(0);
    await minutes(1.5);
    expect(played()).toHaveLength(4);
  });

  it("puts the signal over other windows when nobody can see the board", async () => {
    const notices: [string, NotificationOptions][] = [];
    vi.stubGlobal("Notification", class {
      static permission = "granted";
      constructor(title: string, options: NotificationOptions) { notices.push([title, options]); }
    });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    await show("06:43:00");
    fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
    await minutes(2.5);
    expect(word()).toBe("Rest");
    expect(notices).toHaveLength(0);
    hidden.mockReturnValue(true);
    await minutes(15);
    expect(notices.map(([title]) => title)).toEqual(["Drink", "Work"]);
    expect(notices[1][1]).toMatchObject({ body: "Rebar and formwork, Dubai", requireInteraction: false });
    hidden.mockRestore();
  });

  it("keeps quiet when the ban begins during the break", async () => {
    await show("12:29:00", (a) => {
      a.lanes[0].stretches = [
        { signal: "rest", reason: "break", start_min: 660, end_min: 750 }, { signal: "stop", reason: "ban", start_min: 750, end_min: 900 },
        { signal: "work", reason: "", start_min: 900, end_min: 1080 }, { signal: "off", reason: "", start_min: 1080, end_min: 1800 },
      ];
    });
    fireEvent.click(screen.getByRole("button", { name: "Turn on the alarm" }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    played();
    await minutes(2);
    expect(word()).toBe("Stop");
    expect(played()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
  });

  it("starts a crew early, and ends the shift when someone says so", async () => {
    await show("04:40:00");
    expect(word()).toBe("Off shift");
    expect(screen.getByText("Shift starts at 06:00")).toBeInTheDocument();
    serve({
      ...liveAnswer("04:40:00"), shift: { start_min: 280, end_min: 1080, break_start_min: 660, break_min: 240 },
      lanes: liveAnswer("04:40:00").lanes.map((l) => ({
        ...l, stretches: [{ signal: "work" as const, reason: "" as const, start_min: 280, end_min: 1080 }], drinks: [],
      })),
    });
    fireEvent.click(screen.getByRole("button", { name: "Start work now" }));
    await settle();
    expect(asked()[0].today).toEqual({ start_min: 280, end_min: 1080, break_start_min: 660, break_min: 240 });
    expect(word()).toBe("Work");
    fireEvent.click(screen.getByRole("button", { name: "End the shift" }));
    expect(word()).toBe("Off shift");
    fireEvent.click(screen.getByRole("button", { name: "Carry on with the shift" }));
    expect(word()).toBe("Work");
  });

  it("plays a past day, labelled as one, and goes straight to any signal", async () => {
    const { onReplay } = await show(null);
    expect(screen.getByText("Replay of Saturday 17 May 2025.")).toBeInTheDocument();
    expect(asked()[0]).toMatchObject({ replay: true, replay_on: "2025-05-17", today: null, reading: null });
    expect(word()).toBe("Work");
    fireEvent.click(within(tile("Stop")).getByRole("button"));
    expect(word()).toBe("Stop");
    await act(() => vi.advanceTimersByTimeAsync(5000)); // five minutes of the day
    expect(document.querySelector(".board-clock")).toHaveTextContent(/10:0[45]:/);
    expect(screen.queryByLabelText("WBGT, °C")).not.toBeInTheDocument();
    expect(localStorage.getItem("heatguard-record")).toBeNull(); // nobody's working day
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.change(screen.getByLabelText("Time of day"), { target: { value: "730" } });
    expect(word()).toBe("Rest");
    fireEvent.click(screen.getByRole("button", { name: "Back to today" }));
    expect(onReplay).toHaveBeenCalledWith(null);
  });

  it("asks for the form to be put right before it shows a signal", async () => {
    render(<LiveView form={{ ...DEFAULT_FORM, tasks: [] }} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Add at least one task.");
    expect(live).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("dialog", { name: "Site, hours and tasks" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
