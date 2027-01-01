import { beforeEach, describe, expect, it, vi } from "vitest";
import { boardMinute, readingDue } from "../lib/board";
import {
  answered, changesOn, changeSheets, exampleDay, loadSheets, noted, sources, stopLines,
} from "../lib/heatSheet";
import type { SheetDay, SheetHour } from "../lib/heatSheet";
import type { Entry } from "../lib/record";
import type { LiveLane, LiveResponse, Stretch } from "../types";
import { liveAnswer, replayAnswer } from "./fixtures/answers";

const cut = (spec: string): Stretch[] =>
  spec.split(" ").map((part) => {
    const [signal, start, end, reason = ""] = part.split(":");
    return { signal, reason, start_min: Number(start), end_min: Number(end) } as Stretch;
  });
const board = liveAnswer("06:00:00");
const [rebar, blockwork] = board.lanes;
const lane = (spec: string, from = rebar): LiveLane => ({ ...from, stretches: cut(spec) });
const DAY = "off:0:360 work:360:480 stop:480:660:heat rest:660:750:break stop:750:900:ban work:900:1080 off:1080:1800";
const KEY = "Rebar and formwork false";

/** The board written down at each of these minutes. */
const through = (minutes: number[], lanes: LiveLane[], change: (at: number) => Partial<LiveResponse> = () => ({})) =>
  minutes.reduce<SheetDay | undefined>(
    (day, at) => noted(day, { ...board, ...change(at) }, lanes, at, "Tower 4", at === 481 ? [KEY] : []), undefined,
  )!;

