import { beforeEach, describe, expect, it } from "vitest";

import {
  arrivalDay, breaksTooLittle, CITIES, COUNTRIES, DEFAULT_FORM, decodeForm, defaultShift, encodeForm, forgetSite, formProblem, fromLink,
  liveQuestion, loadForm, newSite, planQuestion, savedSites, saveForm, shiftQuestion, siteName, usualBlocks,
} from "../lib/question";
import { readHash, shareLink } from "../lib/view";
import { liveAsked, planAsked, siteCheckAsked } from "./fixtures/answers";

/** Copied from calendar_ban.py on purpose: the form must not start anyone inside a ban. */
const BANS: Record<string, [number, number]> = {
  AE: [750, 900], SA: [720, 900], QA: [600, 930], KW: [660, 960], OM: [750, 930], BH: [720, 960],
};

describe("the questions the page asks", () => {
  it("are the ones the API contract was captured with", () => {
    expect(planQuestion(DEFAULT_FORM, false)).toEqual(planAsked);
    expect(shiftQuestion(DEFAULT_FORM)).toEqual(siteCheckAsked);
    expect(liveQuestion(DEFAULT_FORM, {}, "2025-05-17")).toEqual(liveAsked);
  });

  it("start every country from an eight-hour shift outside its ban", () => {
    for (const { code } of COUNTRIES) {
      const blocks = usualBlocks({ ...DEFAULT_FORM, ...defaultShift(code) });
      expect(blocks.reduce((sum, b) => sum + b.end_min - b.start_min, 0)).toBe(480);
      const ban = BANS[code];
      if (ban) expect(blocks.every((b) => b.end_min <= ban[0] || b.start_min >= ban[1])).toBe(true);
    }
    expect(new Set(CITIES.map((c) => c.country)).size).toBe(COUNTRIES.length - 1);
  });

  it("send a point for a listed place that has no sample weather", () => {
    const singapore = { ...DEFAULT_FORM, key: "singapore", ...defaultShift("SG") };
    expect(shiftQuestion(singapore).site).toEqual({ name: "Singapore", lat: 1.35, lon: 103.82, country: "SG" });
    expect(shiftQuestion({ ...singapore, name: " Block 9 " }).site.name).toBe("Block 9");
    expect(shiftQuestion(singapore).limits).toMatchObject({ earliest_min: 420, latest_min: 1140 });
    expect(formProblem(singapore)).toBeNull();
  });
});

describe("a shift that the Gulf's break rule changes", () => {
  it.each([
    ["the form's own shift", {}, false],
    ["half an hour for lunch", { start: 360, end: 870, breakStart: 600, breakEnd: 630 }, true],
    ["straight through", { start: 360, end: 840, hasBreak: false }, true],
    ["six hours before the break", { start: 300, end: 960, breakStart: 660, breakEnd: 780 }, true],
    ["a half day", { start: 360, end: 660, hasBreak: false }, false],
    ["a half day with half an hour's break", { start: 360, end: 630, breakStart: 480, breakEnd: 510 }, false],
    ["twelve hours in two halves", { start: 300, end: 1140, breakStart: 660, breakEnd: 780 }, false],
    ["half an hour for lunch in Singapore", { key: "singapore", end: 870, breakStart: 600, breakEnd: 630 }, false],
    ["and in another country", { key: "", country: "ZZ", end: 870, breakStart: 600, breakEnd: 630 }, false],
  ] as const)("%s: %j", (_, change, changes) => {
    expect(breaksTooLittle({ ...DEFAULT_FORM, ...change })).toBe(changes);
  });
});

describe("a form that cannot be sent", () => {
  it.each([
    [{ key: "", lat: "", lon: "" }, /latitude and longitude/],
    [{ key: "", lat: "95", lon: "10" }, /not on the map/],
    [{ end: DEFAULT_FORM.start }, /end after it starts/],
    [{ start: 360, end: 1200, hasBreak: false }, /between 2 and 12/],
    [{ earliest: 600, latest: 660 }, /at least two hours/],
    [{ tasks: [] }, /at least one task/],
    [{ newArrivals: 60 }, /cannot outnumber/],
    [{ breakEnd: 1200 }, /up to eight hours/],
  ])("says what to fix: %j", (change, says) => {
    expect(formProblem({ ...DEFAULT_FORM, ...change })).toMatch(says);
  });

  it("is not reported when there is nothing to fix", () => {
    expect(formProblem(DEFAULT_FORM)).toBeNull();
    const [one, two] = DEFAULT_FORM.tasks;
    const same = (name: string) => formProblem({ ...DEFAULT_FORM, tasks: [{ ...one, name: "Blockwork" }, { ...two, name }] });
    expect(same(" blockwork ")).toBe("Two tasks are called “blockwork”. Give each one a name of its own.");
    expect(same("Blockwork, level 2")).toBeNull();
  });
});

