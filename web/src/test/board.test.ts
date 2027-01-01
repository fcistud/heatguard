import { describe, expect, it } from "vitest";
import {
  because, boardMinute, clock, coming, countdown, endAt, grouped, hoursOf, keepPromise, lasting, lastWork, localTime, lostToHeat,
  signalAt, startNow, stretchAt, turnAt,
} from "../lib/board";
import { hoursNow, readingNow, recall, remember, scopeOf } from "../lib/boardMemory";
import { forgetReadings, learnFrom, pastReadings } from "../lib/readings";
import { added, isOf, toCsv } from "../lib/record";
import type { Entry } from "../lib/record";
import { DEFAULT_FORM } from "../lib/question";
import type { LiveLane, Stretch } from "../types";
import { replayAnswer } from "./fixtures/answers";

const day = replayAnswer();
const [rebar] = day.lanes;
const at = (minute: number, lane = rebar) => signalAt(lane, minute, day.drink_minutes);

const cut = (spec: string): Stretch[] =>
  spec.split(" ").map((part) => {
    const [signal, start, end, reason = ""] = part.split(":");
    return { signal, reason, start_min: Number(start), end_min: Number(end) } as Stretch;
  });
const lane = (spec: string, drinks: number[] = []): LiveLane => ({ ...rebar, stretches: cut(spec), drinks });

describe("the signal at any minute", () => {
  it("follows the day's timetable", () => {
    expect(at(300).signal).toBe("off");
    expect(at(360)).toMatchObject({ signal: "work", start_min: 360, end_min: 405 });
    expect(at(405)).toMatchObject({ signal: "rest", end_min: 420 });
    expect(at(610)).toMatchObject({ signal: "stop", stretch: { reason: "heat" } });
    expect(at(700)).toMatchObject({ signal: "rest", stretch: { reason: "break" } });
    expect(at(1081).signal).toBe("off");
  });

  it("puts a drink inside the work, and gives the work back after it", () => {
    expect(at(377.9).signal).toBe("work");
    expect(at(378)).toMatchObject({ signal: "drink", start_min: 378, end_min: 380, stretch: { signal: "work" } });
    expect(at(380)).toMatchObject({ signal: "work", start_min: 360 });
  });

  it("lasts until the crew is told something else, whatever the reason", () => {
    const l = lane("work:360:645 rest:645:660:cycle rest:660:720:break work:720:750 stop:750:900:ban stop:900:1080:heat off:1080:1800");
    expect(at(650, l)).toMatchObject({ signal: "rest", stretch: { reason: "cycle" }, start_min: 645, end_min: 720 });
    expect(at(760, l)).toMatchObject({ signal: "stop", stretch: { reason: "ban" }, start_min: 750, end_min: 1080 });
    expect(at(910, l)).toMatchObject({ signal: "stop", stretch: { reason: "heat" }, start_min: 900, end_min: 1080 });
  });

  it("has a signal for every minute, and nothing after the timetable runs out", () => {
    for (const l of day.lanes) {
      for (let m = 0; m < 1800; m++) expect(stretchAt(l, m).end_min).toBeGreaterThan(m);
    }
    expect(at(1800).signal).toBe("off");
  });

  it("knows when each signal comes next, and that the end of the shift is a stop", () => {
    const next = coming(rebar, 361);
    expect(next.work?.at_min).toBe(420);
    expect(next.drink?.at_min).toBe(378);
    expect(next.rest?.at_min).toBe(405);
    expect(next.stop).toEqual({ at_min: 600, reason: "heat" });
    expect(coming(rebar, 1000).stop).toEqual({ at_min: 1080, reason: "end" });
    expect(coming(rebar, 1200)).toEqual({ work: null, drink: null, rest: null, stop: null });
  });

  it("goes back to the same work or rest after a drink", () => {
    expect(coming(rebar, 379, at(379)).work).toEqual({ at_min: 380, reason: "" });
    const l = lane("work:360:400 rest:400:420:cycle work:420:480 rest:480:510:cycle off:510:1800", [405, 418]);
    expect(coming(l, 406, at(406, l))).toMatchObject({ work: { at_min: 420 }, rest: { at_min: 407 } });
    expect(coming(l, 419, at(419, l))).toMatchObject({ work: { at_min: 420 }, rest: { at_min: 480 } });
  });
});

