import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MOST_READINGS, readLog } from "../lib/meterLog";
import type { ReadAs } from "../lib/meterLog";

const at = (text: string, as?: ReadAs) =>
  readLog(text, as).days.flatMap((d) =>
    d.readings.map(([min, c]) => `${d.date} ${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")} ${c}`),
  );
const ONE = ["2025-07-14 13:00 31.4"];

describe("a heat-meter log", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-03-01T09:00:00Z") }));
  afterEach(() => vi.useRealTimers());

  it.each([
    ["14/07/2025\t13:00\t31.4", "cells copied from a spreadsheet"],
    ["14/07/2025,13:00,31.4", "a CSV file"],
    ["14.07.2025;13:00;31,4", "a CSV file with decimal commas"],
    ["14/07/2025 13:00\t31.4 °C", "date and time in one cell, with the unit"],
    ["2025-07-14T13:00:00+03:00,31.4", "a logger's own time stamps"],
    ["14/07/2025 13:00 31.4", "spaces between"],
    ["14 July 2025  1:00 PM  31.4", "a month in words"],
    ["July 14, 2025\t1:00:00 PM\t31.4", "an American date in words"],
    ["14-Jul-25\t1 pm\t31.4C", "a short year"],
    ["14-Jul\t13:00\t31.4", "no year"],
    ["Mon 14/07/2025\t12:59–13:59\t31.4", "a period, by its start"],
    ["14/07/2025\t1300h\t31.4", "a time without its colon"],
    ['"14/07/2025","13:00","31.4","Rest, 15 min"', "cells in quotes, with a comma inside"],
    ["Date\tTime\tAir °C\tRH %\tWBGT °C\tAction\n14/07/2025\t13:00\t41.2\t38\t31.4\tRest 15 min", "headings"],
    ["Date\tTime\tWBGT in\tWBGT out\n14/07/2025\t13:00\t29.9\t31.4", "two kinds of WBGT"],
    ["Date,Hour,WBGT\n14/07/2025,13,31.4", "the hour as a number"],
    ["No.\tDate\tTime\tWBGT (°F)\n1\t14/07/2025\t13:00\t88.52", "Fahrenheit, and a line number"],
    ["\ufeffHeat log\r\n\r\nDate;WBGT;Time\r\n14/07/2025;31.4;13:00\r\n", "a title, empty lines and another order"],
    ["Date\t12:00\t13:00\t14:00\n14/07/2025\t\t31.4\t", "a day to a line, with the hours across the top"],
    ["Time\t13/07/2025\t14/07/2025\n13:00\t\t31.4", "an hour to a line, with the days across the top"],
  ])("reads %j", (text) => {
    const [line] = at(text);
    expect(line.replace("12:59", "13:00")).toBe(ONE[0]);
    expect(at(text)).toHaveLength(1);
  });

  it("carries a date down to the lines below it", () => {
    expect(at("14/07/2025\t07:00\t28\n\t08:00\t29.5\n\t09:00\t30\n15/07/2025\t07:00\t27")).toEqual([
      "2025-07-14 07:00 28", "2025-07-14 08:00 29.5", "2025-07-14 09:00 30", "2025-07-15 07:00 27",
    ]);
  });

  it("puts the day first when nothing says otherwise, and lets someone turn it round", () => {
    const text = "03/07/2025\t13:00\t31.4";
    expect(at(text)).toEqual(["2025-07-03 13:00 31.4"]);
    expect(readLog(text)).toMatchObject({ order: "day", example: "03/07/2025" });
    expect(at(text, { order: "month" })).toEqual(["2025-03-07 13:00 31.4"]);
  });

  it("knows an American log by its dates", () => {
    const text = [1, 2, 3, 4].map((d) => `7/${d}/2025\t13:00\t31.4`).join("\n");
    expect(readLog(text)).toMatchObject({ order: "month", from: "2025-07-01", to: "2025-07-04" });
    const sure = `${text}\n7/14/2025\t13:00\t31.4`;
    expect(readLog(sure)).toMatchObject({ order: null, example: null, to: "2025-07-14" });
    expect(readLog(sure, { order: "day" }).to).toBe("2025-07-14");
  });

  it("says what it took for granted", () => {
    expect(readLog("14-Jul\t13:00\t31.4").guessedYear).toBe(true);
    expect(readLog("14/07/2025\t13:00\t88.5")).toMatchObject({ fahrenheit: true, guessedYear: false });
    expect(at("14/07/2025\t13:00\t88.5")).toEqual(["2025-07-14 13:00 31.39"]);
    expect(readLog("Date\tTime\tWBGT sun\tWBGT shade\n14/07/2025\t13:00\t31.4\t29").column).toBe("WBGT sun");
  });

  it("counts the lines it could not use, and leaves figures out that no heat meter shows", () => {
    const log = readLog("14/07/2025\t13:00\t31.4\n14/07/2025\t14:00\tno reading\n14/07/2025\t15:00\t3.1");
    expect(log.readings).toBe(3 - 1);
    expect(log.days[0].readings).toEqual([[780, 31.4]]);
    expect(log.skipped).toEqual(["14/07/2025 14:00 no reading", "14/07/2025 15:00 3.1"]);
  });

  it("does not guess between two columns of figures", () => {
    expect(() => readLog("14/07/2025\t13:00\t41.2\t31.4")).toThrow("more than one column of figures");
  });

  it.each([["hello"], ["14/07/2025\t31.4"], ["13:00\t31.4"], [""]])("says what is missing from %j", (text) => {
    expect(() => readLog(text)).toThrow("Each line needs a date, a time and a WBGT figure");
  });

  it("averages a meter that writes every minute, and keeps the latest of a log that is too long", () => {
    const lines = [];
    for (let d = 1; d <= 4; d += 1) {
      for (let m = 300; m < 1380; m += 1) {
        lines.push(`2025-07-0${d},${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")},${m % 30 < 15 ? 31 : 32}`);
      }
    }
    const log = readLog(lines.join("\n"));
    expect(log).toMatchObject({ readings: 4320, cut: false });
    expect(log.days[0].readings.slice(0, 2)).toEqual([[300, 31.5], [330, 31.5]]);

    const year = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const long = readLog(year.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d},${String(h).padStart(2, "0")}:00,30`)).join("\n"));
    expect(long.cut).toBe(true);
    expect(long.to).toBe("2025-12-31");
    expect(long.days.reduce((n, d) => n + d.readings.length, 0)).toBe(MOST_READINGS);
  });
});

/** A log with headings: one date on every line, or only on the first. */
const logOf = (times: string, { date = "14/07/2025", once = false, head = "Date\tTime\tWBGT" } = {}) =>
  [head, ...times.split(" ").map((t, i) => `${once && i ? "" : date}\t${t}\t${30 + i}`)].join("\n");
/** "14 13:00 32", the day of the month, the time and the figure. */
const short = (text: string, as?: ReadAs) => at(text, as).map((l) => l.slice(8));

describe("a log that can be read wrongly", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-08-20T09:00:00Z") }));
  afterEach(() => vi.useRealTimers());

  it("has nothing to say about a plain one", () => {
    expect(readLog("Date\tTime\tWBGT\n14/07/2025\t12:00\t32.4\n14/07/2025\t13:00\t33.1", { ahead: 240 })).toEqual({
      days: [{ date: "2025-07-14", readings: [[720, 32.4], [780, 33.1]] }], readings: 2, from: "2025-07-14", to: "2025-07-14",
      order: null, orders: [], example: null, fahrenheit: false, guessedYear: false, filledYear: null, column: "WBGT",
      others: [], vague: null, noHalves: null, midnight: null, moved: null, skipped: [], undated: null, cut: false,
    });
  });

  describe("AM and PM", () => {
    it.each([
      ["Date\tTime\tAM/PM\tWBGT\n14/07/2025\t01:00\tPM\t32.4\n14/07/2025\t09:00\tAM\t30", ["14 09:00 30", "14 13:00 32.4"]],
      ["14/07/2025\t1:00\tPM\t32.4", ["14 13:00 32.4"]],
      ["Date\tTime\t\tWBGT\n14/07/2025\t12:30\ta.m.\t27\n14/07/2025\t12:30\tp.m.\t31", ["14 00:30 27", "14 12:30 31"]],
      ["Date\tTime\tAM/PM\tWBGT\n14/07/2025\t9:00\tA\t30\n14/07/2025\t1:00\tP\t32", ["14 09:00 30", "14 13:00 32"]],
      ["Date\tAM/PM\tTime\tWBGT\n14/07/2025\tPM\t1:00\t32", ["14 13:00 32"]],
      ["Date\tHour\tAM/PM\tWBGT\n14/07/2025\t1\tPM\t32\n14/07/2025\t11\tAM\t31", ["14 11:00 31", "14 13:00 32"]],
      ["Date\tFrom\t\tTo\t\tWBGT\n14/07/2025\t1:00\tPM\t2:00\tPM\t32", ["14 13:00 32"]],
      ["Date/Time\t\tWBGT\n14/07/2025 01:00\tPM\t32", ["14 13:00 32"]],
      ["14/07/2025\t13:00\tPM\t32", ["14 13:00 32"]],
      ["14/07/2025,3.30 pm,32", ["14 15:30 32"]],
      ["14/07/2025\t11:00 ص\t31\n14/07/2025\t01:00 م\t32", ["14 11:00 31", "14 13:00 32"]],
      ["14/07/2025\t11:00 AM\t31\n14/07/2025\t12 noon\t32\n14/07/2025\t1:00 PM\t33", ["14 11:00 31", "14 12:00 32", "14 13:00 33"]],
    ])("reads %j", (text, lines) => {
      expect(short(text)).toEqual(lines);
      expect(readLog(text)).toMatchObject({ noHalves: null, skipped: [] });
    });

    it("refuses a log that has them at some times only", () => {
      expect(() => readLog("14/07/2025\t9:00 AM\t30\n14/07/2025\t10:00\t31\n14/07/2025\t1:00\t32")).toThrow(
        "Some times say AM or PM and others do not, such as “10:00”.",
      );
    });
  });

  describe("twelve-hour times with neither", () => {
    it.each([
      ["10:00 11:00 12:00 1:00 2:00", "10:00 11:00 12:00 13:00 14:00"],
      ["10:00 11:00 12:00 01:00 02:00", "10:00 11:00 12:00 13:00 14:00"],
      ["12:00 1:00", "12:00 13:00"],
      ["7:00 10:00 1:00 4:00", "07:00 10:00 13:00 16:00"],
      ["6:00 8:00 10:00 12:00 2:00 4:00 6:00", "06:00 08:00 10:00 12:00 14:00 16:00 18:00"],
      ["2:00 1:00 12:00 11:00", "11:00 12:00 13:00 14:00"],
    ])("reads %j as %j, and as written when asked", (times, read) => {
      const text = logOf(times);
      expect(short(text).map((l) => l.slice(3, 8)).join(" ")).toBe(read);
      expect(readLog(text).noHalves).toMatchObject({ asWritten: false });
      const plain = [...new Set(times.split(" ").map((t) => t.padStart(5, "0")))].sort().join(" ");
      expect(short(text, { asWritten: true }).map((l) => l.slice(3, 8)).join(" ")).toBe(plain);
      expect(readLog(text, { asWritten: true }).noHalves).toMatchObject({ asWritten: true });
    });

    it("keeps each figure with its time, and names the first", () => {
      expect(short(logOf("11:00 12:00 1:00"))).toEqual(["14 11:00 30", "14 12:00 31", "14 13:00 32"]);
      expect(readLog(logOf("11:00 12:00 1:00")).noHalves).toEqual({ asWritten: false, time: "1:00", afternoon: "13:00" });
    });

    it("takes the other days of such a log the same way", () => {
      const later = "15/07/2025\t2:00\t33\n15/07/2025\t3:00\t33\n16/07/2025\t5:00\t25\n16/07/2025\t7:00\t26";
      expect(short(`${logOf("11:00 1:00")}\n${later}`)).toEqual([
        "14 11:00 30", "14 13:00 31", "15 14:00 33", "15 15:00 33", "16 05:00 25", "16 07:00 26",
      ]);
    });

    it("reads the hours across the top, and two meters one after the other", () => {
      expect(short("Date\t11:00\t12:00\t1:00\t2:00\n14/07/2025\t30\t31\t32\t33")).toEqual(
        ["14 11:00 30", "14 12:00 31", "14 13:00 32", "14 14:00 33"],
      );
      const two = ["A", "B"].flatMap((m) => ["11:00", "12:00", "1:00"].map((t) => `${m}\t14/07/2025\t${t}\t30`));
      expect(short(["Meter\tDate\tTime\tWBGT", ...two].join("\n"))).toEqual(["14 11:00 30", "14 12:00 30", "14 13:00 30"]);
    });

    it.each([
      ["22:00 23:00 00:00 01:00", "a night"],
      ["01:00 02:00 03:00 04:00", "the end of a night"],
      ["12:00 11:00 10:00 09:00 08:00 07:00 06:00 05:00", "newest first"],
      ["12:00 9:00 6:00", "newest first, with gaps"],
      ["12:00 06:00 10:00 08:00", "out of order"],
      ["11:00 05:00 06:00 07:00", "out of order, with the early hours last"],
      ["10:00 11:00 12:00 01:00 13:00", "a clock that runs to 24"],
    ])("leaves %j alone: %s", (times) => {
      const text = logOf(times);
      expect(readLog(text).noHalves).toBeNull();
      expect(short(text).map((l) => l.slice(3, 8))).toEqual(times.split(" ").map((t) => t.padStart(5, "0")).sort());
    });

    it("knows a log with the newest day first", () => {
      const text = ["16", "15", "14"].flatMap((d) => ["12:00", "05:00"].map((t) => `${d}/07/2025\t${t}\t30`)).join("\n");
      expect(readLog(text).noHalves).toBeNull();
      expect(short(text)[0]).toBe("14 05:00 30");
    });
  });

  describe("dates that cannot be read", () => {
    const days = (cell: string) => Array.from({ length: 9 }, (_, i) => `${i === 8 ? cell : "31/07/2025"}\t${i + 8}:00\t30`);
    it.each([["########"], ["15/072025"], ["1 Agustus 2025"], ["Tuesday"], ["15 Jul 20255"], ["1 août 2025"]])(
      "leaves the line of %j out, and the lines that go by it", (cell) => {
        const log = readLog(["Date\tTime\tWBGT", ...days(cell)].join("\n"));
        expect(log.days).toHaveLength(1);
        expect(log.days[0].readings).toHaveLength(8);
        expect(log.undated).toEqual({ lines: 1, cell });
        expect(log.skipped).toEqual([`${cell} 16:00 30`]);
        const below = readLog(["Date\tTime\tWBGT", ...days(cell), "\t17:00\t20"].join("\n"));
        expect(below.days[0].readings).toHaveLength(8);
        expect(below.undated?.lines).toBe(2);
      },
    );

    it("refuses a log that loses many lines so, and says what to do", () => {
      const log = (cell: string) => `Date\tTime\tWBGT\n31/07/2025\t13:00\t33\n${cell}\t13:00\t30\n${cell}\t14:00\t30`;
      expect(() => readLog(log("########"))).toThrow(
        "We could not read the dates of 2 lines, such as “########”. Make the column of dates wider",
      );
      expect(() => readLog(log("1 Agustus 2025"))).toThrow(
        "such as “1 Agustus 2025”. Write each date with its day, month and year",
      );
      expect(() => readLog("14 juin 2025\t13:00\t32")).toThrow("We could not read the date “14 juin 2025”.");
    });

    it("does not take a date from a remark instead", () => {
      const text = ["Date\tTime\tWBGT\tNote", ...days("31/07/2025"), "########\t17:00\t30\tchecked 01/02/2025"].join("\n");
      expect(readLog(text)).toMatchObject({ from: "2025-07-31", undated: { lines: 1, cell: "########" } });
    });

    it.each([
      ["14/07/2025\t12:00\t30\n\"\t13:00\t31", "a mark for the same"],
      ["14/07/2025\t12:00\t30\nditto\t13:00\t31", "a word for the same"],
      ["14/07/2025,12:00,30\n13:00,31", "no cell at all"],
      ["14/07/2025 12:00\t30\n13:00\t31", "a time in the same cell"],
      ["Date: 14/07/2025\nTime\tWBGT\n12:00\t30\n13:00\t31", "a date above the headings"],
    ])("carries the date down in %j: %s", (text) => {
      expect(short(text)).toEqual(["14 12:00 30", "14 13:00 31"]);
      expect(readLog(text)).toMatchObject({ skipped: [], undated: null });
    });

    it("gives a date without a year the year of those around it", () => {
      const text = (a: string, b: string) => `Date\tTime\tWBGT\n${a}\t13:00\t30\n${b}\t13:00\t31`;
      for (const b of ["15/07", "15-07", "15.07", "15-Jul", "Tue 15/07"]) {
        expect(at(text("14/07/2025", b))).toEqual(["2025-07-14 13:00 30", "2025-07-15 13:00 31"]);
        expect(readLog(text("14/07/2025", b))).toMatchObject({ guessedYear: false, filledYear: { date: "2025-07-15" } });
      }
      expect(at(text("31/12/2025", "01/01"))[1]).toBe("2026-01-01 13:00 31");
      expect(at(text("15/07", "16/07/2025"))[0]).toBe("2025-07-15 13:00 30");
    });

    it("takes the latest year when none of them has one", () => {
      expect(at("15/07\t13:00\t30\n16/07\t13:00\t31")).toEqual(["2026-07-15 13:00 30", "2026-07-16 13:00 31"]);
      expect(at("15/09 13:00\t30")).toEqual(["2025-09-15 13:00 30"]);
      expect(at("14 Jul 13:00\t30")).toEqual(["2026-07-14 13:00 30"]);
      expect(readLog("15/07\t13:00\t30")).toMatchObject({ guessedYear: true, filledYear: null });
    });
  });

  describe("the column of WBGT", () => {
    /** A line of 30, 31, 32, … under these headings. */
    const under = (...heads: string[]) =>
      `Date\tTime\t${heads.join("\t")}\n14/07/2025\t13:00\t${heads.map((_, i) => 30 + i).join("\t")}`;

    it.each([
      [["WBGT limit", "WBGT"], "WBGT", []],
      [["WBGT outdoor limit", "WBGT reading"], "WBGT reading", []],
      [["WBGT action level", "WBGT alarm", "Target WBGT", "WBGT max allowed", "TLV WBGT", "WBGT"], "WBGT", []],
      [["WBGT threshold", "WBGT out"], "WBGT out", []],
      [["WBGT min", "WBGT max", "WBGT avg"], "WBGT avg", ["WBGT min", "WBGT max"]],
      [["Min WBGT", "Mean WBGT", "WBGT"], "Mean WBGT", ["Min WBGT", "WBGT"]],
      [["WBGT min", "WBGT", "WBGT max"], "WBGT", ["WBGT min", "WBGT max"]],
      [["WBGT min", "WBGT max"], "WBGT max", ["WBGT min"]],
      [["WBGTi", "WBGTo"], "WBGTo", ["WBGTi"]],
      [["WBGT (in)", "WBGT (out)"], "WBGT (out)", ["WBGT (in)"]],
      [["WBGT ID", "WBGT OD"], "WBGT OD", ["WBGT ID"]],
      [["WBGT indoor", "WBGT outdoor"], "WBGT outdoor", ["WBGT indoor"]],
      [["WBGT_in", "WBGT_out_avg", "WBGT_out"], "WBGT_out_avg", ["WBGT_in", "WBGT_out"]],
      [["WBGT ID", "WBGT"], "WBGT", ["WBGT ID"]],
      [["WBGT Tower A", "WBGT Tower B"], "WBGT Tower A", ["WBGT Tower B"]],
      [["WBGT", "WBGT"], "WBGT, column 3", ["WBGT, column 4"]],
    ])("of %j is %j", (heads, column, others) => {
      const log = readLog(under(...heads));
      expect(log.column).toBe(column);
      expect(log.others.map((o) => o.name)).toEqual(others);
      const place = heads.findIndex((h, i) => h === column || column.endsWith(`column ${i + 3}`));
      expect(log.days[0].readings).toEqual([[780, 30 + place]]);
      for (const other of log.others) {
        const turned = readLog(under(...heads), { column: other.at });
        expect(turned.column).toBe(other.name);
        expect(turned.days[0].readings).toEqual([[780, 28 + other.at]]);
        expect(turned.others.map((o) => o.name)).toContain(column);
      }
    });

    it("reads two rows of headings as one", () => {
      const groups = readLog("\t\tWBGT\t\nDate\tTime\tIn\tOut\n14/07/2025\t13:00\t29\t32");
      expect(groups).toMatchObject({ column: "WBGT Out", others: [{ at: 2, name: "WBGT In" }] });
      const units = readLog("Date,Time,Temp,WBGT\n,,°F,°F\n14/07/2025,06:00,80,77\n14/07/2025,05:00,79,45");
      expect(units).toMatchObject({ fahrenheit: true, skipped: [] });
      expect(units.days[0].readings).toEqual([[300, 7.22], [360, 25]]);
    });

    it("stays with its column past a remark between the lines", () => {
      const text = "Date\tTime\tAir\tWBGT\n14/07/2025\t12:00\t40\t31\nLunch time\t\t\t\n14/07/2025\t13:00\t41\t32";
      expect(short(text)).toEqual(["14 12:00 31", "14 13:00 32"]);
    });
  });

  describe("a log of something else", () => {
    it.each([
      ["Temperature °C"], ["Air temp"], ["Humidity %"], ["RH"], ["Heat Index"], ["Globe"], ["Dry bulb"], ["Wet bulb"],
      ["Feels like"], ["Wind speed"], ["WBGT limit"], ["Workers"],
    ])("is refused under %j", (name) => {
      expect(() => readLog(`Date\tTime\t${name}\n14/07/2025\t13:00\t41\n14/07/2025\t14:00\t42`)).toThrow(
        `The figures are marked “${name}”. This check needs the WBGT that a heat meter shows.`,
      );
    });

    it("is refused also beside an empty column of WBGT, in a grid and without separators", () => {
      expect(() => readLog("Date\tTime\tAir temp\tWBGT\n14/07/2025\t13:00\t41\t")).toThrow("marked “Air temp”");
      expect(() => readLog("Air temperature\t12:00\t13:00\t14:00\n14/07/2025\t40\t41\t42")).toThrow("marked “Air temperature");
      expect(() => readLog("Date Time Temperature\n14/07/2025 13:00 41")).toThrow("marked “Date Time Temperature”");
    });

    it.each([["Reading"], ["Value"], ["Meter"], ["°C"], ["Valeur"], [""]])("is taken under %j, and said", (name) => {
      const log = readLog(`Date\tTime\t${name}\n14/07/2025\t13:00\t32`);
      expect(log).toMatchObject({ vague: name, column: null, readings: 1 });
    });

    it("keeps to the lines that say WBGT when each line names its measure", () => {
      const text = "Date\tTime\tMeasure\tValue\n14/07/2025\t13:00\tAir temp\t41\n14/07/2025\t13:00\tWBGT\t32";
      expect(short(text)).toEqual(["14 13:00 32"]);
    });

    it("has nothing to say without headings, or when they name WBGT in one cell", () => {
      expect(readLog("14/07/2025\t13:00\t32").vague).toBeNull();
      expect(readLog("Date Time WBGT\n14/07/2025 13:00 32")).toMatchObject({ vague: null, skipped: [] });
    });
  });

  describe("another time zone", () => {
    it.each([
      ["timestamp,wbgt\n2025-07-14T10:00:00Z,32", "14 14:00 32", "UTC"],
      ["14/07/2025\t10:00Z\t32", "14 14:00 32", "UTC"],
      ["2025-07-14T10:00:00.000Z,32", "14 14:00 32", "UTC"],
      ["2025-07-14T10:00:00+00:00,32", "14 14:00 32", "UTC"],
      ["2025-07-14T13:00:00+03:00,32", "14 14:00 32", "UTC+03:00"],
      ["2025-07-14T05:00:00-05:00,32", "14 14:00 32", "UTC−05:00"],
      ["14/07/2025 10:00 UTC\t32", "14 14:00 32", "UTC"],
      ["Time (UTC)\tWBGT\n2025-07-14 22:00\t32", "15 02:00 32", "UTC"],
      ["Date\tTime GMT\tWBGT\n14/07/2025\t21:00\t32", "15 01:00 32", "UTC"],
      ["Date\ttime_utc\tWBGT\n14/07/2025\t10:00\t32", "14 14:00 32", "UTC"],
      ['"Date Time, GMT+03:00","WBGT, °C"\n14/07/2025 13:00,32', "14 14:00 32", "UTC+03:00"],
      ["All times in UTC\nDate\tTime\tWBGT\n14/07/2025\t10:00\t32", "14 14:00 32", "UTC"],
    ])("is changed to the site’s in %j", (text, line, zone) => {
      expect(short(text, { ahead: 240 })).toEqual([line]);
      expect(readLog(text, { ahead: 240 }).moved).toMatchObject({ zone, to: line.slice(3, 8) });
      expect(() => readLog(text, { ahead: null })).toThrow(`The times are marked ${zone}, and we do not know the clock`);
    });

    it.each([
      ["2025-07-14T13:00:00+04:00,32"], ["2025-07-14T13:00:00+0400,32"], ["Date\tTime (UTC+4)\tWBGT\n14/07/2025\t13:00\t32"],
      ["14/07/2025\t13:00\t32"], ["14/07/2025\t13:00-14:00\t32"],
    ])("is the site’s own in %j", (text) => {
      expect(short(text, { ahead: 240 })).toEqual(["14 13:00 32"]);
      expect(readLog(text, { ahead: 240 }).moved).toBeNull();
    });
  });

  describe("midnight", () => {
    it("begins a new day where the date is written once", () => {
      const text = logOf("22:00 23:00 00:00 01:00", { once: true });
      expect(short(text)).toEqual(["14 22:00 30", "14 23:00 31", "15 00:00 32", "15 01:00 33"]);
      expect(readLog(text).midnight).toEqual({ time: "00:00", date: "2025-07-15" });
    });

    it("comes as often as the log passes it, and until the next date", () => {
      const text = `${logOf("20:00 02:00 20:00 02:00", { once: true })}\n18/07/2025\t20:00\t28`;
      expect(short(text)).toEqual(["14 20:00 30", "15 02:00 31", "15 20:00 32", "16 02:00 33", "18 20:00 28"]);
    });

    it("counts across the top of a grid, and backwards in a log with the newest first", () => {
      expect(short("Date\t20:00\t22:00\t00:00\t02:00\n14/07/2025\t30\t31\t32\t33")).toEqual(
        ["14 20:00 30", "14 22:00 31", "15 00:00 32", "15 02:00 33"],
      );
      const back = logOf("01:00 00:00 23:00 22:00", { once: true, date: "15/07/2025" });
      expect(short(back)).toEqual(["14 22:00 33", "14 23:00 32", "15 00:00 31", "15 01:00 30"]);
    });

    it.each([
      [logOf("22:00 23:00 00:00 01:00"), "a date on every line"],
      [logOf("20:00 11:00 07:00", { once: true }), "newest first"],
      [logOf("08:00 12:00 17:00", { once: true }), "one day"],
    ])("does not come in %j: %s", (text) => {
      const log = readLog(text);
      expect(log.midnight).toBeNull();
      expect(log.days).toHaveLength(1);
    });
  });

  describe("the year in front, with two digits", () => {
    it.each([
      ["25/07/14", "2025-07-14"], ["25-07-14", "2025-07-14"], ["25.07.14", "2025-07-14"], ["25/7/4", "2025-07-04"],
      ["25-Jul-14", "2025-07-14"], ["14/07/25", "2025-07-14"], ["14-Jul-25", "2025-07-14"], ["07/14/25", "2025-07-14"],
      ["14/07/2025", "2025-07-14"],
    ])("reads %s as %s without a doubt", (date, day) => {
      expect(readLog(`${date}\t13:00\t32`)).toMatchObject({ from: day, to: day, order: null });
    });

    it("says so when both can be, and keeps the days of a week together", () => {
      const one = "23/07/25\t13:00\t32";
      expect(readLog(one)).toMatchObject({ from: "2025-07-23", order: "day", orders: ["year"], example: "23/07/25" });
      expect(readLog(one, { order: "year" })).toMatchObject({ from: "2023-07-25", order: "year", orders: ["day"] });
      const week = (dates: string[]) => readLog(dates.map((d) => `${d}\t13:00\t32`).join("\n"));
      expect(week(["23/07/25", "24/07/25", "25/07/25"])).toMatchObject({ from: "2025-07-23", to: "2025-07-25", order: null });
      expect(week(["25/07/23", "25/07/24", "25/07/25"])).toMatchObject({ from: "2025-07-23", to: "2025-07-25" });
    });

    it("takes no reading from the future, and leaves an old log as it was", () => {
      expect(readLog("07/12/2026\t13:00\t32")).toMatchObject({ from: "2026-07-12", order: null });
      expect(readLog("03/07/2019\t13:00\t32")).toMatchObject({ from: "2019-07-03", order: "day", orders: ["month"] });
    });
  });

  it("does not cut a figure at its comma", () => {
    expect(short('"Date","Time","WBGT"\n"14/07/2025","13:00","32,4"')).toEqual(["14 13:00 32.4"]);
    expect(() => readLog("Date,Time,WBGT\n14/07/2025,13:00,32,4")).toThrow("“32,4” could be one figure or two");
    expect(() => readLog("Date Time WBGT Temp\n14/07/2025 13:00 32.4 41.0")).toThrow("more than one column of figures");
  });
});