describe("new arrivals", () => {
  // 17 June 2026 is a Wednesday, and Sunday is the usual day off in the UAE.
  const given = { ...DEFAULT_FORM, newArrivals: 6, newArrivalDay: 0, newArrivalAsOf: "2026-06-17" };

  it.each([
    ["2026-06-17", 0], ["2026-06-18", 1], ["2026-06-20", 3], ["2026-06-21", 3], ["2026-06-22", 4], ["2027-01-01", 13],
  ])("get used to the heat by one working day at a time: %s", (today, day) => {
    expect(arrivalDay(given, today)).toBe(day);
  });

  it("have the day off that is usual in their country", () => {
    expect(arrivalDay({ ...given, key: "riyadh" }, "2026-06-19")).toBe(1); // a Friday
    expect(arrivalDay({ ...given, key: "riyadh" }, "2026-06-20")).toBe(2);
  });

  it("who start tomorrow have started the day after, day off or not", () => {
    const soon = { ...given, newArrivalDay: -1, newArrivalAsOf: "2026-06-20" };
    expect([20, 21, 22].map((d) => arrivalDay(soon, `2026-06-${d}`))).toEqual([-1, 0, 1]);
  });

  it("stay on the day that was given when nobody knows when that was", () => {
    expect(arrivalDay({ ...given, newArrivalAsOf: "" }, "2026-06-30")).toBe(0);
  });
});

describe("a form in a link", () => {
  const form = { ...DEFAULT_FORM, name: "برج ٤ – टॉवर", contact: "+971 50 000 0000", crewSize: 120 };

  it("survives the trip, in any script", () => {
    const { view, form: opened } = readHash(new URL(shareLink("season", form)).hash);
    expect(view).toBe("season");
    expect(opened).toEqual({ ...form, contact: "" });
  });

  it("never carries the phone number", () => {
    expect(atob(encodeForm(form).replaceAll("-", "+").replaceAll("_", "/"))).not.toContain("+971");
  });

  it("is ignored when it is broken or has the wrong kind of answer", () => {
    expect(decodeForm("not-a-form")).toBeNull();
    expect(decodeForm(btoa(JSON.stringify({ ...DEFAULT_FORM, start: "six" })))).toBeNull();
    expect(readHash("#season?site=%%%").view).toBe("season");
    expect(readHash("#somewhere").view).toBe("live");
  });

  it("can open the live board on a past day", () => {
    expect(readHash("#live")).toMatchObject({ view: "live", replay: null });
    expect(readHash("#live?day=hot").replay).toBe("");
    expect(readHash("#live?day=2025-07-20").replay).toBe("2025-07-20");
    expect(readHash("#live?day=yesterday").replay).toBeNull();
  });
});

describe("the sites kept in this browser", () => {
  beforeEach(() => localStorage.clear());
  const site = (id: string, change = {}) => ({ ...DEFAULT_FORM, id, ...change });

  it("come back, and an unreadable list falls back to the defaults", () => {
    saveForm(site("a", { crewSize: 9 }));
    expect(loadForm().crewSize).toBe(9);
    localStorage.setItem("heatguard-sites", "{oops");
    expect(loadForm()).toEqual({ ...DEFAULT_FORM, id: expect.any(String) });
  });

  it("have a name of their own from the first time the page opens", () => {
    const { id } = loadForm();
    expect(id).not.toBe("");
    expect(loadForm().id).toBe(id);
  });

  it("stand in a list, the open one first, without those nobody has filled in", () => {
    loadForm();
    saveForm(site("a", { name: "Tower 4" }));
    saveForm(site("b", { name: "Yard 9" }));
    saveForm(site("a", { name: "Tower 4", crewSize: 9 }));
    expect(savedSites().map((s) => `${siteName(s)} ${s.crewSize}`)).toEqual(["Tower 4, Dubai 9", "Yard 9, Dubai 50"]);
    saveForm(newSite());
    saveForm(site("b", { name: "Yard 9" }));
    expect(savedSites().map(siteName)).toEqual(["Yard 9, Dubai", "Tower 4, Dubai"]);
    expect(forgetSite("b").map(siteName)).toEqual(["Tower 4, Dubai"]);
  });

  it("take a site from a link, and keep the phone number that was entered here", () => {
    saveForm(site("a", { name: "Tower 4", contact: "+971 50 000 0000" }));
    expect(fromLink(site("a", { crewSize: 9 }))).toMatchObject({ crewSize: 9, contact: "+971 50 000 0000" });
    expect(fromLink(site("b"))).toMatchObject({ id: "b", contact: "" });
    expect(fromLink(site("")).id).not.toBe(""); // a link from before sites had one
  });

  it("still open when one was saved before there was a list, or tasks could be put first", () => {
    const tasks = DEFAULT_FORM.tasks.map(({ name, intensity, place, hours }) => ({ name, intensity, place, hours }));
    localStorage.setItem("heatguard-site", JSON.stringify({ ...DEFAULT_FORM, crewSize: 9, tasks }));
    expect(loadForm()).toEqual({ ...DEFAULT_FORM, id: expect.any(String), crewSize: 9 });
  });
});