describe("the countdown", () => {
  const turn = (minute: number, l = rebar) => turnAt(l, at(minute, l), day.drink_minutes);

  it("runs to the next rest while the crew works", () => {
    expect(turn(361)).toEqual({ at_min: 405, what: "Rest" });
    expect(turn(379)).toEqual({ at_min: 380, what: "Back to work" });
  });

  it("runs to the next work for a crew that rests, past any stop or break in between", () => {
    expect(turn(406)).toEqual({ at_min: 420, what: "Work again" });
    expect(turn(590)).toEqual({ at_min: 900, what: "Work again" }); // rest, too hot, break
    expect(turn(610)).toEqual({ at_min: 900, what: "Work again" });
    expect(turn(1079)).toEqual({ at_min: 1080, what: "Shift ends" });
  });

  it("names a stop or a break that ends the work", () => {
    const l = lane("off:0:360 work:360:600 stop:600:660:ban work:660:720 rest:720:780:break work:780:840 off:840:1800");
    expect(turn(400, l)).toEqual({ at_min: 600, what: "Stop" });
    expect(turn(700, l)).toEqual({ at_min: 720, what: "Break" });
    expect(turn(800, l)).toEqual({ at_min: 840, what: "Shift ends" });
  });

  it("runs to a stop that follows a drink, not to the work after it", () => {
    const l = lane("off:0:330 work:330:360 rest:360:420:cycle stop:420:900:heat work:900:960 off:960:1800", [418]);
    expect(turn(419, l)).toEqual({ at_min: 420, what: "Stop" });
    expect(turn(400, l)).toEqual({ at_min: 900, what: "Work again" });
  });

  it("runs to the start of work for a crew that has not worked yet", () => {
    const l = lane("off:0:360 stop:360:420:later work:420:480 rest:480:540:cycle work:540:600 stop:600:1080:new off:1080:1800");
    expect(turn(370, l)).toEqual({ at_min: 420, what: "Start work" });
    expect(turn(500, l)).toEqual({ at_min: 540, what: "Work again" });
  });

  it("runs to the start before the shift, and stops after it", () => {
    expect(turn(100)).toEqual({ at_min: 360, what: "Shift starts" });
    expect(turn(1100)).toBeNull();
  });

  it("is written so that it reads at a glance", () => {
    expect([0.5, 1, 27.25, 59.9, 60, 125].map(countdown)).toEqual(["30 s", "1 min", "28 min", "1 h", "1 h", "2 h 05 min"]);
    expect([0.2, 21, 60, 160].map(lasting)).toEqual(["1 min", "21 min", "1 h", "2 h 40 min"]);
    expect([617.77, 1500].map(clock)).toEqual(["10:17", "01:00"]);
  });
});