describe("the daily heat sheet", () => {
  beforeEach(() => localStorage.clear());

  it("writes each hour down while it runs, at its hottest, and then leaves it alone", () => {
    const hotter = (c: number) => () => ({ slots: board.slots.map((s) => ({ ...s, tdb_c: c })) });
    const lanes = (c: number) => [{ ...lane(DAY), wbgt_c: rebar.wbgt_c.map(() => c) }];
    let day = noted(undefined, { ...board, ...hotter(33)() }, lanes(28), 365, "Tower 4");
    day = noted(day, { ...board, ...hotter(35)() }, lanes(29.5), 400, "Tower 4");
    day = noted(day, { ...board, ...hotter(31)() }, lanes(27), 419, "Tower 4");
    day = noted(day, { ...board, ...hotter(40)() }, lanes(33), 420, "Tower 4");
    expect(day.hours.map((h) => [h.start_min, h.heat[0].wbgt_c, h.tdb_c, h.to_min])).toEqual([[360, 29.5, 35, 419], [420, 33, 40, 420]]);
    expect(day.hours[0].work).toEqual({ [KEY]: 60 });
  });

  it("gives the minutes of work in an hour, or why there are none", () => {
    const day = through([361, 421, 481], [lane("work:360:390 rest:390:420:cycle stop:420:480:heat rest:480:540:break work:540:600")]);
    expect(day.hours.map((h) => h.work[KEY])).toEqual([30, "Too hot", "Break"]);
  });

  it("leaves the work that was given in the running hour as the board gave it", () => {
    const at = (minute: number, spec: string) => ({ minute, lanes: [lane(spec)] });
    const work = (...notes: { minute: number; lanes: LiveLane[] }[]) =>
      notes.reduce<SheetDay | undefined>((day, n) => noted(day, board, n.lanes, n.minute, "Tower 4"), undefined)!.hours.map((h) => h.work[KEY]);
    const minutes = Array.from({ length: 21 }, (_, i) => at(600 + i, "work:360:1080"));
    // A reading at 10:20 stops the crew until 11:00. The server then draws the whole hour as a stop.
    expect(work(...minutes, at(621, "work:360:600 stop:600:660:heat work:660:1080"), at(659, "work:360:600 stop:600:660:heat work:660:1080"))).toEqual([21]);
    // A cooler one lets a resting crew start again: the rest they had stays a rest.
    const resting = Array.from({ length: 21 }, (_, i) => at(600 + i, "work:360:600 rest:600:645:cycle work:645:1080"));
    expect(work(...resting, at(621, "work:360:1080"))).toEqual([39]);
    // Opened at half past, only the timetable knows what was given before.
    expect(work(at(630, "work:360:1080"))).toEqual([60]);
  });

  it("keeps every stop, when everyone had stopped, and when it was over", () => {
    let day = through([470, 481], [lane(DAY)]);
    day = answered(day, [KEY], 484.6);
    for (const at of [500, 661, 751, 901]) day = noted(day, board, [lane(DAY)], at, "Tower 4");
    expect(day.stops).toMatchObject([
      { from_min: 480, why: "Too hot", asked: true, stopped_min: 484, again: "11:00" },
      { from_min: 750, why: "Midday ban", asked: false, stopped_min: null, again: "15:00" },
    ]);
  });

  it("puts a change that a fresh reading brings at the time the board showed it, not before", () => {
    let day = through([470, 481, 490], [lane(DAY)]);
    day = noted(day, board, [lane("off:0:360 work:360:600 stop:600:1080:heat off:1080:1800")], 492, "Tower 4");
    day = noted(day, board, [lane("off:0:360 work:360:480 stop:480:1080:heat off:1080:1800")], 520, "Tower 4");
    expect(day.stops.map((s) => [s.from_min, s.again])).toEqual([[480, "08:12"], [520, null]]);
    expect(noted(day, board, [lane(DAY)], 1081, "Tower 4").stops[1].again).toBe("Shift over");
  });

  describe("when the tasks change during a stop", () => {
    const write = (day: SheetDay, lanes: LiveLane[], minute: number, asked: string[] = []) =>
      noted(day, { ...board, new_arrivals_as_crew: lanes.length === 1 }, lanes, minute, "Tower 4", asked);
    const stops = ({ stops: all }: SheetDay) => all.map((s) => [s.crew, s.from_min, s.asked, s.stopped_min, s.again]);

    it("goes on under the new name of the task, with one line for the stop", () => {
      const renamed = { ...lane(DAY), task: "Steel fixing" };
      let day = write(through([470, 481], [lane(DAY), lane(DAY, blockwork)]), [renamed, lane(DAY, blockwork)], 482.5);
      day = write(answered(day, ["Steel fixing false"], 483), [renamed, lane(DAY, blockwork)], 661);
      expect(stops(day)).toEqual([
        ["Steel fixing false", 480, true, 483, "11:00"], ["Blockwork false", 480, false, null, "11:00"],
      ]);
      expect(day.crews.map((c) => c.name)).toEqual(["Steel fixing", "Blockwork"]);
      expect(day.hours.map((h) => h.work["Steel fixing false"])).toEqual([60, "Too hot", "Break"]);
      expect(stops(write(day, [lane(DAY), lane(DAY, blockwork)], 670))[0][0]).toBe(KEY); // and back again
    });

    it("ends the stop of a task that is taken off, and keeps the work it had", () => {
      const both = [lane(DAY), lane("off:0:360 work:360:1080 off:1080:1800", blockwork)];
      const day = write(through([470, 481], both), both.slice(1), 490);
      expect(stops(day)).toEqual([[KEY, 480, true, null, "Off the board at 08:10"]]);
      expect(day.crews).toHaveLength(2);
      const at_work = write(through([400], both), both.slice(1), 410);
      expect(at_work.hours[0].work).toEqual({ [KEY]: 40, "Blockwork false": 60 });
    });

    it("ends the stop of new arrivals who go back to work with the crew", () => {
      const row = (spec: string) => ({ ...lane(spec), new_arrivals: true });
      const crew = lane("off:0:360 work:360:1080 off:1080:1800");
      const out = "off:0:360 work:360:450 stop:450:1080:new off:1080:1800";
      let day = through([440, 451], [crew, row(out)]);
      day = write(day, [crew], 470);
      day = write(day, [crew], 500);
      day = write(day, [crew, row("off:0:360 work:360:510 stop:510:1080:heat off:1080:1800")], 511);
      expect(day.stops.map((s) => [s.from_min, s.why, s.again])).toEqual([[450, "No more hours", "07:50"], [510, "Too hot", null]]);
    });
  });

  it("puts a meter reading into the hour it was taken in", () => {
    const reading = { wbgt_c: 31.2, at: "2025-05-17T07:58+04:00", place: "sun" as const, ours_c: 30, above_c: 1.2 };
    const day = through([425, 481], [lane(DAY)], (at) => (at === 481 ? { reading } : {}));
    expect(day.hours.map((h) => h.meter)).toEqual([{ at: "07:58", wbgt_c: 31.2 }, null]);
  });

  it("puts crews that stopped together on one line", () => {
    const day = through([470, 481], [lane(DAY), lane(DAY, blockwork)]);
    expect(stopLines(answered(day, [KEY], 482).stops).map((l) => l.crews.length)).toEqual([1, 1]);
    expect(stopLines(day.stops.map((s) => ({ ...s, asked: true })))[0].crews).toHaveLength(2);
  });

  it("says where the figures came from, hour by hour only if that changed", () => {
    const hour = (start_min: number, from: string) => ({ start_min, from }) as SheetHour;
    expect(sources([hour(360, "forecast"), hour(420, "forecast")])).toBe("forecast");
    expect(sources([hour(360, "forecast"), hour(420, "meter on site at 07:10"), hour(480, "meter on site at 08:02")]))
      .toBe("06:00–07:00 forecast; 07:00–09:00 meter on site");
  });

  it("lists what else happened, without the signals and the readings in the table", () => {
    const day = through([425], [lane(DAY)], () => ({
      reading: { wbgt_c: 31.2, at: "2025-05-17T07:04+04:00", place: "sun", ours_c: 30, above_c: 1.2 },
    }));
    const entry = (time: string, what: string): Entry =>
      ({ date: "2025-05-17", time, site: "Tower 4", task: "", what, wbgt_c: null, source: "" });
    expect(changesOn(day, [
      entry("06:00", "Work"), entry("07:01", "Stop, too hot"), entry("07:02", "Everyone has stopped"),
      entry("07:04", "Meter reading 31.2 °C in the sun"), entry("07:20", "No board open from 07:10 to 07:20"),
    ]).map((e) => e.time)).toEqual(["07:20"]);
  });

  it("does not say that a crew worked on when the ban begins during its break", () => {
    const days = (spec: string, over = 900) => {
      const lanes = [lane(spec)];
      let sheet = [661, 751, over - 1].reduce<SheetDay | undefined>((day, at) => noted(day, board, lanes, at, "Tower 4"), undefined)!;
      sheet = noted(sheet, board, lanes, over, "Tower 4", [KEY]);
      sheet = noted(answered(sheet, [KEY], over + 1), board, lanes, 1081, "Tower 4");
      return sheet.stops.map(({ from_min, why, asked, stopped_min, again }) => [from_min, why, asked, stopped_min, again]);
    };
    const spec = "off:0:360 work:360:660 rest:660:750:break stop:750:900:ban";
    expect(days(`${spec} stop:900:1080:heat off:1080:1800`)).toEqual([
      [750, "Midday ban", false, null, "15:00"], [900, "Too hot", true, 901, "Shift over"],
    ]);
    expect(days(`${spec} work:900:1080 off:1080:1800`)).toEqual([[750, "Midday ban", false, null, "15:00"]]);
  });

  it("has no stop for new arrivals whose hours have yet to begin", () => {
    const row = { ...lane("off:0:360 stop:360:420:later work:420:480 stop:480:1080:new off:1080:1800"), new_arrivals: true };
    expect(through([361, 421, 481], [row]).stops.map((s) => [s.from_min, s.why])).toEqual([[480, "No more hours"]]);
  });

  it("makes an example of a past day that nobody answered", () => {
    const replay = replayAnswer();
    const day = exampleDay(replay, "Dubai");
    expect(day.hours).toHaveLength(12);
    expect(day.stops.length).toBeGreaterThan(0);
    expect(day.stops.every((s) => s.stopped_min === null && s.again !== null)).toBe(true);
    expect(sources(day.hours)).toBe("recorded weather");
  });

  it("keeps a month for each site, and fewer days when the browser is full", () => {
    const days = Array.from({ length: 40 }, (_, i) => ({ date: String(i) }) as SheetDay);
    expect(changeSheets("a", (s) => ({ ...s, days })).days).toHaveLength(31);
    changeSheets("b", (s) => ({ ...s, about: { ...s.about, meter: "M1" } }));
    expect(loadSheets("a").days).toHaveLength(31);
    expect(loadSheets("b").about).toEqual({ client: "", meter: "M1", calibrated: "" });
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (value.length > 400) throw new Error("full");
      real.call(this, key, value);
    });
    changeSheets("a", (s) => s);
    full.mockRestore();
    expect(loadSheets("a").days).toHaveLength(7);
  });
});

describe("a meter reading every hour", () => {
  const due = (minute: number, last: string | null = null) => readingDue({ ...board, lanes: [lane(DAY)] }, last, minute);

  it("is due as work begins, an hour after the last one, and again after the break", () => {
    expect(due(300)).toBeNull();
    expect(due(365)).toBe(360);
    expect(due(500, "2025-05-17T07:10+04:00")).toBe(490);
    expect(due(700, "2025-05-17T07:10+04:00")).toBeNull();
    expect(due(800, "2025-05-17T07:10+04:00")).toBeNull();
    expect(due(905, "2025-05-17T07:10+04:00")).toBe(900);
  });

  it("reads the time at the site with or without seconds", () => {
    expect(boardMinute("2025-05-17", "2025-05-17T07:10+04:00")).toBe(430);
    expect(boardMinute("2025-05-17", "2025-05-18T01:30:30+04:00")).toBe(1530.5);
  });
});
