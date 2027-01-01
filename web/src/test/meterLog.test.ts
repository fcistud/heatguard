import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MOST_READINGS, readLog } from "../lib/meterLog";

const at = (text: string, order?: "day" | "month") =>
  readLog(text, order).days.flatMap((d) =>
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
    expect(at(text, "month")).toEqual(["2025-03-07 13:00 31.4"]);
  });

  it("knows an American log by its dates", () => {
    const text = [1, 2, 3, 4].map((d) => `7/${d}/2025\t13:00\t31.4`).join("\n");
    expect(readLog(text)).toMatchObject({ order: "month", from: "2025-07-01", to: "2025-07-04" });
    const sure = `${text}\n7/14/2025\t13:00\t31.4`;
    expect(readLog(sure)).toMatchObject({ order: null, example: null, to: "2025-07-14" });
    expect(readLog(sure, "day").to).toBe("2025-07-14");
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