describe("the reason", () => {
  const why = (minute: number, l = rebar) => because(day, l, at(minute, l), minute).replaceAll("\u00a0", " ");

  it("says what to do and at what heat", () => {
    expect(why(361)).toBe("45 minutes of work, then 15 of rest, each hour at 25.6 °C WBGT.");
    expect(why(379)).toBe("About 250 ml, a full cup, whether thirsty or not.");
    expect(why(610)).toBe(
      "Too hot for this task, at 30.9 °C WBGT. The limit is 30.5 °C. Keep drinking, a cup every 20 minutes.",
    );
  });

  it("says when an estimate is too close to a limit, and when a crew is held to the time it was given", () => {
    const close = { ...rebar, wbgt_c: rebar.wbgt_c.map(() => 30.3) };
    expect(why(610, close)).toMatch(/^30\.3 °C WBGT is an estimate, and too close to the limit of 30\.5 °C/);
    const held = { ...lane("work:360:600 work:900:1080 off:1080:1800") };
    held.stretches.splice(1, 0, { signal: "stop", reason: "heat", start_min: 600, end_min: 900, held: true });
    expect(why(610, held)).toMatch(/Nobody is called back before the time they were given/);
  });

  it("says why a crew does not start for half an hour", () => {
    expect(why(610, lane("work:360:600 stop:600:630:short stop:630:900:heat work:900:1080 off:1080:1800"))).toBe(
      "Work would have to stop again within half an hour. Keep drinking, a cup every 20 minutes.",
    );
  });

  it("tells new arrivals whose hours have not begun from those who have done theirs", () => {
    const arrivals = (spec: string, new_arrival_day = 1) => ({ ...lane(spec), new_arrivals: true, new_arrival_day });
    const l = arrivals("off:0:360 stop:360:420:later work:420:480 stop:480:1080:new off:1080:1800");
    expect(why(370, l)).toMatch(/^New arrivals begin at 07:00\. Their hours are in the coolest part of the shift\./);
    expect(why(500, l)).toMatch(/^New arrivals have no more hours in the heat today\./);
    const none = "off:0:360 stop:360:1080:later off:1080:1800";
    expect(why(370, arrivals(none, -1))).toBe("New arrivals start tomorrow. Today they stay out of the heat.");
    expect(why(370, arrivals(none))).toBe("New arrivals have no hours in the heat in this shift.");
  });

  it("names the heat that Qatar's law goes by: open sun, the crew's place or the meter", () => {
    const stop = lane("off:0:360 stop:360:1080:ban_heat off:1080:1800");
    const said = (sun: number, here: number, read: number | null = null, at = "10:10") => {
      const answer = structuredClone(day);
      answer.slots[20].wbgt_c = sun;
      answer.reading = read === null ? null
        : { wbgt_c: read, at: `${day.date}T${at}+04:00`, place: "shade", ours_c: here, above_c: 0 };
      const l = { ...stop, wbgt_c: stop.wbgt_c.map(() => here) };
      return because(answer, l, signalAt(l, 610, 2), 610).replaceAll("\u00a0", " ").replace(/ Keep drinking.*/, "");
    };
    const law = "Qatar’s law stops outdoor work above 32.1 °C WBGT, at any hour.";
    expect(said(33, 30)).toBe(`${law} It is 33.0 °C in open sun.`);
    expect(said(31, 32.6)).toBe(`${law} It is 32.6 °C where this crew works.`);
    expect(said(31, 30, 32.3)).toBe(`${law} It is 32.3 °C on the meter.`);
    expect(said(31.9, 30, 32.3, "08:40")).toBe(`${law} 31.9 °C in open sun is an estimate, and too close to that.`);
  });

  it("gives the law in words, and says when the work is over for the day", () => {
    expect(why(700, lane("work:360:660 stop:660:780:ban work:780:840 off:840:1800"))).toMatch(day.legal.description);
    expect(why(700, lane("work:360:660 stop:660:840:strain off:840:1800"))).toMatch(/No more work for this task today/);
    expect(why(700, lane("stop:0:1800:no_weather"))).toMatch(/no signal to work on/);
  });
});

