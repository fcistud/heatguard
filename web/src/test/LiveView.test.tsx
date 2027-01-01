import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../api";
import { LiveView } from "../components/live/LiveView";
import type { BoardMemory } from "../lib/boardMemory";
import { setClock } from "../lib/clock";
import type { SheetDay } from "../lib/heatSheet";
import type { Kept } from "../lib/kept";
import { DEFAULT_FORM } from "../lib/question";
import type { Entry } from "../lib/record";
import type { LiveResponse, Stretch } from "../types";
import { liveAnswer, replayAnswer } from "./fixtures/answers";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, live: vi.fn() } };
});
const live = vi.mocked(api.live);

/** Enough of the browser's sound to count what is played, and what was cut off before it was over. */
interface Tone {
  type: string;
  pitch: number;
  cut: boolean;
}
const tones: Tone[] = [];
/** What the browser says about sound: a page that was just loaded has to wait for a tap. */
let sound: "running" | "suspended" = "running";
class FakeAudio {
  get state() {
    return sound;
  }
  get currentTime() {
    return performance.now() / 1000;
  }
  destination = {};
  resume = () => Promise.resolve();
  close = () => Promise.resolve();
  createDynamicsCompressor = () => ({ connect: () => undefined });
  createGain = () => ({
    gain: { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined },
    connect: (next: unknown) => next,
  });
  createOscillator = () => {
    let end = 0;
    let heard: Tone | null = null;
    const tone = {
      type: "", frequency: { value: 0 }, connect: (next: unknown) => next,
      start: () => {
        heard = { type: tone.type, pitch: tone.frequency.value, cut: false };
        if (sound === "running") tones.push(heard);
      },
      stop: (at?: number) => {
        if (at !== undefined) end = at;
        else if (heard && this.currentTime < end) heard.cut = true;
      },
    };
    return tone;
  };
}
/** The stop's own sound is the only one with a square wave. */
const played = () => tones.splice(0);

/** In half minutes, so that the page redraws on the way as it would in a browser. */
async function minutes(n: number) {
  for (let i = 0; i < n * 2; i++) await act(() => vi.advanceTimersByTimeAsync(30_000));
}
/** Another window of the same browser writes something down, and this one hears of it unless it is asleep. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function elsewhere(key: string, change: (saved: any) => unknown, asleep = false) {
  localStorage.setItem(key, JSON.stringify(change(JSON.parse(localStorage.getItem(key) ?? "null"))));
  if (!asleep) act(() => void window.dispatchEvent(new StorageEvent("storage", { key })));
}
/** Every crew has stopped, as somebody said at this minute. */
const stoppedAt = (last: Record<string, object>, at: number) =>
  Object.fromEntries(Object.entries(last).map(([key, its]) => [key, { ...its, idle: true, at }]));
/** Long enough for a changed question to be asked and answered. */
async function settle() {
  for (let i = 0; i < 3; i++) await act(() => vi.advanceTimersByTimeAsync(500));
}
/** The server answers with the time at the site, which moves on with the test's clock, and for tomorrow when asked. */
function serve(answer: LiveResponse, ahead_ms = 0) {
  live.mockImplementation(async ({ days_ahead }) => {
    const at = new Date(Date.now() + ahead_ms + 4 * 3600e3).toISOString().slice(0, 19);
    const date = new Date(Date.parse(answer.date) + days_ahead * 864e5).toISOString().slice(0, 10);
    return structuredClone(answer.now ? { ...answer, date, now: `${at}+04:00` } : answer);
  });
}
const offline = () => live.mockRejectedValue(new ApiError("HeatGuard could not be reached.", 0));
/** The questions about today, the last one first. */
const asked = () => live.mock.calls.map(([question]) => question).filter((q) => !q.days_ahead).reverse();
const heat = () => screen.getByRole("region", { name: "Heat at the site" }).textContent?.replaceAll("\u00a0", " ");
const word = () => document.querySelector(".board-word")?.textContent;
/** What the board shows when the tasks don't all do the same: "Rebar: Stop", the strictest on top. */
const bands = () => [...document.querySelectorAll<HTMLElement>(".band")].map(
  (b) => `${b.getAttribute("aria-label")}: ${b.querySelector(".band-word")?.textContent}`,
);
const text = () => document.body.textContent?.replaceAll("\u00a0", " ") ?? "";
const memory = () => (JSON.parse(localStorage.getItem("heatguard-boards") ?? "[]") as BoardMemory[])[0] ?? null;
const recorded = () => JSON.parse(localStorage.getItem("heatguard-record") ?? "[]") as Entry[];
/** Today's heat sheet of the only site. */
const sheet = () =>
  Object.values(JSON.parse(localStorage.getItem("heatguard-days") ?? "{}") as Record<string, { days: SheetDay[] }>)[0].days.at(-1)!;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const pick = (task: string) => {
  const choice = screen.getByLabelText<HTMLSelectElement>("Tasks on the board");
  fireEvent.change(choice, { target: { value: [...choice.options].find((o) => o.text === task)!.value } });
};
/** Long enough for the sound to wake up. */
const soundOn = async () => {
  press("Turn on the alarm");
  await act(() => vi.advanceTimersByTimeAsync(50));
};
const tile = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".tiles li")].find((li) => li.textContent?.startsWith(name))!;

/** Only the rebar crew is on site, so that the whole board is one signal. */
const alone = (answer: LiveResponse) => {
  answer.lanes = answer.lanes.slice(0, 1);
};
const cut = (spec: string): Stretch[] => spec.split(" ").map((part) => {
  const [signal, start, end, reason = ""] = part.split(":");
  return { signal, reason, start_min: Number(start), end_min: Number(end) } as Stretch;
});
/** The rebar crew on a day of our own making. */
const day = (spec: string) => (answer: LiveResponse) => {
  alone(answer);
  answer.lanes[0].stretches = cut(spec);
  answer.lanes[0].drinks = [];
};

async function open(at: string, form = DEFAULT_FORM, replay: string | null = null) {
  if (at) vi.setSystemTime(new Date(`${at}+04:00`));
  const onReplay = vi.fn();
  const onChange = vi.fn();
  const view = render(<LiveView form={form} onChange={onChange} replay={replay} onReplay={onReplay} />);
  await settle();
  return { ...view, onReplay, onChange };
}
async function show(time: string | null, change: (answer: LiveResponse) => void = alone, replay = "2025-05-17") {
  const answer = time ? liveAnswer(time) : replayAnswer();
  change(answer);
  serve(answer);
  return open(time ? `2025-05-17T${time}` : "", DEFAULT_FORM, time ? null : replay);
}
const whole = () => undefined;

