import { describe, expect, it } from "vitest";

import { joined, stretchAt } from "../lib/board";
import { begun, carryOn, SOME_MIN } from "../lib/hour";
import type { LiveLane, LiveResponse, Stretch } from "../types";
import { liveAnswer } from "./fixtures/answers";

const [START, END] = [360, 1080];
const SAMPLE = liveAnswer("09:00:00");
const pace = (at: (slot: number) => number) =>
  Array.from({ length: 60 }, (_, slot) => (slot >= START / 30 && slot < END / 30 ? at(slot) : null));

/** One lane as the server lays it out: every hour begins with work, and is over after 60 minutes. */
function lane(crew: (number | null)[], allowed = crew, arrivals = false): LiveLane {
  const all: Stretch[] = [{ signal: "off", reason: "", start_min: 0, end_min: START }];
  const drinks: number[] = [];
  let from = -Infinity;
  let least = 60;
  let begun = !arrivals;
  for (let m = START; m < END; m++) {
    const [theirs, most] = [crew[Math.floor(m / 30)] ?? 0, allowed[Math.floor(m / 30)] ?? 0];
    const at = { start_min: m, end_min: m + 1 };
    if (theirs && m >= from + 60) [from, least] = [m, 60];
    if (most) least = Math.min(least, most);
    const works = most > 0 && m - from < least;
    begun ||= works;
    if (works) {
      all.push({ ...at, signal: "work", reason: "" });
      if ([18, 38, 58].includes(m - from) && m - from + 1 < least) drinks.push(m);
    } else if (most && begun) all.push({ ...at, signal: "rest", reason: "cycle" });
    else all.push({ ...at, signal: "stop", reason: !arrivals ? "heat" : begun ? "new" : "later" });
  }
  return {
    ...structuredClone(SAMPLE.lanes[0]), new_arrivals: arrivals, new_arrival_day: arrivals ? 1 : null, work_min: allowed, drinks,
    stretches: joined([...all, { signal: "off", reason: "", start_min: END, end_min: 1800 }]),
  };
}
const answer = (...lanes: LiveLane[]): LiveResponse => ({ ...SAMPLE, lanes });
const signals = (l: LiveLane, from: number, to: number) => {
  const runs: string[] = [];
  for (let m = from; m < to; m++) {
    const { signal } = stretchAt(l, m);
    if (!runs.at(-1)?.endsWith(signal)) runs.push(`${m} ${signal}`);
  }
  return runs;
};

/** A crew's day written out, "06:57/work 07:12/rest/cycle 08:00/off", with the same limit all day. */
function written(crew: string, most = 15): LiveResponse {
  const l = structuredClone(lane(pace(() => most)));
  const at = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  l.stretches = crew.split(" ").map((part, i, all): Stretch => {
    const [time, signal, reason = ""] = part.split("/");
    const end_min = i + 1 < all.length ? at(all[i + 1].split("/")[0]) : 1800;
    return { signal: signal as Stretch["signal"], reason: reason as Stretch["reason"], start_min: at(time), end_min };
  });
  l.drinks = [];
  return answer(l);
}