describe("a new forecast", () => {
  const before = lane("off:0:360 work:360:405 rest:405:420:cycle work:420:480 off:480:1800");

  it("does not call a resting crew back early", () => {
    const after = lane("off:0:360 work:360:480 off:480:1800");
    const { stretches } = keepPromise(before, after, 408, 2);
    expect(stretches.map((s) => ({ ...s, held: undefined }))).toEqual(
      cut("off:0:360 work:360:405 rest:405:420:cycle work:420:480 off:480:1800"),
    );
    expect(stretches.filter((s) => s.held)).toHaveLength(1);
  });

  it("keeps the whole time that was given, through the break and the stop that follow", () => {
    const told = lane("off:0:360 work:360:570 rest:570:600:cycle stop:600:660:heat rest:660:900:break work:900:1080 off:1080:1800");
    const after = lane("off:0:360 work:360:660 rest:660:900:break work:900:1080 off:1080:1800", [590, 618, 958]);
    const kept = keepPromise(told, after, 580, 2);
    expect([585, 610, 655].map((m) => at(m, kept).signal)).toEqual(["rest", "rest", "rest"]);
    expect(turnAt(kept, at(585, kept), 2)).toEqual({ at_min: 900, what: "Work again" });
    expect(kept.drinks).toEqual([958]); // no drink signal for people who rest
  });

  it("does not turn a stop into short spells of work and rest before its time is up", () => {
    const told = lane("off:0:360 work:360:480 stop:480:600:heat work:600:1080 off:1080:1800");
    const after = lane(
      "off:0:360 work:360:480 rest:480:510:cycle work:510:540 rest:540:570:cycle work:570:600 rest:600:630:cycle work:630:1080 off:1080:1800",
    );
    const kept = keepPromise(told, after, 490, 2);
    expect([495, 520, 560, 599].map((m) => at(m, kept).signal)).toEqual(["stop", "stop", "stop", "stop"]);
    expect(at(601, kept).signal).toBe("rest");
  });

  it("lets the hours of new arrivals move while they have not begun", () => {
    const told = lane("off:0:360 stop:360:600:later work:600:660 stop:660:1080:new off:1080:1800");
    const sooner = lane("off:0:360 stop:360:480:later work:480:540 stop:540:1080:new off:1080:1800");
    expect(keepPromise(told, sooner, 400, 2)).toBe(sooner);
  });

  it("counts at once when it is stricter, or when the crew is at work", () => {
    const stop = lane("off:0:360 stop:360:480:heat off:480:1800");
    expect(keepPromise(before, stop, 408, 2).stretches).toEqual(stop.stretches);
    const easier = lane("off:0:360 work:360:480 off:480:1800");
    expect(keepPromise(before, easier, 390, 2)).toBe(easier);
  });
});

describe("hours for today", () => {
  it("starts now and keeps the usual end and break while there is time left", () => {
    expect(startNow(DEFAULT_FORM, 312.6)).toEqual({ start_min: 312, end_min: 1080, break_start_min: 660, break_min: 240 });
    expect(startNow(DEFAULT_FORM, 700)).toEqual({ start_min: 700, end_min: 1080, break_start_min: null, break_min: 0 });
  });

  it("gives a crew that starts late its usual length of work, with a break, inside the timetable", () => {
    expect(startNow(DEFAULT_FORM, 1213)).toEqual({ start_min: 1213, end_min: 1770, break_start_min: 1530, break_min: 60 });
    expect(startNow(DEFAULT_FORM, 1430)).toEqual({ start_min: 1430, end_min: 1740, break_start_min: null, break_min: 0 });
    // Five minutes after a night shift from 20:00 to 05:00: not a shift of almost 24 hours.
    const night = { ...DEFAULT_FORM, start: 1200, end: 1740, hasBreak: false };
    expect(startNow(night, 305)).toMatchObject({ start_min: 305, end_min: 930 }); // nine hours of work and a break
    expect(startNow(night, 1100)).toMatchObject({ start_min: 1100, end_min: 1740 });
  });

  it("takes a plan's hours, split or not", () => {
    expect(hoursOf([{ start_min: 240, end_min: 540 }, { start_min: 960, end_min: 1140 }])).toEqual({
      start_min: 240, end_min: 1140, break_start_min: 540, break_min: 420,
    });
    expect(hoursOf([{ start_min: 240, end_min: 540 }]).break_start_min).toBeNull();
  });

  it("ends the shift where someone ended it", () => {
    const over = endAt(rebar, 500);
    expect(over.stretches.at(-1)).toEqual({ signal: "off", reason: "", start_min: 500, end_min: 1800 });
    expect(over.drinks.every((d) => d < 500)).toBe(true);
    expect(endAt(rebar, 200).stretches).toHaveLength(1);
    expect(at(379, endAt(rebar, 379)).signal).toBe("off"); // in the middle of a drink
  });

  it("counts what the heat takes, without the break and the ban", () => {
    expect(lostToHeat(rebar)).toBe(60); // 10:00 to the break
    expect(lostToHeat(lane("work:0:60 stop:60:120:strain rest:120:180:break stop:180:300:ban stop:300:330:heat"))).toBe(90);
  });
});

