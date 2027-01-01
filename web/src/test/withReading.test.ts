import { describe, expect, it } from "vitest";

import { stretchAt } from "../lib/board";
import { readingProblem, refusedLater, takenOn, withReading } from "../lib/withReading";
import type { LiveResponse, MeterReading } from "../types";
import { liveAnswer } from "./fixtures/answers";

const HEARD = Date.parse("2025-05-17T09:00:00+04:00");
const at = (minute: number) => new Date(HEARD + (minute - 540) * 60_000).toISOString();
const read = (wbgt_c: number, minute = 545, place: MeterReading["place"] = "sun"): MeterReading => ({ wbgt_c, at: at(minute), place });
const board = () => liveAnswer("09:00:00");
const signals = ({ lanes }: LiveResponse, minute: number) => lanes.map((l) => stretchAt(l, minute).signal);

describe("a reading worked in without a connection", () => {
  it("is read at the time it has at the site, and held against the figure for that place", () => {
    const answer = board();
    expect(takenOn(answer, HEARD, read(30))).toEqual({
      minute: 545, at: "2025-05-17T09:05+04:00", ours_c: answer.lanes[0].wbgt_c[18],
    });
    expect(takenOn(answer, HEARD, read(30, 1450)).at).toBe("2025-05-18T00:10+04:00");
    answer.lanes[1].place = "shade";
    answer.lanes[1].wbgt_c = answer.lanes[1].wbgt_c.map((c) => c && c - 2);
    expect(takenOn(answer, HEARD, read(30, 545, "shade")).ours_c).toBeCloseTo(answer.lanes[0].wbgt_c[18]! - 2);
  });

  it("stops every crew whose limit it is above, and lets the rest work less", () => {
    const answer = board();
    const lightStopsAbove = answer.lanes[2].limits.at(-1)!.up_to_c;
    const hot = withReading(answer, HEARD, read(lightStopsAbove + 0.1));
    expect(signals(hot, 546)).toEqual(["stop", "stop", "stop"]);
    expect(stretchAt(hot.lanes[0], 546)).toMatchObject({ signal: "stop", reason: "heat" });
    expect(signals(hot, 544)).toEqual(signals(answer, 544)); // the minutes before it stay as they were
    const steady = { ...answer, lanes: [{ // work from six, as hot all day
      ...answer.lanes[0], wbgt_c: answer.slots.map(() => 23), work_min: answer.slots.map(() => 60),
      stretches: [{ signal: "work" as const, reason: "" as const, start_min: 360, end_min: 1080 }],
    }] };
    const light = withReading(steady, HEARD, read(answer.lanes[0].limits.find((l) => l.work_min === 45)!.up_to_c));
    const hour = Array.from({ length: 60 }, (_, i) => stretchAt(light.lanes[0], 540 + i).signal);
    expect(hour.filter((s) => s === "work")).toHaveLength(45);
  });

  it("goes by the lowest limit of each hour, counted from where work began", () => {
    const answer = board();
    const [lane] = answer.lanes;
    const full = lane.limits.find((l) => l.work_min === 60)!.up_to_c;
    const heat = answer.slots.map((_, slot) => (slot === 19 ? full - 0.2 : 15)); // one warm half hour, 09:30 to 10:00
    const day = { ...answer, lanes: [{
      ...lane, wbgt_c: heat, work_min: answer.slots.map((_, slot) => (slot >= 12 && slot < 36 ? 60 : null)),
      stretches: [{ signal: "work" as const, reason: "" as const, start_min: 360, end_min: 1080 }],
    }] };
    const [after] = withReading(day, HEARD, read(15.5)).lanes;
    expect(after.work_min.slice(16, 22)).toEqual([60, 60, 45, 45, 60, 60]);
  });

  it("stops outdoor work above Qatar's legal limit, and only there", () => {
    const answer = board();
    answer.lanes[1].place = "indoor";
    answer.lanes.forEach((lane) => {
      lane.wbgt_c = answer.slots.map(() => 33);
      lane.limits = [{ work_min: 60, up_to_c: 40 }];
      lane.work_min = lane.work_min.map(() => 60);
      lane.stretches = [{ signal: "work", reason: "", start_min: 0, end_min: 1800 }];
    });
    const after = (country: string, wbgt_c: number, place: MeterReading["place"] = "sun") =>
      withReading({ ...answer, site: { ...answer.site, country } }, HEARD, read(wbgt_c, 545, place));
    expect(signals(after("QA", 32.2), 546)).toEqual(["stop", "work", "stop"]); // also when our own figure was higher
    expect(stretchAt(after("QA", 32.2).lanes[0], 546).reason).toBe("ban_heat");
    expect(signals(after("QA", 32.2), 571)).toEqual(["work", "work", "work"]); // the server had the rest right
    for (const fine of [after("QA", 32.1), after("QA", 32.2, "indoor"), after("AE", 32.2)]) {
      expect(signals(fine, 546)).toEqual(["work", "work", "work"]);
    }
  });

  it("counts for less with time, and for nothing after six hours", () => {
    const answer = board();
    const ours = answer.lanes[0].wbgt_c;
    const { lanes: [lane], slots } = withReading(answer, HEARD, read(ours[18]! + 2));
    const added = lane.wbgt_c.map((c, i) => Math.round((c! - ours[i]!) * 10) / 10);
    expect(added.slice(0, 18).every((x) => x === 0)).toBe(true);
    expect(added[18]).toBe(2);
    expect(added[22]).toBeCloseTo(2 * Math.exp(-115 / 120), 1);
    expect(added.slice(31).every((x) => x === 0)).toBe(true);
    expect(slots[18].wbgt_c! - answer.slots[18].wbgt_c!).toBeCloseTo(2, 1);
  });

  it("is the same when it is worked in twice", () => {
    const once = withReading(board(), HEARD, read(33));
    const twice = withReading(once, HEARD, read(33));
    expect(twice.lanes).toEqual(once.lanes);
  });

  it("never gives a crew more work in any hour, and never leaves a hole in the day", () => {
    for (let n = 0; n < 300; n++) {
      const answer = board();
      const minute = 360 + ((n * 37) % 720);
      const reading = read(22 + ((n * 7) % 150) / 10, minute, (["sun", "calm", "shade", "indoors"] as const)[n % 4]);
      const after = withReading(answer, HEARD, reading);
      after.lanes.forEach((lane, i) => {
        const before = answer.lanes[i];
        const minutes = (l: typeof lane) => Array.from({ length: 1800 }, (_, m) => stretchAt(l, m));
        const [now, was] = [minutes(lane), minutes(before)];
        // The past, the break, a stop and the time off stay what they were.
        expect(was.every((s, m) => s.signal === now[m].signal ||
          (m >= minute && (s.signal === "work" || (s.signal === "rest" && s.reason === "cycle"))))).toBe(true);
        // In any hour there is no more work than the limits of its half hours allow.
        const work = (from: number) => now.slice(from, from + 60).filter((s) => s.signal === "work").length;
        const limit = (slot: number) => Math.max(lane.work_min[slot] ?? 0, 30 * slot < minute ? before.work_min[slot] ?? 0 : 0);
        const most = (from: number) => Math.max(...[from, from + 30, from + 59].map((m) => limit(Math.floor(m / 30))));
        expect(Array.from({ length: 780 }, (_, m) => 300 + m).filter((from) => work(from) > most(from))).toEqual([]);
        expect(now.filter((s) => s.signal === "work").length).toBeLessThanOrEqual(was.filter((s) => s.signal === "work").length);
        expect(lane.stretches[0].start_min).toBe(before.stretches[0].start_min);
        lane.stretches.slice(1).forEach((s, k) => expect(s.start_min).toBe(lane.stretches[k].end_min));
        lane.drinks.filter((d) => d >= minute).forEach((d) => expect(stretchAt(lane, d).signal).toBe("work"));
      });
    }
  });

  it("is refused when the meter can't be showing WBGT", () => {
    const answer = board();
    const says = (wbgt_c: number) => readingProblem(answer, read(wbgt_c), takenOn(answer, HEARD, read(wbgt_c)));
    expect(says(51)).toMatch(/between 5 and 50/);
    expect(says(12)).toMatch(/^12\.0 °C is far below our figure of [\d.]+ °C\. Check/);
    expect(says(answer.lanes[0].wbgt_c[18]! - 4)).toBeNull();
    expect(refusedLater(read(12), new Error(says(12)!))).toBe(true);
    expect(refusedLater(read(13), new Error(says(12)!))).toBe(false);
    answer.reading = { wbgt_c: 36, at: "2025-05-17T08:30+04:00", place: "sun", ours_c: 29, above_c: 7 };
    expect(says(24)).toBeNull(); // the board stands on an earlier reading: only the server knows our own figure
  });
});