/** The same numbers on every run. */
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("a crew's hours, when a new answer comes in", () => {
  it("go on, so that a rest is never cut short", () => {
    const before = answer(lane(pace(() => 40)));
    // By now the first half hour was too hot to work in, so the server counts the hours from 06:30.
    const after = answer(lane(pace((slot) => (slot === 12 ? 0 : 40))));
    expect(signals(after.lanes[0], 360, 500)).toEqual(["360 stop", "390 work", "430 rest", "450 work", "490 rest"]);
    const next = carryOn(before, after, 405.4);
    expect(signals(next.lanes[0], 360, 500)).toEqual(["360 work", "400 rest", "420 work", "460 rest", "480 work"]);
    expect(next.lanes[0].drinks.slice(0, 5)).toEqual([378, 398, 438, 458, 498]);
  });

  it("call nobody back for a few minutes before a break, a stop or the end of the shift", () => {
    // Work began at 06:57, so every hour is over at three minutes to the hour.
    const raw = written("00:00/off 06:57/work 07:12/rest/cycle 07:57/work 08:00/stop/heat 11:00/rest/break 15:00/work 15:15/rest/cycle 16:00/off");
    const shown = ["417 work", "432 rest", "480 stop", "660 rest", "900 work"];
    expect(signals(begun(raw, 420).lanes[0], 417, 905)).toEqual(shown);
    expect(signals(carryOn(begun(raw, 420), raw, 450, { promised: true }).lanes[0], 417, 905)).toEqual(shown);
    expect(signals(carryOn(begun(raw, 420), raw, 478).lanes[0], 417, 905)).toEqual(shown); // in those very minutes
    // Somebody who is at work already goes on until the stop.
    const working = written("00:00/off 06:57/work 07:12/rest/cycle 07:57/work 09:00/off");
    expect(signals(carryOn(working, raw, 478).lanes[0], 417, 485)).toEqual(["417 work", "432 rest", "477 work", "480 stop"]);
  });

  it("call nobody out of a stop for a few minutes before the next rest", () => {
    const limit = (after: number) => answer(lane(pace((slot) => (slot < 14 ? 60 : after))));
    const stopped = carryOn(limit(60), limit(0), 421); // a minute into the crew's second hour
    const eased = carryOn(stopped, limit(15), 432); // the work in that hour would be over at 07:15
    expect(signals(eased.lanes[0], 360, 500)).toEqual(["360 work", "421 stop", "432 rest", "480 work", "495 rest"]);
  });

  it("are not moved by the same answer when work began at an odd minute", () => {
    const raw = written(
      "00:00/off 06:57/work 07:27/rest/cycle 07:57/work 08:00/rest/break 08:30/rest/cycle 08:57/work 09:27/rest/cycle 09:57/off", 30,
    );
    const first = begun(raw, 417);
    const shown = ["417 work", "447 rest", "537 work", "567 rest"];
    expect(signals(first.lanes[0], 417, 597)).toEqual(shown);
    for (const at of [450.5, 478, 490, 520]) {
      expect(signals(carryOn(first, raw, at, { promised: true }).lanes[0], 417, 597)).toEqual(shown);
    }
  });

  it("begin at the time a resting crew was given, also when it has a stop before that", () => {
    const told = answer(lane(pace((slot) => (slot < 16 || slot >= 30 ? 30 : 0)))); // back at work at 15:00
    const cooler = answer(lane(pace((slot) => (slot < 16 || slot >= 30 ? 30 : slot >= 21 && slot < 24 ? 15 : 0))));
    const works = (board: LiveResponse) => signals(board.lanes[0], 466, 960).filter((run) => run.endsWith("work"));
    expect(works(carryOn(told, cooler, 466))).toEqual(["630 work", "690 work", "900 work"]);
    expect(works(carryOn(told, cooler, 466, { promised: true }))).toEqual(["900 work"]);
  });

  it("go by a new limit from the next minute on", () => {
    const before = answer(lane(pace(() => 45)));
    const next = (most: number) => carryOn(before, answer(lane(pace(() => most))), 380).lanes[0];
    expect(signals(next(30), 360, 430)).toEqual(["360 work", "390 rest", "420 work"]);
    expect(signals(next(15), 360, 430)).toEqual(["360 work", "380 rest", "420 work"]);
  });

  it("stay as they are when the answer is the same", () => {
    const roll = dice(7);
    for (let n = 0; n < 40; n++) {
      const same = answer(lane(pace(() => [0, 15, 30, 45, 60][Math.floor(roll() * 5)])));
      const next = carryOn(same, same, START + roll() * (END - START), { promised: n % 2 === 0 });
      expect(next.lanes[0].stretches).toEqual(same.lanes[0].stretches);
      expect(next.lanes[0].drinks).toEqual(same.lanes[0].drinks);
    }
  });

  it("begin afresh when a stop has lasted as long as the crew was told", () => {
    const before = answer(lane(pace((slot) => (slot >= 16 && slot < 20 ? 0 : 40))));
    const after = answer(lane(pace(() => 40)));
    expect(signals(carryOn(before, after, 500, { promised: true }).lanes[0], 480, 660)).toEqual([
      "480 stop", "600 work", "640 rest",
    ]);
    expect(signals(carryOn(before, after, 500).lanes[0], 480, 660)).toEqual([
      "480 stop", "500 work", "540 rest", "560 work", "600 rest", "620 work",
    ]);
  });

  it("give new arrivals the crew's past when they get a row of their own", () => {
    const crew = pace(() => 45);
    const theirs = crew.map((most, slot) => (most !== null && slot >= 18 && slot < 22 ? 15 : most && 0));
    const before = { ...answer(lane(crew)), new_arrivals_as_crew: true };
    const after = { ...answer(lane(crew), lane(crew, theirs, true)), new_arrivals_as_crew: false };
    const row = carryOn(before, after, 400).lanes[1];
    expect(signals(row, 360, 680)).toEqual(["360 work", "400 stop", "540 work", "555 rest", "600 work", "615 rest", "660 stop"]);
  });

  it("have new arrivals rest with the crew when they join it in the middle of an hour", () => {
    const board = (first: number) => {
      const crew = pace((slot) => (slot === 12 ? first : slot < 16 ? 45 : 60));
      return answer(lane(crew), lane(crew, pace((slot) => (slot >= 16 && slot < 20 ? 60 : 0)), true));
    };
    // The crew's hours on the board begin at half past, in the new answer on the hour.
    const [crew, row] = carryOn(board(0), board(45), 455, { promised: true }).lanes;
    expect(signals(crew, 450, 540)).toEqual(["450 work", "495 rest", "510 work"]);
    expect(signals(row, 450, 540)).toEqual(["450 stop", "480 work", "495 rest", "510 work"]);
  });

  it("never let anybody work more in an hour than the limits on the board, however often it changes", () => {
    const over: string[] = [];
    const dry: string[] = [];
    const brief: string[] = [];
    let changes = 0;
    for (let n = 0; n < 60; n++) {
      const roll = dice(n);
      const some = (...of: number[]) => of[Math.floor(roll() * of.length)];
      let base = pace(() => some(0, 15, 30, 45, 45, 60));
      const served = () => {
        base = base.map((most) => (most === null || roll() < 0.8 ? most : some(0, 15, 30, 45, 60)));
        const from = some(12, 16, 20, 26);
        const theirs = base.map((most, slot) => most && (slot >= from && slot < from + 8 ? Math.min(most, some(0, 15, 30)) : 0));
        return answer(lane(base), lane(base, theirs, true));
      };
      let board = served();
      const lived: { works: boolean; most: number; drinks: boolean }[][] = [[], []];
      for (let m = START; m < END; m++) {
        if (m > START && roll() < 0.05) {
          board = carryOn(board, served(), m + roll(), { promised: roll() < 0.7 });
          changes++;
          for (const { stretches } of board.lanes) {
            stretches.forEach((s, i) => {
              if (s.signal === "work" && s.start_min >= m && s.end_min - s.start_min < SOME_MIN && ["rest", "stop"].includes(stretches[i - 1].signal)) {
                brief.push(`${n}: called back at ${s.start_min} until ${s.end_min}`);
              }
            });
          }
        }
        board.lanes.forEach((l, i) => lived[i].push({
          works: stretchAt(l, m).signal === "work", most: l.work_min[Math.floor(m / 30)] ?? 0, drinks: l.drinks.includes(m),
        }));
        // New arrivals rest and stop when the crew on their task does.
        if (lived[1].at(-1)!.works && !lived[0].at(-1)!.works) over.push(`${n}: new arrivals alone at ${m}`);
        board.lanes.forEach((l, i) => {
          if (l.drinks.includes(m) && !(lived[i].at(-1)!.works && stretchAt(l, m + 1).signal === "work")) dry.push(`${n}: a drink outside work at ${m}`);
        });
      }
      lived.forEach((minutes, i) => minutes.forEach((_, k) => {
        const hour = minutes.slice(k, k + 60);
        const work = hour.filter((x) => x.works).length;
        if (work > Math.max(...hour.map((x) => x.most))) over.push(`${n}: lane ${i}, ${work} minutes from ${START + k}`);
        // Half an hour of work in the heat never goes by without a drink.
        const half = minutes.slice(k, k + 32);
        if (half.length === 32 && half.every((x) => x.works && x.most < 60) && !half.some((x) => x.drinks)) dry.push(`${n}: lane ${i} from ${START + k}`);
      }));
    }
    expect(changes).toBeGreaterThan(1500);
    expect(over).toEqual([]);
    expect(dry).toEqual([]);
    expect(brief).toEqual([]);
  });
});