describe("several crews on one board", () => {
  const names = (minute: number, lanes = day.lanes) =>
    grouped(lanes, minute, day.drink_minutes).map((g) => `${g.now.signal} ${g.lanes.map((l) => l.task).join("+")}`);

  it("puts the strictest signal first, and the hardest task first within it", () => {
    expect(names(410)).toEqual(["rest Rebar and formwork", "work Blockwork", "work Snagging"]);
    expect(names(700)).toEqual(["rest Rebar and formwork+Blockwork+Snagging"]);
    expect(names(700, [...day.lanes].reverse())).toEqual(["rest Rebar and formwork+Blockwork+Snagging"]);
  });

  it("keeps crews apart that change at different times", () => {
    const sooner = { ...lane("work:360:400 off:400:1800"), task: "Digging" };
    expect(names(380, [lane("work:360:500 off:500:1800"), sooner])).toHaveLength(2);
  });

  it("gives new arrivals who are done no time to work again", () => {
    const done = { ...lane("work:360:420 stop:420:660:new rest:660:900:break work:900:1080 off:1080:1800"), new_arrivals: true };
    expect(grouped([done], 500, 2)[0].turn).toBeNull();
  });

  it("gives new arrivals the time they begin, and none when they have no hours today", () => {
    const turn = (spec: string) => grouped([{ ...lane(spec), new_arrivals: true }], 370, 2)[0].turn;
    expect(turn("stop:360:420:later work:420:480 stop:480:1080:new off:1080:1800")).toEqual({ at_min: 420, what: "Start work" });
    expect(turn("stop:360:1080:later off:1080:1800")).toBeNull();
  });

  it("knows the last work before a stop, with the rest that belongs to it", () => {
    const l = lane("work:360:405 rest:405:420:cycle work:420:465 rest:465:480:cycle stop:480:900:heat off:900:1800");
    expect(lastWork(l, 370)).toBeNull();
    expect(lastWork(l, 430)).toEqual({ finish_min: 465, stop_min: 480 });
    expect(lastWork(l, 470)).toBeNull(); // they rest already
    expect(lastWork(lane("work:360:600 rest:600:660:break work:660:720 off:720:1800"), 590)).toBeNull();
  });
});

describe("the clock at the site", () => {
  it("counts on past midnight for a night shift", () => {
    expect(boardMinute("2026-05-20", "2026-05-20T10:10:30+04:00")).toBe(610.5);
    expect(boardMinute("2026-05-20", "2026-05-21T02:30:00+04:00")).toBe(1590);
    expect(localTime("Asia/Dubai", Date.UTC(2026, 4, 20, 21, 5))).toEqual({ date: "2026-05-21", minute: 65 });
  });
});

describe("what the board remembers", () => {
  const night = { start_min: 1200, end_min: 1740, break_start_min: null, break_min: 0 };
  const memory = { ...recall(scopeOf(DEFAULT_FORM)), hours: { date: "2026-05-20", tz: "Asia/Dubai", today: night } };
  const dubai = (d: number, h: number) => Date.UTC(2026, 4, d, h - 4);

  it("keeps changed hours for their own day, and through the night that follows", () => {
    expect(hoursNow(memory, dubai(20, 9))).toBe(night);
    expect(hoursNow(memory, dubai(21, 3))).toBe(night);
    expect(hoursNow(memory, dubai(21, 6))).toBeNull();
    expect(hoursNow(memory, dubai(19, 9))).toBeNull();
  });

  it("drops a reading after six hours", () => {
    const reading = { wbgt_c: 31, at: "2026-05-20T06:00:00Z", place: "sun" as const };
    expect(readingNow({ ...memory, reading }, Date.UTC(2026, 4, 20, 11, 59))).toBe(reading);
    expect(readingNow({ ...memory, reading }, Date.UTC(2026, 4, 20, 12, 1))).toBeNull();
  });

  it("keeps every site apart, also two in the same city", () => {
    const [tower, yard] = ["a1", "b2"].map((id) => scopeOf({ ...DEFAULT_FORM, id }));
    remember(tower, { hours: memory.hours });
    remember(yard, { ill: 5 });
    remember(tower, { ended: { date: "2026-05-20", at_min: 900 } });
    expect(recall(tower)).toMatchObject({ hours: memory.hours, ended: { at_min: 900 }, ill: null });
    expect(recall(yard)).toMatchObject({ hours: null, ended: null, ill: 5 });
    expect(recall(scopeOf({ ...DEFAULT_FORM, id: "a1", key: "doha" })).hours).toBeNull();
    localStorage.setItem("heatguard-boards", "not json");
    expect(recall(tower).hours).toBeNull();
  });

  it("keeps the last month's readings of a site's own meter, each of them once", () => {
    const taken = (at: string, above_c: number) =>
      ({ ...day, reading: { at, above_c, place: "sun" as const, wbgt_c: 31, ours_c: 30 } });
    const now = Date.now();
    const [old, late] = [40, 2].map((d) => new Date(now - d * 864e5).toISOString());
    learnFrom("a1 dubai", taken(old, 2));
    learnFrom("a1 dubai", taken(late, 1));
    learnFrom("a1 dubai", taken(late, 1));
    learnFrom("a1 dubai", day); // no reading in it
    expect(pastReadings("a1 dubai")).toEqual([{ at: late, above_c: 1, place: "sun" }]);
    expect(pastReadings("b2 dubai")).toEqual([]);
    forgetReadings("a1 dubai");
    expect(pastReadings("a1 dubai")).toEqual([]);
  });
});