describe("LiveView", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", FakeAudio);
    localStorage.clear();
    sessionStorage.clear();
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
    expect(screen.getByRole("timer")).toHaveTextContent("35 min");
    expect(document.querySelector(".board-clock")).toHaveTextContent(/06:10$/);
    expect(tile("Work")).toHaveTextContent("Nowuntil 06:45");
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
    expect(tile("Work again")).toHaveTextContent("06:20in 2 min");
    await minutes(2);
    expect(word()).toBe("Work");
    await minutes(25);
    expect(word()).toBe("Rest");
    expect(screen.getByText("Work again at 07:00")).toBeInTheDocument();
  });

  it("shows every task at once, the strictest signal on top", async () => {
    await show("06:50:00", whole);
    expect(bands()).toEqual(["Rebar and formwork: Rest", "Blockwork: Work", "Snagging: Work"]);
    expect(tile("Rest")).toHaveTextContent("NowRebar and formwork, until 07:00");
    expect(document.title).toBe("Rest, Work | HeatGuard");
    expect(document.querySelector("[aria-live=assertive]")).toHaveTextContent(
      "Rebar and formwork: Rest. Blockwork: Work. Snagging: Work",
    );
  });

  it("says when work begins again, and not only when the signal changes", async () => {
    await show("10:10:00", whole);
    expect(tile("Stop")).toHaveTextContent("NowRebar and formwork, work again at 15:00");
    expect(bands()[0]).toBe("Rebar and formwork: Stop");
    expect(text()).toContain("Work again at 15:00");
  });

  it("makes one signal of the tasks that do the same until the same time", async () => {
    await show("12:40:00", whole);
    expect(bands()).toEqual([]);
    expect(word()).toBe("Rest");
    expect(document.querySelector(".board-task")).toHaveTextContent("All tasks");
  });

  it("puts one task on the board, and remembers it on this screen", async () => {
    const first = await show("10:10:00", whole);
    expect(bands()[0]).toBe("Rebar and formwork: Stop");
    pick("Snagging");
    expect(bands()).toEqual([]);
    expect(word()).toBe("Work");
    first.unmount();
    await open("2025-05-17T10:12:00");
    expect(word()).toBe("Work");
    press(/^Snagging/); // its row below the board puts all of them back
    expect(bands()).toHaveLength(3);
  });

  it("leaves another window's task alone", async () => {
    const first = await show("10:10:00", whole);
    pick("Snagging");
    first.unmount();
    sessionStorage.clear(); // the other window has one of its own
    await open("2025-05-17T10:12:00");
    expect(bands()).toHaveLength(3);
  });

  it("says when another task has to stop while the screen shows one", async () => {
    await show("10:10:00", whole);
    pick("Snagging");
    expect(text()).toMatch(/Rebar and formwork: stop\. This screen shows Snagging only/);
    press("Show all tasks");
    expect(text()).not.toMatch(/This screen shows/);
    pick("Rebar and formwork");
    expect(text()).not.toMatch(/This screen shows/);
  });

  it("shows the signal in the crew's languages, and says which words are drafts", async () => {
    await show("10:10:00");
    expect(word()).toBe("Stop");
    expect(screen.getByText("کام روک دیں")).toHaveAttribute("dir", "rtl");
    expect(screen.getByText("काम रोकें")).toHaveAttribute("lang", "hi");
    expect(screen.queryByText("توقفوا عن العمل")).not.toBeInTheDocument(); // nobody on this site reads Arabic
    expect(screen.getByText(/words in other languages are drafts/)).toBeInTheDocument();
  });

  it.each([
    [{ kind: "airport" as const, name: "Dubai International Airport", km: 11, count: 1, apart_c: null },
      /corrected with the 09:30 report from Dubai International Airport, 11 km away\. Usually within 2 °C/],
    [{ kind: "sensors" as const, name: "Bishan Street", km: 2, count: 3, apart_c: null },
      /Measured at 09:30 at Bishan Street, 2 km away: the highest of the 3 nearest government heat sensors\. Usually within 2 °C/],
    [{ kind: "airport" as const, name: "Dubai International Airport", km: 11, count: 1, apart_c: 7.6 },
      /Dubai International Airport, 11 km away, reports air 8 °C hotter than the forecast\..*goes by the hotter/],
  ])("says who measured the heat nearby: %j", async (near, says) => {
    await show("09:40:00", (a) => {
      alone(a);
      a.nearby = { ...near, at: "2025-05-17T09:30+04:00", tdb_c: null, dew_point_c: null, wbgt_c: null, attribution: "Theirs" };
    });
    expect(heat()).toMatch(says);
    expect(screen.getByText(/interpreted by HeatGuard\. Theirs\./)).toBeInTheDocument();
  });

  it("gives the heat in every kind of place the crews work in, and the limits of every task", async () => {
    await show("09:40:00", (a) => {
      a.lanes[1].place = "shade";
      a.lanes[1].wbgt_c = a.lanes[1].wbgt_c.map((c) => c && c - 2);
      a.lanes[0].stricter[19] = "early";
      a.lanes[1].stricter[19] = "body";
      a.lanes[2].stricter[19] = "hour";
    });
    expect(heat()).toMatch(/^Heat in the sun now30\.5 °C WBGTHeat in the shade28\.5 °CAir/);
    const table = screen.getByRole("table", { name: /highest WBGT for each amount of work/ });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.querySelector("th, td")?.textContent)).toEqual(["Rebar and formwork", "Blockwork", "Snagging"]);
    expect(rows.every((r) => r.textContent?.match(/, now/g)?.length === 1)).toBe(true); // one mark for each task
    expect(text()).toContain("Rebar and formwork: the figure now is an estimate");
    expect(text()).toContain("Blockwork: heat has built up in the body");
    expect(text()).toContain("Snagging: work and rest are set for a whole hour, by the hotter half of it");
  });

  it("tells a crew that has not worked yet when it starts, not when it works again", async () => {
    await show("07:00:00", day("off:0:360 stop:360:660:heat rest:660:900:break work:900:1080 off:1080:1800"));
    expect(tile("Stop")).toHaveTextContent("start work at 15:00");
    expect(tile("Start work")).toHaveTextContent("15:00");
    expect(text()).not.toMatch(/work again/i);
  });

  describe("on a computer that is twelve hours slow", () => {
    const SLOW = 12 * 3600e3;
    beforeEach(() => {
      vi.setSystemTime(new Date("2025-05-17T06:10:00+04:00").getTime() - SLOW);
      setClock(new Date(Date.now() + SLOW).toUTCString());
      serve(liveAnswer("06:10:00"), SLOW);
    });
    afterEach(() => setClock(new Date().toUTCString()));

    it("keeps the board up without a connection, and opens with it again", async () => {
      const first = await open("");
      expect(bands()).toHaveLength(3);
      offline();
      await minutes(10);
      expect(screen.getByText(/No connection since 06:10/)).toBeInTheDocument();
      expect(document.querySelector(".board-clock")).toHaveTextContent(/06:20$/);
      first.unmount();
      await open("");
      expect(document.querySelector(".board-clock")).toHaveTextContent(/06:20$/);
    });

    it("dates a meter reading by the real time", async () => {
      const first = await open("");
      fireEvent.change(screen.getByLabelText("WBGT, °C"), { target: { value: "26" } });
      press("Use this reading");
      await settle();
      expect(Math.abs(Date.parse(memory().reading!.at) - Date.now() - SLOW)).toBeLessThan(5000);
      expect(asked()[0].reading).toMatchObject({ wbgt_c: 26, at: memory().reading!.at });
      first.unmount();
      vi.setSystemTime(Date.now() + 6 * 3600e3); // it says little by now
      await open("");
      expect(asked()[0].reading).toBeNull();
    });

    it("starts work at the real time", async () => {
      vi.setSystemTime(new Date("2025-05-17T04:40:00+04:00").getTime() - SLOW);
      serve(liveAnswer("04:40:00"), SLOW);
      await open("");
      press("Start work now");
      await settle();
      expect(memory().hours).toMatchObject({ date: "2025-05-17", today: { start_min: 280 } });
      expect(asked()[0].today).toMatchObject({ start_min: 280 });
    });
  });

  describe("without a connection", () => {
    it("carries on, and says so on the board itself", async () => {
      await show("06:10:00");
      offline();
      await minutes(5);
      expect(asked()).toHaveLength(2);
      expect(document.querySelector(".whole")).toHaveTextContent(/No connection since 06:10/);
      await minutes(4);
      expect(word()).toBe("Drink");
    });

    it("never takes the board down because a reading ran out", async () => {
      vi.setSystemTime(new Date("2025-05-17T06:10:00+04:00"));
      const at = new Date("2025-05-17T00:12:00+04:00").toISOString();
      localStorage.setItem("heatguard-boards", JSON.stringify([{ scope: "dubai", reading: { wbgt_c: 26, at, place: "sun" } }]));
      await show("06:10:00");
      expect(asked()[0].reading).toMatchObject({ wbgt_c: 26 });
      offline();
      await minutes(4);
      expect(asked()[0].reading).toBeNull();
      expect(word()).toBe("Work");
      expect(screen.getByText(/No connection since 06:10/)).toBeInTheDocument();
    });

    it("opens the same day and the next morning", async () => {
      (await show("06:10:00")).unmount();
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
      expect(screen.getByRole("alert")).toHaveTextContent(/could not be reached.*own meter and local law/);
    });

    it("uses the timetable it kept while a weak connection takes its time", async () => {
      (await show("06:10:00")).unmount();
      live.mockImplementation(() => new Promise(() => undefined));
      await open("2025-05-17T06:10:02");
      expect(word()).toBeUndefined();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(word()).toBe("Work");
    });

    it("says so when new hours need one", async () => {
      await show("04:40:00");
      offline();
      press("Start work now");
      await settle();
      expect(text()).toContain("The board still has the hours it had then, 06:00–18:00. New hours have to wait.");
      expect(word()).toBe("Off shift");
    });

    it.each([403, 429, 500, 503])("keeps the board up when the server answers %i", async (status) => {
      await show("06:10:00");
      live.mockRejectedValue(new ApiError("Try again in a minute.", status));
      await minutes(9);
      expect(word()).toBe("Drink");
      expect(document.querySelector(".whole")).toHaveTextContent(/Not updated since 06:10/);
      expect(asked().length).toBeGreaterThan(8); // after the first miss, every half minute
    });

    it("keeps the board up when the server can't answer a new question, and says why", async () => {
      const { rerender } = await show("06:10:00");
      live.mockRejectedValue(new ApiError("The shift is too long.", 422));
      const form = { ...DEFAULT_FORM, tasks: [{ ...DEFAULT_FORM.tasks[0], name: "Piling" }] };
      rerender(<LiveView form={form} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent("The shift is too long. The board goes on as it was.");
      expect(text()).toContain("The board still has the tasks and hours it had then. Any change has to wait.");
      expect(word()).toBe("Work");
    });

    it("shows nothing of one site on the board of another", async () => {
      const { rerender } = await show("06:10:00");
      offline();
      rerender(<LiveView form={{ ...DEFAULT_FORM, id: "b2", key: "doha" }} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
      expect(word()).toBeUndefined();
      await settle();
      expect(word()).toBeUndefined();
      expect(screen.getByRole("alert")).toHaveTextContent(/own meter and local law/);
    });

    it("does not lend a site's timetable to another when a meter reading is in it", async () => {
      const first = await show("09:20:00", (a) => {
        alone(a);
        a.reading = { wbgt_c: 26.5, at: "2025-05-17T09:10+04:00", place: "sun", ours_c: 30, above_c: -3.5 };
      });
      first.unmount();
      offline();
      await open("2025-05-17T09:21:00", { ...DEFAULT_FORM, id: "b2" });
      expect(word()).toBeUndefined();
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });

    it("offers to try again when there is no answer at all", async () => {
      offline();
      await open("2025-05-17T06:10:00");
      expect(screen.getByRole("alert")).toHaveTextContent(/own meter and local law/);
      serve(liveAnswer("06:10:00"));
      press("Try again");
      await settle();
      expect(bands()).toHaveLength(3);
    });
  });

  it("records a change of hours or tasks, and not the opening of another site", async () => {
    const changes = () => recorded().filter((e) => e.what === "Site, hours or tasks changed").map((e) => e.scope);
    const page = await show("09:20:00");
    const other = { ...DEFAULT_FORM, id: "b2" };
    const to = async (form: typeof DEFAULT_FORM) => {
      page.rerender(<LiveView form={form} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
      await settle();
    };
    press("Change site, hours or tasks");
    await to(other);
    press("Done");
    expect(changes()).toEqual([]);
    press("Change site, hours or tasks");
    await to({ ...other, end: 1020 });
    press("Done");
    expect(changes()).toEqual(["b2 dubai"]);
  });

  it("drops a late answer once another site is open", async () => {
    const page = await show("07:30:00");
    let late: ((answer: LiveResponse) => void) | null = null;
    const other = liveAnswer("07:31:00");
    day("work:360:450 stop:450:660:heat off:660:1800")(other);
    live.mockImplementation((question) => (question.reading
      ? new Promise((done) => { late = done; }) : Promise.resolve(structuredClone(other))));
    fireEvent.change(screen.getByLabelText("WBGT, °C"), { target: { value: "26.5" } });
    press("Use this reading");
    page.rerender(<LiveView form={{ ...DEFAULT_FORM, id: "b2" }} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
    await settle();
    expect(word()).toBe("Stop");
    const answer = liveAnswer("07:31:00");
    day("work:360:660 off:660:1800")(answer);
    answer.reading = { wbgt_c: 26.5, at: "2025-05-17T07:30+04:00", place: "sun", ours_c: 29, above_c: -2.5 };
    await act(async () => late!(answer));
    await settle();
    expect(word()).toBe("Stop");
    expect(heat()).not.toContain("Your meter read");
    await minutes(6);
    expect(asked()[0].reading).toBeNull();
  });

  it("does not run ahead while it asks for the time after this device's clock was set right", async () => {
    const answer = liveAnswer("07:52:00");
    day("work:360:480 stop:480:600:heat off:600:1800")(answer);
    serve(answer, 10 * 60_000);
    await open("2025-05-17T07:42:00"); // ten minutes slow
    await soundOn();
    played();
    expect(document.querySelector(".board-clock")).toHaveTextContent(/07:52$/);
    live.mockImplementation(async () => { // it takes a moment to answer
      await new Promise((done) => { window.setTimeout(done, 1200); });
      const at = new Date(Date.now() + 4 * 3600e3).toISOString().slice(0, 19);
      return structuredClone({ ...answer, now: `${at}+04:00` });
    });
    vi.setSystemTime(new Date("2025-05-17T07:52:30+04:00"));
    for (let i = 0; i < 12; i++) {
      await act(() => vi.advanceTimersByTimeAsync(250));
      expect(word()).toBe("Work");
    }
    expect(document.querySelector(".board-clock")).toHaveTextContent(/07:52$/);
    expect(played()).toHaveLength(0);
    expect(recorded().map((e) => e.what).filter((w) => /No board open|^Stop/.test(w))).toEqual([]);
  });

  it("goes on when this device's clock is set right, however long an answer takes", async () => {
    const answer = liveAnswer("07:52:00");
    day("work:360:480 stop:480:600:heat off:600:1800")(answer);
    serve(answer, 10 * 60_000);
    const { unmount } = await open("2025-05-17T07:42:00"); // ten minutes slow
    setClock(new Date(Date.now() + 10 * 60_000).toUTCString()); // as the server says with every answer
    await soundOn();
    played();
    live.mockImplementation(() => new Promise(() => undefined));
    vi.setSystemTime(Date.now() + 10 * 60_000);
    for (let i = 0; i < 30; i++) {
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(word()).toBe("Work");
    }
    expect(document.querySelector(".board-clock")).toHaveTextContent(/07:5[23]$/);
    expect(played()).toHaveLength(0);
    expect(recorded().map((e) => e.what).filter((w) => /No board open|^Stop/.test(w))).toEqual([]);
    offline();
    unmount();
    await open("2025-05-17T07:54:00"); // the timetable that this browser kept goes by the new time too
    expect(document.querySelector(".board-clock")).toHaveTextContent(/07:54$/);
  });

  it("asks what time it is at the site when somebody sets this device's clock", async () => {
    await show("06:10:00");
    vi.setSystemTime(new Date("2025-05-17T08:10:00+04:00"));
    const right = liveAnswer("06:10:30"); // the server's clock did not move
    alone(right);
    live.mockImplementation(async () => structuredClone(right));
    await settle();
    await settle();
    expect(asked().length).toBeGreaterThan(1);
    expect(document.querySelector(".board-clock")).toHaveTextContent(/06:10$/);
    expect(word()).toBe("Work");
  });

  it("shows tomorrow once today's shift is over", async () => {
    await show("17:58:00");
    expect(screen.queryByRole("heading", { name: "Tomorrow’s shift" })).not.toBeInTheDocument();
    await minutes(3);
    expect(word()).toBe("Off shift");
    expect(screen.getByRole("heading", { name: "Tomorrow’s shift" })).toBeInTheDocument();
  });

  describe("with new arrivals beside the crew", () => {
    const withArrivals = ({ lanes }: LiveResponse) => {
      lanes.splice(0, 2);
      lanes[0].stretches = cut("work:360:560 stop:560:1080:heat off:1080:1800");
      lanes[0].drinks = [];
      lanes.push({
        ...structuredClone(lanes[0]), new_arrivals: true, new_arrival_day: 1,
        stretches: cut("work:360:540 stop:540:1080:new off:1080:1800"),
      });
    };

    it("stops them while the crew goes on, with a sound of its own, until somebody answers", async () => {
      await show("08:58:00", withArrivals);
      await soundOn();
      played();
      await minutes(2.5);
      expect(bands()).toEqual(["New arrivals: Snagging: Stop", "Snagging: Work"]);
      expect(text()).toContain("New arrivals have no more hours in the heat today.");
      expect(played().every((t) => t.type === "triangle")).toBe(true); // not the crew's own stop
      await minutes(3);
      expect(played().length).toBeGreaterThan(0);
      expect(text()).toContain("New arrivals: Snagging: has everyone stopped?");
      press("Everyone has stopped");
      await minutes(3);
      expect(played()).toHaveLength(0);
      expect(recorded().filter((e) => e.task === "New arrivals: Snagging").map((e) => e.what)).toEqual([
        "Stop, no more hours", "Everyone has stopped",
      ]);
    });

    it("asks one question when everybody stops together", async () => {
      await show("09:18:00", (a) => {
        withArrivals(a);
        a.lanes[1].stretches = cut("work:360:560 stop:560:1080:heat off:1080:1800");
      });
      await soundOn();
      await minutes(2.5);
      expect(word()).toBe("Stop");
      expect(screen.getAllByRole("button", { name: "Everyone has stopped" })).toHaveLength(1);
    });

    it("keeps them in sight when the board shows one task", async () => {
      await show("09:10:00", withArrivals);
      pick("Snagging");
      expect(bands()).toEqual(["New arrivals: Snagging: Stop", "Snagging: Work"]);
    });

    it("stops them when a reading gives them a row of their own", async () => {
      const all = "work:360:1080 off:1080:1800";
      await show("08:10:00", (a) => {
        day(all)(a);
        a.new_arrivals_as_crew = true;
      });
      await soundOn();
      played();
      const warm = liveAnswer("08:10:01");
      day(all)(warm);
      warm.lanes.push({
        ...structuredClone(warm.lanes[0]), new_arrivals: true, new_arrival_day: 1,
        stretches: cut("work:360:480 stop:480:1080:new off:1080:1800"),
      });
      warm.reading = { wbgt_c: 28, at: "2025-05-17T08:10+04:00", place: "sun", ours_c: 27, above_c: 1 };
      serve(warm);
      fireEvent.change(screen.getByLabelText("WBGT, °C"), { target: { value: "28" } });
      press("Use this reading");
      await settle();
      expect(bands()).toEqual(["New arrivals: Rebar and formwork: Stop", "Rebar and formwork: Work"]);
      expect(played().some((t) => t.pitch === 784)).toBe(true);
      expect(text()).toContain("New arrivals: Rebar and formwork: has everyone stopped?");
    });

    it("keeps to the hour they began, whatever a later forecast says", async () => {
      await show("08:58:00", withArrivals);
      await minutes(6);
      expect(asked()[0].new_arrivals_from).toBe(360);
    });
  });

  describe("when the forecast eases", () => {
    const resting = async () => {
      await show("06:46:00");
      expect(word()).toBe("Rest");
      const easier = liveAnswer("06:51:00");
      day("work:360:660 off:660:1800")(easier);
      serve(easier);
      await minutes(5);
    };

    it("does not call a resting crew back before the time it was given", async () => {
      await resting();
      expect(word()).toBe("Rest");
      expect(screen.getByText("Work again at 07:00")).toBeInTheDocument();
      expect(text()).toContain("Nobody is called back early unless you say so.");
      await minutes(9);
      expect(word()).toBe("Work");
    });

    it("calls back only the crews that it names", async () => {
      const two = (rebar: string, blocks: string) => (a: LiveResponse) => {
        a.lanes = a.lanes.slice(0, 2);
        [rebar, blocks].forEach((spec, i) => Object.assign(a.lanes[i], { stretches: cut(spec), drinks: [] }));
      };
      await show("06:46:00", two("work:360:405 rest:405:420:cycle work:420:660", "work:360:405 rest:405:430:cycle work:430:660"));
      const easier = liveAnswer("06:51:00");
      two("work:360:660", "work:360:405 rest:405:413:cycle work:413:660")(easier);
      serve(easier);
      await minutes(5); // the blockwork crew may soon start as well, and has not been told
      expect(text()).toContain("Rebar and formwork: the heat has eased enough to work.");
      press("Start again now");
      expect(bands()).toEqual(["Blockwork: Rest", "Rebar and formwork: Work"]);
      await minutes(4);
      expect(bands()).toEqual(["Blockwork: Rest", "Rebar and formwork: Work"]);
      expect(text()).toContain("Blockwork: the heat has eased enough to work.");
      expect(recorded().filter((e) => e.what === "Called back early").map((e) => e.task)).toEqual(["Rebar and formwork"]);
    });

    it("lets the supervisor start them again, on record", async () => {
      await resting();
      press("Start again now");
      expect(word()).toBe("Work");
      expect(recorded().map((e) => e.what)).toContain("Called back early");
    });
  });

  describe("a meter reading", () => {
    const enter = (value: string) => {
      fireEvent.change(screen.getByLabelText("WBGT, °C"), { target: { value } });
      press("Use this reading");
    };
    const withReading = (time: string, change: (a: LiveResponse) => void = alone) => {
      const answer = liveAnswer(time);
      change(answer);
      answer.reading = { wbgt_c: 33.5, at: "2025-05-17T09:40+04:00", place: "sun", ours_c: 30.1, above_c: 3.4 };
      return answer;
    };

    it("counts at once, stays for the next question, and is learned from", async () => {
      await show("09:40:00");
      serve(withReading("09:40:01"));
      enter("33,5");
      await settle();
      expect(asked()[0].reading).toMatchObject({ wbgt_c: 33.5, place: "sun" });
      expect(asked()[0].past_readings).toEqual([{ at: "2025-05-17T09:40+04:00", above_c: 3.4, place: "sun" }]);
      expect(heat()).toMatch(/Your meter read 33\.5 °C in the sun at 09:40, 3\.4 °C above our figure/);
      expect(heat()).not.toMatch(/not air temperature/);
      expect(recorded().map((e) => e.what)).toContain("Meter reading 33.5 °C in the sun");
      press("Remove the last reading");
      await settle();
      expect(asked()[0].reading).toBeNull();
      expect(asked()[0].past_readings).toHaveLength(1);
      press("Forget it");
      await settle();
      expect(asked()[0].past_readings).toHaveLength(0);
    });

    it("never begins a crew's hour anew", async () => {
      await show("06:46:00");
      expect(word()).toBe("Rest");
      serve(withReading("06:46:01", day("stop:360:390:heat work:390:435 rest:435:450:cycle work:450:480 stop:480:1080:heat off:1080:1800")));
      enter("26");
      await settle();
      expect(word()).toBe("Rest");
      expect(text()).toContain("Work again at 07:00");
    });

    it("does not ask again about a stop when nobody went back to work in between", async () => {
      await show("08:01:00", day("work:390:420 rest:420:450:cycle work:450:480 stop:480:600:heat off:600:1800"));
      press("Everyone has stopped");
      // No work comes after the rest, so the stop goes on through it.
      serve(withReading("08:02:00", day("work:390:420 rest:420:450:cycle work:450:480 rest:480:510:cycle stop:510:600:heat off:600:1800")));
      const sure = vi.spyOn(window, "confirm").mockReturnValue(true);
      enter("29");
      for (const wait of [1.5, 29]) {
        await minutes(wait);
        expect(word()).toBe("Stop");
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
      }
      sure.mockRestore();
    });

    it("that is very high is questioned: it may be the air temperature", async () => {
      await show("09:40:00", (a) => {
        alone(a);
        a.reading = { wbgt_c: 38, at: "2025-05-17T09:30+04:00", place: "sun", ours_c: 30.1, above_c: 7.9 };
      });
      expect(heat()).toMatch(/7\.9 °C above our figure.*check that the meter shows WBGT, not air temperature/);
    });

    it("that is a slip of the finger never takes the board down", async () => {
      await show("09:40:00");
      const before = asked().length;
      for (const [typed, says] of [["12", /12\.0 °C is far below our figure of 30\.5 °C/], ["94", /between 5 and 50 °C/]] as const) {
        enter(typed);
        await settle();
        expect(screen.getByRole("alert")).toHaveTextContent(says);
      }
      expect(asked()).toHaveLength(before); // it is plain without asking
      live.mockRejectedValueOnce(new ApiError("26.0 °C is far below our figure of 31.4 °C.", 422)); // a newer forecast
      enter("26");
      await settle();
      expect(screen.getByRole("alert")).toHaveTextContent("far below our figure of 31.4 °C");
      expect(word()).toBe("Rest");
      expect(memory()?.reading ?? null).toBeNull();
    });

    describe("without a connection", () => {
      const taught = () => JSON.parse(localStorage.getItem("heatguard-readings") ?? "{}").dubai ?? [];

      it("stops a crew at once, and is worked in by the server later", async () => {
        await show("09:20:00", day("work:360:660 off:660:1800"));
        offline();
        enter("33,5");
        await settle();
        expect(word()).toBe("Stop");
        expect(heat()).toMatch(/33\.5 °C WBGT.*Your meter read 33\.5 °C in the sun at 09:20, [\d.]+ °C above our figure/);
        expect(text()).toContain("No connection since 09:20. The board goes by the forecast it had then, made stricter by your reading at 09:20.");
        expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
        expect(recorded().map((e) => e.what)).toContain("Meter reading 33.5 °C in the sun");
        expect(taught()).toHaveLength(0); // only the server knows what there is to learn
        const back = withReading("09:21:00", day("work:360:560 stop:560:660:heat off:660:1800"));
        serve(back);
        await minutes(1);
        expect(asked()[0].reading).toMatchObject({ wbgt_c: 33.5 });
        expect(text()).not.toContain("No connection");
        expect(word()).toBe("Stop");
        expect(taught()).toHaveLength(1);
        await minutes(6);
        expect(taught()).toHaveLength(1);
      });

      it("never calls a crew back by itself once the connection is back", async () => {
        await show("09:20:00", day("work:360:660 off:660:1800"));
        offline();
        enter("33,5");
        await settle();
        serve(withReading("09:21:00", day("work:360:660 off:660:1800")));
        await minutes(1);
        expect(word()).toBe("Stop");
        press("Everyone has stopped");
        press("Start again now");
        expect(word()).toBe("Work");
      });

      it("does not make the board looser", async () => {
        await show("10:10:00");
        offline();
        enter("27");
        await settle();
        expect(word()).toBe("Stop");
        expect(text()).toContain("Your reading at 10:10 is lower and has to wait.");
        expect(heat()).toContain("Without a connection a reading can make the board stricter, not looser.");
      });

      it("still counts when somebody takes it off, and the board says so", async () => {
        await show("09:20:00", day("work:360:660 off:660:1800"));
        offline();
        enter("33,5");
        await settle();
        press("Remove the last reading");
        await settle();
        expect(word()).toBe("Stop");
        expect(text()).toContain("The board still goes by your reading at 09:20. Removing it has to wait.");
      });

      it("counts on a connection that is too slow", async () => {
        await show("09:20:00", day("work:360:660 off:660:1800"));
        live.mockImplementation((_, signal) => new Promise((_ok, no) => {
          signal?.addEventListener("abort", () => no(new ApiError("HeatGuard took too long.", 0)));
        }));
        enter("33,5");
        await act(() => vi.advanceTimersByTimeAsync(2600));
        expect(word()).toBe("Stop");
      });

      it("is dropped when the server finds that it can't be right", async () => {
        await show("09:20:00", day("work:360:660 off:660:1800"));
        offline();
        enter("26");
        await settle();
        expect(memory().reading).not.toBeNull();
        live.mockImplementation(async ({ reading, days_ahead }) => {
          if (reading) throw new ApiError("26.0 °C is far below our figure of 31.4 °C.", 422);
          const answer = liveAnswer("09:21:00");
          day("work:360:660 off:660:1800")(answer);
          return days_ahead ? { ...answer, date: "2025-05-18" } : answer;
        });
        await minutes(2);
        expect(memory().reading).toBeNull();
        expect(text()).toContain("26.0 °C is far below our figure of 31.4 °C.");
        expect(text()).not.toContain("No connection");
      });
    });

    it("that would end a stop is asked about first", async () => {
      await show("10:10:00");
      expect(word()).toBe("Stop");
      serve(withReading("10:10:01", day("work:360:660 off:660:1800")));
      const sure = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
      enter("27");
      await settle();
      expect(sure.mock.lastCall?.[0]).toMatch(/At 27\.0 °C WBGT the board would end the stop/);
      expect(word()).toBe("Stop");
      expect(memory()?.reading ?? null).toBeNull();
      enter("27");
      await settle();
      expect(word()).toBe("Work");
      sure.mockRestore();
    });
  });

  describe("a meter reading every hour", () => {
    it("is asked for on the board when it is due, and goes on record when it is missed", async () => {
      const { onChange, rerender } = await show("07:10:00", day("work:360:660 off:660:1800"));
      expect(text()).not.toMatch(/Meter reading due/);
      fireEvent.click(screen.getByLabelText(/We read a heat meter on site every hour/));
      const form = { ...DEFAULT_FORM, hourlyMeter: true };
      expect(onChange).toHaveBeenLastCalledWith(form);
      rerender(<LiveView form={form} onChange={onChange} replay={null} onReplay={vi.fn()} />);
      await minutes(1);
      expect(text()).toMatch(/Meter reading due since 06:00\. Until it is in, go by the site’s own heat rule/);
      expect(recorded().map((e) => e.what)).toContain("Meter reading due at 06:00, not taken");
      await minutes(5);
      expect(recorded().filter((e) => /not taken/.test(e.what))).toHaveLength(2); // and the one due at 07:00
      const answer = liveAnswer("07:16:00");
      day("work:360:660 off:660:1800")(answer);
      answer.reading = { wbgt_c: 28.1, at: "2025-05-17T07:16+04:00", place: "sun", ours_c: 28, above_c: 0.1 };
      serve(answer);
      fireEvent.change(screen.getByLabelText(/WBGT, °C/), { target: { value: "28.1" } });
      press("Use this reading");
      await settle();
      expect(text()).not.toMatch(/Meter reading due since/);
      await minutes(61);
      expect(text()).toMatch(/Meter reading due since 08:16/);
    });
  });

  describe("the daily heat sheet", () => {
    const dialog = () => screen.getByRole("dialog", { name: "Daily heat sheet" });
    const printed = () => document.querySelector(".print-day")?.textContent?.replaceAll("\u00a0", " ") ?? "";

    it("fills itself in while the board is open", async () => {
      await show("09:56:00", day("work:360:600 stop:600:660:heat off:660:1800"));
      await minutes(7);
      press("Everyone has stopped");
      await minutes(1);
      press("Daily heat sheet");
      fireEvent.change(within(dialog()).getByLabelText(/Heat meter/), { target: { value: "Meter 1234" } });
      fireEvent.change(within(dialog()).getByLabelText(/People outdoors/), { target: { value: "46" } });
      for (const sheet of [dialog().textContent!, printed()]) {
        expect(sheet).toMatch(/07:00No board open/);
        expect(sheet).toMatch(/10:00Rebar and formworkToo hot[\d.]+10:03/);
        expect(sheet).toMatch(/Meter 1234/);
        expect(sheet).toMatch(/People outdoors46/);
      }
      const print = vi.spyOn(window, "print").mockImplementation(() => {
        expect(document.body.dataset.print).toBe("day");
        expect(document.title).toBe("Heat sheet 2025-05-17 Dubai");
      });
      press("Print or save as PDF");
      expect(print).toHaveBeenCalledOnce();
      print.mockRestore();
      press("Close");
      expect(document.querySelector(".print-day")).toBeNull();
    });

    it("is shown as an example for a past day, with nothing to fill in", async () => {
      await show(null);
      press("See the sheet for this day");
      expect(dialog()).toHaveTextContent("Example from a replay of 17 May 2025. Not a record.");
      expect(within(dialog()).queryByRole("textbox")).toBeNull();
      expect(dialog()).not.toHaveTextContent(/No answer|not read/);
      expect(localStorage.getItem("heatguard-days")).toBeNull();
    });
  });

  describe("the alarm", () => {
    it("sounds each change of signal once", async () => {
      await show("06:43:00");
      await soundOn();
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

    it("sounds for every task, not only for the one on top", async () => {
      await show("07:43:00", whole);
      await soundOn();
      played();
      await minutes(2.5); // blockwork rests at 07:45
      expect(bands()).toContain("Rebar and formwork, Blockwork: Rest");
      expect(played().length).toBeGreaterThan(0);
    });

    const threeHours = day("work:360:540 stop:540:600:heat off:600:1800");

    it("warns before a stop, and calls it until somebody answers", async () => {
      await show("08:44:00", threeHours);
      await soundOn();
      played();
      expect(text()).not.toContain("before the stop at 09:00");
      await minutes(2);
      expect(text()).toMatch(/stop at 09:00\. Make the work safe now/);
      expect(played()).toHaveLength(0);
      await minutes(10);
      expect(played()).toHaveLength(2); // five minutes before it
      await minutes(4.5);
      expect(word()).toBe("Stop");
      expect(played().every((t) => t.type === "square")).toBe(true);
      await minutes(1);
      expect(played().length).toBeGreaterThan(12); // still calling
      await minutes(10);
      expect(played().length).toBeGreaterThan(12);
      press("Everyone has stopped");
      await minutes(3);
      expect(played()).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();

      // All of it is on record, the latest first.
      const rows = within(screen.getByRole("table", { name: /Signals and answers today/ })).getAllByRole("row");
      const [early, late] = replayAnswer().lanes[0].wbgt_c.slice(17, 19); // the half hours before and after 09:00
      expect(rows.slice(1).map((r) => r.textContent?.replaceAll("\u00a0", " "))).toEqual([
        "09:11Everyone has stopped (Rebar and formwork)",
        "09:05Stop not confirmed after 5 minutes (Rebar and formwork)",
        `09:00Stop, too hot (Rebar and formwork)${late?.toFixed(1)} °C`,
        "08:44Alarm turned on",
        `08:44Work (Rebar and formwork)${early?.toFixed(1)} °C`,
      ]);
    });

    it("waits five minutes after “Not yet”, and then asks again", async () => {
      await show("08:59:00", threeHours);
      await soundOn();
      await minutes(2);
      played();
      press("Not yet");
      expect(text()).toMatch(/not everyone had stopped at 09:01\. The alarm asks again at 09:06/);
      await minutes(4);
      expect(played()).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
      await minutes(2);
      expect(played().length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Not yet" })).toBeInTheDocument();
      expect(recorded().map((e) => e.what)).toContain("Not everyone has stopped");
    });

    describe("with a stop that nobody has answered", () => {
      const stopped = async () => {
        const page = await show("08:59:00", threeHours);
        await soundOn();
        await minutes(4);
        expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
        const other = (form: typeof DEFAULT_FORM) =>
          page.rerender(<LiveView form={form} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
        return { ...page, other };
      };
      const stillCalls = async () => {
        await settle();
        played();
        await minutes(1.5);
        expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
        expect(played().filter((t) => t.type === "square").length).toBeGreaterThan(0);
      };

      it("goes on when the task gets another name", async () => {
        const { other } = await stopped();
        const renamed = liveAnswer("09:03:00");
        threeHours(renamed);
        renamed.lanes[0].task = "Rebar, level 5";
        serve(renamed);
        other({ ...DEFAULT_FORM, tasks: [{ ...DEFAULT_FORM.tasks[0], name: "Rebar, level 5" }] });
        await stillCalls();
        expect(sheet().stops.map((s) => [s.crew, s.from_min, s.again])).toEqual([["Rebar, level 5 false", 540, null]]);
        const back = liveAnswer("09:05:00");
        threeHours(back);
        serve(back);
        other(DEFAULT_FORM);
        await stillCalls();
        press("Everyone has stopped");
        expect(recorded().at(-1)).toMatchObject({ what: "Everyone has stopped", task: "Rebar and formwork" });
        expect(sheet().stops).toMatchObject([{ crew: "Rebar and formwork false", from_min: 540, asked: true, again: null }]);
        expect(sheet().stops[0].stopped_min).toBeGreaterThan(540);
      });

      it("waits for an answer when the hours are changed and changed back", async () => {
        const { other } = await stopped();
        const later = liveAnswer("09:03:00");
        day("off:0:600 work:600:1080 off:1080:1800")(later);
        later.shift = { ...later.shift, start_min: 600 };
        serve(later);
        other({ ...DEFAULT_FORM, start: 600 });
        await settle();
        expect(word()).toBe("Off shift");
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
        const back = liveAnswer("09:05:00");
        threeHours(back);
        serve(back);
        other(DEFAULT_FORM);
        await stillCalls();
        // Once everyone has stopped, the same brings up no new question.
        press("Everyone has stopped");
        serve(later);
        other({ ...DEFAULT_FORM, start: 600 });
        await settle();
        serve(back);
        other(DEFAULT_FORM);
        await settle();
        expect(word()).toBe("Stop");
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
      });

      it("is over once somebody answers it in another window on the same site", async () => {
        await stopped();
        elsewhere("heatguard-stops", ([seen]) => [{ ...seen, last: stoppedAt(seen.last, 543), calls: [] }]);
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
        played();
        await minutes(15);
        expect(played()).toHaveLength(0);
        expect(recorded().filter((e) => e.what.startsWith("Stop not confirmed"))).toEqual([]);
      });

      it("goes on when another window knows only of an answer to an earlier stop", async () => {
        await stopped();
        elsewhere("heatguard-stops", ([seen]) => [{ ...seen, last: stoppedAt(seen.last, 490), calls: [] }]);
        await stillCalls();
      });

      it("waits with the other window after “Not yet”", async () => {
        await stopped();
        elsewhere("heatguard-stops", ([seen]) => [
          { ...seen, calls: seen.calls.map((c: object) => ({ ...c, later: Date.now() })) },
        ]);
        expect(screen.queryByRole("button", { name: "Not yet" })).not.toBeInTheDocument();
        played();
        await minutes(4);
        expect(played()).toHaveLength(0);
        await minutes(1.5);
        expect(played().length).toBeGreaterThan(0);
      });

      it("has waited no longer because somebody put this device's clock right", async () => {
        vi.setSystemTime(new Date("2025-05-17T08:28:00+04:00"));
        setClock(new Date("2025-05-17T08:58:00+04:00").toUTCString());
        const answer = liveAnswer("08:58:00");
        threeHours(answer);
        serve(answer, 30 * 60_000);
        await open("");
        await minutes(3);
        expect(word()).toBe("Stop");
        vi.setSystemTime(new Date("2025-05-17T09:01:00+04:00"));
        serve(answer);
        await settle();
        await minutes(1);
        expect(word()).toBe("Stop");
        expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
        const waited = () => recorded().map((e) => e.what).filter((what) => what.startsWith("Stop not confirmed"));
        expect(waited()).toEqual([]);
        await minutes(4);
        expect(waited()).toEqual(["Stop not confirmed after 5 minutes"]);
      });

      it("is not called once more by the touch that answers it", async () => {
        const { unmount } = await stopped();
        unmount();
        sound = "suspended";
        const answer = liveAnswer("09:04:00");
        threeHours(answer);
        serve(answer);
        await open("2025-05-17T09:04:00");
        played();
        sound = "running";
        press("Everyone has stopped");
        await act(() => vi.advanceTimersByTimeAsync(300));
        expect(played()).toHaveLength(0);
      });

      it("asks at once when another crew has to stop as well", async () => {
        await show("09:00:30", (a) => {
          a.lanes = a.lanes.slice(0, 2);
          a.lanes[0].stretches = cut("work:360:540 stop:540:660:heat off:660:1800");
          a.lanes[1].stretches = cut("work:360:545 stop:545:660:heat off:660:1800");
          a.lanes.forEach((l) => { l.drinks = []; });
        });
        press("Not yet");
        expect(text()).toContain("Rebar and formwork: not everyone had stopped at 09:00.");
        expect(screen.queryByRole("button", { name: "Not yet" })).not.toBeInTheDocument();
        await minutes(4.5);
        expect(word()).toBe("Stop");
        expect(text()).toContain("All tasks: has everyone stopped?");
        expect(screen.getByRole("button", { name: "Not yet" })).toBeInTheDocument();
      });

      it("is there again after a look at another site", async () => {
        const { other } = await stopped();
        const cool = liveAnswer("09:03:00");
        day("work:360:1080 off:1080:1800")(cool);
        cool.lanes[0].task = "Snagging";
        serve(cool);
        other({ ...DEFAULT_FORM, id: "b2", key: "doha" });
        await settle();
        expect(word()).toBe("Work");
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
        const back = liveAnswer("09:04:00");
        threeHours(back);
        serve(back);
        other(DEFAULT_FORM);
        await stillCalls();
      });

      it("goes on when somebody sets this device's clock back", async () => {
        await stopped();
        vi.setSystemTime(new Date("2025-05-17T08:43:00+04:00"));
        const right = liveAnswer("09:03:00");
        threeHours(right);
        serve(right, 20 * 60_000);
        await stillCalls();
        press("Not yet");
        vi.setSystemTime(new Date("2025-05-17T08:20:00+04:00"));
        serve(right, 45 * 60_000);
        await stillCalls();
      });

      it("does not cut off the signal to work again", async () => {
        await show("08:59:00", day("work:360:540 stop:540:560:heat work:560:1080 off:1080:1800"));
        await soundOn();
        await minutes(20.5);
        played();
        await minutes(1);
        expect(word()).toBe("Work");
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
        const work = played().filter((t) => t.pitch === 660 || t.pitch === 990);
        expect(work).toHaveLength(4);
        expect(work.some((t) => t.cut)).toBe(false);
      });
    });

    describe("with another window open on the same site", () => {
      /** The other window puts up another day for the only crew, now. Its forecast can be older than the one here. */
      const putUp = (spec: string, question = {}, at = Date.now()) => elsewhere("heatguard-timetables", ([kept]: Kept[]) => {
        const answer = structuredClone(kept.answer);
        day(spec)(answer);
        return [{ ...kept, at, up: Date.now(), question: { ...kept.question, ...question }, answer: { ...answer, now: here(at) } }];
      });
      const here = (at = Date.now()) => `${new Date(at + 4 * 3600e3).toISOString().slice(0, 19)}+04:00`;

      it("stops when that one does, and is answered with it", async () => {
        await show("08:59:00", day("work:360:1080 off:1080:1800"));
        await soundOn();
        await minutes(1);
        putUp("work:360:540 stop:540:1080:heat off:1080:1800"); // a hotter forecast, which it asked for first
        expect(word()).toBe("Stop");
        await minutes(0.5);
        expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
        elsewhere("heatguard-stops", ([seen]) => [{ ...seen, last: stoppedAt(seen.last, 540.6), calls: [] }]);
        played();
        await minutes(3);
        expect(word()).toBe("Stop");
        expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
        expect(played()).toEqual([]);
      });

      it("goes back to work when the supervisor says so in that one", async () => {
        const held = "work:360:540 stop:540:600:heat work:600:1080 off:1080:1800";
        await show("09:02:00", day(held));
        press("Everyone has stopped");
        await minutes(1);
        putUp("work:360:540 stop:540:543:heat work:543:1080 off:1080:1800", {}, Date.now() - 4 * 60_000);
        expect(word()).toBe("Work");
        await minutes(1);
        expect(sheet().stops.map((s) => [s.from_min, s.again])).toEqual([[540, "09:03"]]);
        expect(recorded().map((e) => e.what).filter((w) => w.startsWith("Stop"))).toHaveLength(1);
      });

      it("takes over the hours that were changed in that one", async () => {
        const form = { ...DEFAULT_FORM, id: "a1" };
        const answer = liveAnswer("09:00:00");
        alone(answer);
        serve(answer);
        const { onChange } = await open("2025-05-17T09:00:00", form);
        localStorage.setItem("heatguard-sites", JSON.stringify([{ ...form, end: 1020 }]));
        putUp("work:360:1020 off:1020:1800");
        expect(onChange).not.toHaveBeenCalled(); // that board still has the hours shown here
        const [{ question }] = JSON.parse(localStorage.getItem("heatguard-timetables")!) as Kept[];
        putUp("work:360:1020 off:1020:1800", { usual: { ...question.usual, end_min: 1020 } });
        expect(onChange).toHaveBeenCalledWith({ ...form, end: 1020 });
      });

      it("knows that a reading waits for the server, also when that one has worked it in by itself", async () => {
        await show("09:20:00", day("work:360:660 off:660:1800"));
        offline();
        await minutes(6);
        expect(text()).toContain("No connection since 09:20.");
        const reading = { wbgt_c: 33.5, at: new Date().toISOString(), place: "sun" };
        elsewhere("heatguard-timetables", ([kept]: Kept[]) => {
          const answer = structuredClone(kept.answer);
          day("work:360:560 stop:560:660:heat off:660:1800")(answer);
          answer.reading = { ...reading, place: "sun", at: here(), ours_c: 27, above_c: 6.5, offline: true };
          return [{ ...kept, at: Date.now(), up: Date.now(), question: { ...kept.question, reading }, answer }];
        });
        elsewhere("heatguard-boards", () => [{ scope: "dubai", reading, read_at: here(), waits: true }]);
        expect(word()).toBe("Stop");
        expect(text()).toContain("No connection since 09:26.");
        await settle();
        expect(text()).toContain("No connection since 09:26.");
        expect(memory().waits).toBe(true);
        expect(localStorage.getItem("heatguard-readings")).toBeNull(); // only the server knows what there is to learn
      });
    });

    describe("with a stop that began while nobody looked", () => {
      const asks = () => screen.queryByRole("button", { name: "Everyone has stopped" }) !== null;
      const again = (time: string, change: (answer: LiveResponse) => void) => {
        const answer = liveAnswer(time);
        change(answer);
        serve(answer);
        return open(`2025-05-17T${time}`);
      };

      it("asks on the first look at a site, and sounds", async () => {
        localStorage.setItem("heatguard-alarm", "on");
        await show("09:03:00", threeHours);
        await minutes(1);
        expect(asks()).toBe(true);
        expect(played().some((t) => t.type === "square")).toBe(true);
      });

      it("leaves the alarm in reach", async () => {
        await show("09:03:00", threeHours);
        expect(asks()).toBe(true);
        expect(screen.queryByRole("button", { name: "Full screen" })).not.toBeInTheDocument();
        await soundOn();
        expect(screen.queryByRole("button", { name: "Turn on the alarm" })).not.toBeInTheDocument();
        expect(asks()).toBe(true);
        played();
        await minutes(1);
        expect(played().some((t) => t.type === "square")).toBe(true);
      });

      it("asks when the shift began meanwhile", async () => {
        const before = await show("05:40:00", threeHours);
        expect(asks()).toBe(false);
        before.unmount();
        await again("09:03:00", threeHours);
        expect(asks()).toBe(true);
      });

      it.each([["09:50:00", false], ["10:10:00", true]])(
        "asks again when it lasts longer than the crew was told: at %s, %s", async (time, asked_again) => {
          const first = await show("09:01:00", day("work:360:540 stop:540:600:heat work:600:660 off:660:1800"));
          press("Everyone has stopped");
          await settle();
          first.unmount();
          await again(time, day("work:360:540 stop:540:660:heat off:660:1800"));
          expect(word()).toBe("Stop");
          expect(asks()).toBe(asked_again);
        },
      );

      it("leaves out what another window did while this one slept", async () => {
        localStorage.setItem("heatguard-alarm", "on");
        await show("08:50:00", threeHours);
        const now = new Date("2025-05-17T09:20:00+04:00");
        elsewhere("heatguard-stops", ([seen]) => [{ ...seen, last: stoppedAt(seen.last, 541), calls: [] }], true);
        elsewhere("heatguard-seen", ([seen]) => [{ ...seen, minute: 559.8, at: +now - 12_000 }], true);
        vi.setSystemTime(now);
        await settle();
        await minutes(1);
        expect(word()).toBe("Stop");
        expect(asks()).toBe(false);
        played(); // the change of signal, once
        await minutes(3);
        expect(played()).toEqual([]);
        expect(recorded().map((e) => e.what).filter((what) => what.startsWith("No board open"))).toEqual([]);
      });

      it("asks new arrivals who went back to work with the crew", async () => {
        const both = (row: string | null) => (answer: LiveResponse) => {
          const crew = { ...answer.lanes[0], stretches: cut("work:360:1080 off:1080:1800"), drinks: [] };
          answer.lanes = [crew, ...(row ? [{ ...crew, new_arrivals: true, new_arrival_day: 1, stretches: cut(row) }] : [])];
          answer.new_arrivals_as_crew = row === null;
        };
        const then = async (time: string, row: string | null) => {
          const answer = liveAnswer(time);
          both(row)(answer);
          serve(answer);
          await minutes(5.5);
        };
        await show("08:59:00", both("work:360:540 stop:540:1080:new off:1080:1800"));
        await minutes(1.5);
        press("Everyone has stopped");
        expect(asks()).toBe(false);
        await then("09:05:00", null); // cool enough for them to work as the crew does
        expect(word()).toBe("Work");
        await then("09:10:00", "work:360:545 stop:545:1080:heat off:1080:1800");
        expect(bands()).toEqual(["New arrivals: Rebar and formwork: Stop", "Rebar and formwork: Work"]);
        expect(asks()).toBe(true);
      });

      it("does not ask when the shift has yet to begin", async () => {
        await show("08:00:00", day("off:0:450 stop:450:540:heat work:540:660 off:660:1800"));
        await minutes(2);
        expect(word()).toBe("Stop");
        expect(asks()).toBe(false);
      });
    });

    it("lets a drink finish before it warns of a stop", async () => {
      await show("08:53:00", (a) => {
        threeHours(a);
        a.lanes[0].drinks = [534];
      });
      await soundOn();
      played();
      await minutes(1.5);
      expect(new Set(played().map((t) => t.pitch))).toEqual(new Set([1320]));
      await minutes(1); // it was due at 08:55
      expect(played()).toHaveLength(0);
      await minutes(1);
      expect(played().map((t) => t.pitch)).toEqual([587, 587]);
      await minutes(1);
      expect(played()).toHaveLength(0);
    });

    it("goes on in one line above the other pages, where a stop can be answered", async () => {
      const onWatch = vi.fn();
      const { rerender } = await show("08:58:00", threeHours);
      const page = (behind: boolean) => (
        <LiveView
          form={DEFAULT_FORM} onChange={vi.fn()} replay={null} onReplay={vi.fn()} behind={behind} onOpen={vi.fn()} onWatch={onWatch}
        />
      );
      rerender(page(false));
      expect(onWatch).toHaveBeenLastCalledWith(null);
      await soundOn();
      expect(onWatch).toHaveBeenLastCalledWith(DEFAULT_FORM);
      rerender(page(true));
      played();
      expect(word()).toBeUndefined();
      expect(screen.getByRole("button", { name: "DubaiWork until 09:00Open the live board" })).toBeInTheDocument();
      await minutes(3);
      expect(screen.getByRole("button", { name: /^DubaiStop until/ })).toBeInTheDocument();
      expect(played().some((t) => t.type === "square")).toBe(true);
      press("Everyone has stopped");
      await minutes(2);
      expect(played()).toHaveLength(0);
      expect(recorded().map((e) => e.what)).toContain("Everyone has stopped");
      expect(recorded().map((e) => e.what).filter((w) => w.startsWith("No board open"))).toEqual([]);
    });

    it("still asks after a reload, a fresh forecast, or when it is turned on later", async () => {
      const first = await show("08:58:00", threeHours);
      first.unmount(); // the page was closed when the stop came
      const answer = liveAnswer("09:03:00");
      threeHours(answer);
      serve(answer);
      await open("2025-05-17T09:03:00");
      expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
      const hotter = liveAnswer("09:08:00");
      day("work:360:520 stop:520:600:heat off:600:1800")(hotter); // it should have begun earlier
      serve(hotter);
      await minutes(5);
      expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
      press("Everyone has stopped");
      await minutes(6);
      expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
    });

    it("blinks when the signal changes, and until somebody answers a stop", async () => {
      const blinks = () => document.querySelector(".board")!.hasAttribute("data-blink");
      await show("08:54:00", day("work:360:535 rest:535:537:cycle work:537:540 stop:540:600:heat off:600:1800"));
      expect(blinks()).toBe(false);
      await minutes(0.5);
      await act(() => vi.advanceTimersByTimeAsync(30_500));
      expect(word()).toBe("Rest");
      expect(blinks()).toBe(true); // with the alarm off too
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(blinks()).toBe(false);
      await soundOn();
      await minutes(5.5);
      expect(word()).toBe("Stop");
      expect(blinks()).toBe(true);
      press("Everyone has stopped");
      expect(blinks()).toBe(false);
    });

    it("comes back with the first touch after a reload", async () => {
      const strip = () => screen.queryByRole("button", { name: /^The alarm is silent/ });
      const first = await show("06:43:00");
      expect(strip()).not.toBeInTheDocument();
      await soundOn();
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
      press("Alarm on");
      expect(localStorage.getItem("heatguard-alarm")).toBe("on"); // a sleeve on the screen
      press("Turn the alarm off?");
      expect(localStorage.getItem("heatguard-alarm")).toBeNull();
    });

    it("wakes by itself on a screen that is allowed to", async () => {
      localStorage.setItem("heatguard-alarm", "on");
      await show("06:44:00");
      expect(screen.getByRole("button", { name: "Alarm on" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^The alarm is silent/ })).not.toBeInTheDocument();
      expect(played()).toHaveLength(0);
      await minutes(1.5);
      expect(played()).toHaveLength(4);
    });

    it("says so when the device will not keep its screen on", async () => {
      await show("06:10:00");
      expect(text()).not.toContain("This screen may turn itself off");
      await soundOn(); // this test's browser has no way to hold the screen
      expect(text()).toContain("This screen may turn itself off");
    });

    it("puts the signal over other windows when nobody can see the board", async () => {
      const notices: [string, NotificationOptions][] = [];
      vi.stubGlobal("Notification", class {
        static permission = "granted";
        constructor(title: string, options: NotificationOptions) { notices.push([title, options]); }
      });
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
      await show("06:43:00");
      await soundOn();
      await minutes(2.5);
      expect(word()).toBe("Rest");
      expect(notices).toHaveLength(0);
      hidden.mockReturnValue(true);
      await minutes(15);
      expect(notices.map(([title]) => title)).toEqual(["Work"]); // nobody drinks on a signal while they rest
      expect(notices[0][1]).toMatchObject({ body: "Rebar and formwork, Dubai", requireInteraction: false });
      hidden.mockRestore();
    });

    it("keeps quiet when the ban begins during the break", async () => {
      await show("12:29:00", day("rest:660:750:break stop:750:900:ban work:900:1080 off:1080:1800"));
      await soundOn();
      played();
      await minutes(2);
      expect(word()).toBe("Stop");
      expect(played()).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Everyone has stopped" })).not.toBeInTheDocument();
    });

    it("calls a stop that begins when the break is over", async () => {
      await show("11:58:00", (a) => {
        day("rest:660:720:break stop:720:900:ban work:900:1080 off:1080:1800")(a);
        a.shift = { ...a.shift, break_start_min: 660, break_min: 60 };
      });
      await soundOn();
      played();
      await minutes(2.5); // they would go back to work
      expect(word()).toBe("Stop");
      expect(played().filter((t) => t.type === "square").length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
    });

    it("is tried out at the furthest place before the first shift, on record", async () => {
      await show("05:30:00");
      press("Sound a stop for 20 seconds");
      await act(() => vi.advanceTimersByTimeAsync(50));
      expect(played().filter((t) => t.type === "square").length).toBeGreaterThan(20);
      press("No");
      expect(screen.getByText(/Add a loudspeaker/)).toBeInTheDocument();
      expect(recorded().map((e) => e.what)).toEqual(["Alarm test: not heard at the furthest place"]);
    });
  });

  it("starts a crew early, and ends the shift when someone says so twice", async () => {
    await show("04:40:00");
    expect(word()).toBe("Off shift");
    expect(screen.getByText("Shift starts at 06:00")).toBeInTheDocument();
    const early = liveAnswer("04:40:00");
    day("work:280:1080 off:1080:1800")(early);
    serve({ ...early, shift: { start_min: 280, end_min: 1080, break_start_min: 660, break_min: 240 } });
    press("Start work now");
    await settle();
    expect(asked()[0].today).toEqual({ start_min: 280, end_min: 1080, break_start_min: 660, break_min: 240 });
    expect(word()).toBe("Work");
    press("End the shift");
    expect(word()).toBe("Work");
    press("End it for everyone?");
    expect(word()).toBe("Off shift");
    press("Carry on with the shift");
    expect(word()).toBe("Work");
    expect(recorded().map((e) => e.what)).toEqual(
      expect.arrayContaining(["Shift ended by hand", "The shift goes on"]),
    );
  });

  it("says what to do for somebody who is ill, with the time and the number to call", async () => {
    await show("09:40:00");
    press("Someone is ill");
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("link", { name: /998/ })).toHaveAttribute("href", "tel:998");
    fireEvent.click(within(sheet).getAllByRole("button").at(-1)!);
  });

  it("plays a past day, labelled as one, and goes straight to any signal", async () => {
    const { onReplay } = await show(null);
    expect(screen.getByText("Replay of 17 May 2025. This is not today.")).toBeInTheDocument();
    expect(asked()[0]).toMatchObject({ replay: true, replay_on: "2025-05-17", today: null, reading: null });
    expect(word()).toBe("Work");
    fireEvent.click(within(tile("Stop")).getByRole("button"));
    expect(word()).toBe("Stop");
    await act(() => vi.advanceTimersByTimeAsync(5000)); // five minutes of the day
    expect(document.querySelector(".board-clock")).toHaveTextContent(/10:0[45]$/);
    expect(screen.queryByLabelText("WBGT, °C")).not.toBeInTheDocument();
    expect(recorded()).toHaveLength(0); // nobody's working day
    press("Pause");
    fireEvent.change(screen.getByLabelText("Time of day"), { target: { value: "730" } });
    expect(word()).toBe("Rest");
    press("Back to today");
    expect(onReplay).toHaveBeenCalledWith(null);
  });

  it("leads back to today when a past day cannot be fetched", async () => {
    offline();
    const { onReplay } = await open("2025-05-17T09:00:00", DEFAULT_FORM, "2025-05-17");
    expect(screen.getByRole("alert")).toHaveTextContent(/could not be reached/);
    expect(text()).not.toContain("Until the board is back"); // today's board is not gone
    press("Back to today");
    expect(onReplay).toHaveBeenCalledWith(null);
  });

  it("leaves nothing of a replay on the live board or its papers", async () => {
    const both = (a: LiveResponse) => {
      a.lanes = a.lanes.slice(0, 2);
      a.lanes.forEach((l) => Object.assign(l, { drinks: [], stretches: cut("work:360:540 stop:540:600:heat off:600:1800") }));
    };
    const { rerender } = await show("09:02:00", both);
    await minutes(1);
    const page = (replay: string | null) =>
      <LiveView form={DEFAULT_FORM} onChange={vi.fn()} replay={replay} onReplay={vi.fn()} />;
    const stops = () => JSON.parse(localStorage.getItem("heatguard-days")!).dubai.days[0].stops as { stopped_min: number | null }[];
    expect(stops().map((s) => s.stopped_min)).toEqual([null, null]);
    const past = replayAnswer();
    both(past);
    serve(past);
    rerender(page("2025-05-17"));
    await settle();
    pick("Blockwork");
    await minutes(3);
    press("Everyone has stopped");
    const today = liveAnswer("09:08:00");
    both(today);
    serve(today);
    rerender(page(null));
    await settle();
    expect(screen.getByLabelText<HTMLSelectElement>("Tasks on the board").selectedOptions[0].text).toBe("All tasks");
    expect(stops().map((s) => s.stopped_min)).toEqual([null, null]);
    expect(screen.getByRole("button", { name: "Everyone has stopped" })).toBeInTheDocument();
  });

  describe("while the form is being filled in", () => {
    it("asks for it to be put right before it shows a signal", async () => {
      await open("2025-05-17T06:10:00", { ...DEFAULT_FORM, tasks: [] });
      expect(screen.getByRole("alert")).toHaveTextContent("Add at least one task.");
      expect(live).not.toHaveBeenCalled();
      press("Change");
      expect(screen.getByRole("dialog", { name: "Site, hours and tasks" })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("keeps the signal while a task has no name, and drops it with the old place", async () => {
      const { rerender } = await show("06:10:00");
      const change = (form: typeof DEFAULT_FORM) =>
        rerender(<LiveView form={form} onChange={vi.fn()} replay={null} onReplay={vi.fn()} />);
      change({ ...DEFAULT_FORM, tasks: [{ ...DEFAULT_FORM.tasks[0], name: "" }] });
      await settle();
      expect(word()).toBe("Work");
      expect(screen.getByRole("alert")).toHaveTextContent("Give every task a name.");
      change({ ...DEFAULT_FORM, key: "", lat: "24", lon: "" });
      await settle();
      expect(word()).toBeUndefined();
    });

    it("can be typed into", async () => {
      vi.useRealTimers();
      serve(liveAnswer("06:10:00"));
      function Page() {
        const [form, setForm] = useState(DEFAULT_FORM);
        return <LiveView form={form} onChange={setForm} replay={null} onReplay={vi.fn()} />;
      }
      render(<Page />);
      await userEvent.click(screen.getByRole("button", { name: "Change site, hours or tasks" }));
      await userEvent.type(screen.getByLabelText(/Site name/), "Tower 4");
      expect(screen.getByLabelText(/Site name/)).toHaveValue("Tower 4");
      await userEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Tower 4, Dubai");
    });
  });
});