describe("the day's record", () => {
  const entry = (time: string, what: string, change: Partial<Entry> = {}): Entry => ({
    date: "2026-05-20", time, site: "Tower 4, Dubai", task: "Rebar", what, wbgt_c: 30.9, source: "forecast", ...change,
  });
  const from = (time: string) => ({ date: "2026-05-20", time });

  it("has each signal once, however often the page is opened", () => {
    let all = added([], entry("06:00", "Work"), from("06:00"));
    all = added(all, entry("06:18", "Drink"), from("06:18"));
    all = added(all, entry("06:20", "Work"), from("06:00")); // the same work, after the drink
    all = added(all, entry("06:31", "Work"), from("06:00")); // the page was reloaded
    expect(all.map((e) => e.time)).toEqual(["06:00", "06:18"]);
    all = added(all, entry("07:04", "Work"), from("07:00")); // the next hour's work, on a page opened late
    all = added(all, entry("07:04", "Work", { task: "Snagging" }), from("07:00"));
    expect(all.map((e) => `${e.time} ${e.task}`).slice(2)).toEqual(["07:04 Rebar", "07:04 Snagging"]);
  });

  it("keeps two sites with the same name apart, and a site that gets another name together", () => {
    const own = entry("06:00", "Work", { scope: "a1 dubai" });
    expect(isOf(own, { scope: "b2 dubai", site: own.site })).toBe(false);
    expect(isOf(own, { scope: "a1 dubai", site: "Tower 5" })).toBe(true);
    expect(isOf(entry("06:00", "Work"), { scope: "a1 dubai", site: own.site })).toBe(true); // from before sites had one
    const beside = added([own], entry("06:00", "Work", { scope: "b2 dubai" }), from("06:00"));
    expect(beside).toHaveLength(2);
    expect(added(beside, entry("06:05", "Work", { scope: "a1 dubai", site: "Tower 5" }), from("06:00"))).toBe(beside);
  });

  it("opens in a spreadsheet, whatever a task is called", () => {
    const file = toCsv([
      entry("10:00", "Stop, too hot"),
      entry("10:02", "Everyone has stopped", { task: '=HYPERLINK("x")', wbgt_c: null, source: "" }),
      entry("10:05", "Meter reading", { site: "برج ٤", task: "-1", wbgt_c: -0.5 }),
    ]);
    expect(file.split("\r\n")).toEqual([
      "Date,Time,Site,Task,Entry,WBGT °C,Heat figure from",
      '2026-05-20,10:00,"Tower 4, Dubai",Rebar,"Stop, too hot",30.9,forecast',
      `2026-05-20,10:02,"Tower 4, Dubai","'=HYPERLINK(""x"")",Everyone has stopped,,`,
      "2026-05-20,10:05,برج ٤,'-1,Meter reading,-0.5,forecast",
    ]);
  });
});
