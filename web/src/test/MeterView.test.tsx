import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../api";
import { MeterView } from "../components/meter/MeterView";
import doha from "../examples/meter-doha.json";
import { hoursOf, marksOf, matchRows } from "../lib/meterMatch";
import { DEFAULT_FORM } from "../lib/question";
import * as record from "../lib/record";
import type { MeterLogResponse } from "../types";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return { ...actual, api: { ...actual.api, meterCheck: vi.fn() } };
});
const meterCheck = vi.mocked(api.meterCheck);
const answer = () => structuredClone(doha) as unknown as MeterLogResponse;
const show = (form = DEFAULT_FORM, onChange = vi.fn()) => render(<MeterView form={form} onChange={onChange} />);
const LOG = "Date\tTime\tWBGT\n03/06/2026\t12:00\t32.4\n03/06/2026\t13:00\t33.1";
const compare = (text = LOG) => {
  fireEvent.change(screen.getByLabelText("Your readings"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
};
const heading = () => screen.findByRole("heading", { level: 1, name: /^The board was within/ });

describe("MeterView", () => {
  beforeEach(() => meterCheck.mockReset());

  it("sends the readings with the place, and leads with how close the board came", async () => {
    meterCheck.mockResolvedValue(answer());
    show();
    expect(screen.getByRole("button", { name: "Compare" })).toBeDisabled();
    compare();
    expect(await heading()).toHaveTextContent("The board was within 1 °C of your meter in 89% of readings");
    expect(meterCheck).toHaveBeenCalledWith({
      site: { key: "dubai", name: "" }, place: "sun", stop_c: 32.1,
      days: [{ date: "2026-06-03", readings: [[720, 32.4], [780, 33.1]] }],
    });
    expect(screen.getByText(/The meter reached 32.1 °C in 83 hours/)).toHaveTextContent(
      "The board would have missed 9 of them, or 19 without the meter.",
    );
  });

  it("holds the board to its marks, and says in words which ones it is off", async () => {
    meterCheck.mockResolvedValue(answer());
    show();
    compare();
    const table = within(await screen.findByRole("table", { name: "The board against the meter" }));
    expect(table.getByRole("row", { name: /^Stop hours missed/ })).toHaveTextContent("Stop hours missed23%too many11%too many≤ 5%");
    expect(table.getByRole("row", { name: /^Readings within/ })).toHaveTextContent("Readings within 1 °C72%89%≥ 70%");
    expect(screen.getByText("Either way, the board meets two of our three marks.")).toBeInTheDocument();
    expect(screen.queryByText(/a fair test from/)).not.toBeInTheDocument();
  });

  it("says when a log is too short to judge by, and when there was no stop to miss", async () => {
    const cool = answer();
    Object.assign(cool, { days: 1, near_hours: 2, stop_hours: 0, stop_c: 40 });
    cool.alone.missed = cool.hourly.missed = [];
    meterCheck.mockResolvedValue(cool);
    show();
    compare();
    expect(await screen.findByText(/^This log has 1 day, with 2 hours/)).toHaveTextContent("a fair test from 20 days and 60 such hours");
    expect(screen.getByText(/so there was no stop to miss/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No stop missed" })).toBeInTheDocument();
    expect(screen.getByText("Either way, the board meets both marks that this log can test.")).toBeInTheDocument();
  });

  it("lists the missed hours for the way that is chosen, and the rest go in the file", async () => {
    meterCheck.mockResolvedValue(answer());
    const download = vi.spyOn(record, "download").mockImplementation(() => undefined);
    show();
    compare();
    const missed = () => within(screen.getByRole("table", { name: "Hours that the board missed" })).getAllByRole("row");
    await heading();
    expect(missed()).toHaveLength(1 + 9);
    expect(missed()[1]).toHaveTextContent("1 June14:0032.5 °C31.3 °C");
    fireEvent.click(screen.getByRole("button", { name: "Weather alone" }));
    expect(missed()).toHaveLength(1 + 12);
    expect(screen.getByText("And 7 more, in the CSV file.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    const [name, csv] = download.mock.calls[0];
    expect(name).toBe("heatguard-meter-check.csv");
    expect(csv.split("\r\n")).toHaveLength(1 + 390);
    expect(csv).toContain("2026-06-01,14:00,32.5,");
  });

  it("says what is wrong with a log, and keeps what was typed", () => {
    show();
    compare("14/07/2025\t13:00\t41.2\t31.4");
    expect(screen.getByRole("alert")).toHaveTextContent("There is more than one column of figures");
    expect(screen.getByLabelText("Your readings")).toHaveValue("14/07/2025\t13:00\t41.2\t31.4");
    expect(meterCheck).not.toHaveBeenCalled();
  });

  it("says how it read the dates, and can turn them round", async () => {
    meterCheck.mockResolvedValue(answer());
    show();
    compare();
    await heading();
    expect(screen.getByText(/^Dates are read with the day first/)).toHaveTextContent("the log begins on 3 June 2026");
    fireEvent.click(screen.getByRole("button", { name: "Put the month first" }));
    await waitFor(() => expect(meterCheck.mock.calls.at(-1)?.[0].days[0].date).toBe("2026-03-06"));
  });

  describe("says how it read the log", () => {
    const lines = () =>
      within(screen.getByRole("list", { name: "How the log was read" })).queryAllByRole("listitem")
        .map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim());
    const sent = () => meterCheck.mock.calls[meterCheck.mock.calls.length - 1][0].days;
    const turn = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const read = async (text: string, form = DEFAULT_FORM) => {
      meterCheck.mockResolvedValue(answer());
      show(form);
      compare(text);
      await heading();
    };
    const DAY = "14/06/2026";

    it.each([
      [
        `Date\tTime\tWBGT\n${DAY}\t12:00\t32.4\n${DAY}\t13:00\t33.1`,
        "2 readings on 14 June 2026, from 12:00 to 13:00. The highest is 33.1 °C, at 13:00.",
      ],
      [`Date\tTime\tWBGT\n${DAY}\t12:00\t32`, "1 reading, on 14 June 2026 at 12:00: 32.0 °C."],
      [
        `Date\tTime\tWBGT out\n${DAY}\t07:00\t28\n15/06/2026\t13:00\t34.2\n17/06/2026\t18:00\t30\nAverage\t\t31`,
        "3 readings, from 14 June 2026 at 07:00 to 17 June 2026 at 18:00. " +
        "The highest is 34.2 °C, on 15 June 2026 at 13:00.",
      ],
    ])("in one line for a plain log: %j", async (text, line) => {
      await read(text);
      expect(lines()).toEqual([line]);
    });

    it("with what was read first, and then one line for each doubt", async () => {
      await read(`Date\tTime\tWBGT\n${DAY}\t7:00\t28\n\t1:00\t33\n\t7:00\t28\n\t1:00\t34`);
      expect(lines()).toEqual([
        "4 readings, from 14 June 2026 at 07:00 to 15 June 2026 at 13:00. " +
        "The highest is 34.0 °C, on 15 June 2026 at 13:00.",
        "The times do not say AM or PM. Those after noon are read as the afternoon, so 1:00 is 13:00. " +
        "Read them as they stand",
        "The log goes on to another day without a new date. We put 07:00 on 15 June 2026.",
      ]);
    });

    it("and refuses two meters in one log", () => {
      show();
      compare(`Location\tDate\tTime\tWBGT\nGate 1\t${DAY}\t13:00\t30.0\nRoof\t${DAY}\t13:00\t34.0`);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The log has more than one figure for the same time: 30 and 34 on 14 June 2026 at 13:00. " +
        "Paste the readings of one meter at a time, without other measures.",
      );
    });

    it("takes the hours after noon as the afternoon, or as they stand", async () => {
      await read(`Date\tTime\tWBGT\n${DAY}\t11:00\t31\n${DAY}\t12:00\t32\n${DAY}\t1:00\t33`);
      expect(lines()).toEqual([
        "3 readings on 14 June 2026, from 11:00 to 13:00. The highest is 33.0 °C, at 13:00.",
        "The times do not say AM or PM. Those after noon are read as the afternoon, so 1:00 is 13:00. " +
        "Read them as they stand",
      ]);
      turn("Read them as they stand");
      await waitFor(() => expect(sent()[0].readings).toEqual([[60, 33], [660, 31], [720, 32]]));
      expect(lines()).toEqual([
        "3 readings on 14 June 2026, from 01:00 to 12:00. The highest is 33.0 °C, at 01:00.",
        "The times do not say AM or PM. They are read as they stand, so 1:00 is early in the morning. " +
        "Read those after noon as the afternoon",
      ]);
      turn("Read those after noon as the afternoon");
      await waitFor(() => expect(lines()[1]).toContain("so 1:00 is 13:00"));
    });

    it("names the column of WBGT, and reads the log by another", async () => {
      await read(`Date\tTime\tWBGT min\tWBGT max\tWBGT avg\n${DAY}\t12:00\t30\t34\t32`);
      expect(lines()[1]).toBe("The figures are from the column “WBGT avg”. Use “WBGT min”Use “WBGT max”");
      turn("Use “WBGT max”");
      await waitFor(() => expect(sent()[0].readings).toEqual([[720, 34]]));
      expect(lines()[1]).toBe("The figures are from the column “WBGT max”. Use “WBGT min”Use “WBGT avg”");
    });

    it("changes times in UTC to the site’s, which another country has to give itself", async () => {
      await read("timestamp,wbgt\n2026-06-14T10:00:00Z,33", { ...DEFAULT_FORM, key: "doha" });
      expect(lines()[1]).toBe("The times were in UTC and were changed to the site’s time: 10:00 became 13:00.");
      expect(sent()).toEqual([{ date: "2026-06-14", readings: [[780, 33]] }]);
    });

    it("refuses times in UTC where the site’s clock is not known", () => {
      show({ ...DEFAULT_FORM, key: "", lat: "30", lon: "31", country: "ZZ" });
      compare("timestamp,wbgt\n2026-06-14T10:00:00Z,33");
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The times are marked UTC, and we do not know the clock of a site in another country. Change them to the site’s own time",
      );
    });

    it.each([
      [
        `Date\tTime\tWBGT\n${DAY}\t23:00\t30\n\t00:00\t29`,
        ["The log goes on to another day without a new date. We put 00:00 on 15 June 2026."],
      ],
      [`Date\tTime\tReading\n${DAY}\t12:00\t32`, ["The heading “Reading” does not say WBGT. The figures are read as WBGT."]],
      [`Date\tTime\t\n${DAY}\t12:00\t32`, ["No heading says WBGT. The figures are read as WBGT."]],
      [
        `Date\tTime\tWBGT\n${DAY}\t12:00\t32\n15/06\t12:00\t33`,
        ["Some dates have no year. We took it from the dates around them, so “15/06” is 15 June 2026."],
      ],
      [
        `Date\tTime\tWBGT\n${[8, 9, 10, 11, 12].map((h) => `${DAY}\t${h}:00\t30\n`).join("")}#####\t13:00\t30`,
        ["1 line had no reading that we could use, such as “##### 13:00 30”. The date could not be read: “#####”."],
      ],
      [`Date\tTime\tWBGT °F\n${DAY}\t12:00\t90`, ["Figures in °F were converted to °C."]],
    ])("in one more line for %j", async (text, said) => {
      await read(text);
      expect(lines().slice(1)).toEqual(said);
    });

    it("refuses a log of something else, and one that loses many dates", () => {
      show();
      compare(`Date\tTime\tAir temp\n${DAY}\t12:00\t41`);
      expect(screen.getByRole("alert")).toHaveTextContent("The figures are marked “Air temp”. This check needs the WBGT");
      compare(`Date\tTime\tWBGT\n${DAY}\t12:00\t32\n########\t12:00\t30`);
      expect(screen.getByRole("alert")).toHaveTextContent("We could not read the date “########”. Make the column of dates wider");
      expect(meterCheck).not.toHaveBeenCalled();
    });
  });

  it("takes a pasted log without a button, and a file", async () => {
    meterCheck.mockResolvedValue(answer());
    const { unmount } = show();
    const long = Array.from({ length: 8 }, (_, h) => `03/06/2026\t${h + 8}:00\t31.${h}`).join("\n");
    fireEvent.paste(screen.getByLabelText("Your readings"), { clipboardData: { getData: () => long } });
    await heading();
    expect(meterCheck.mock.calls[0][0].days[0].readings).toHaveLength(8);
    unmount();
    show();
    fireEvent.change(screen.getByLabelText("Choose a CSV file"), { target: { files: [new File([long], "log.csv")] } });
    await heading();
    expect(meterCheck).toHaveBeenCalledTimes(2);
  });

  it("asks for the cells of a spreadsheet file", async () => {
    show();
    fireEvent.change(screen.getByLabelText("Choose a CSV file"), { target: { files: [new File(["PK\u0003\u0004"], "log.xlsx")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Open it, copy the cells and paste them here");
  });

  it("passes on what the server says, and can try again", async () => {
    meterCheck.mockRejectedValueOnce(new ApiError("These readings are in the future.", 422)).mockResolvedValue(answer());
    show();
    compare();
    expect(await screen.findByRole("alert")).toHaveTextContent("These readings are in the future.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await heading()).toBeInTheDocument();
  });

  it("waits for a place before it asks", () => {
    show({ ...DEFAULT_FORM, key: "", lat: "", lon: "" });
    compare();
    expect(screen.getByText(/Enter the site’s latitude and longitude/)).toBeInTheDocument();
    expect(meterCheck).not.toHaveBeenCalled();
  });

  it("starts from Singapore’s own line there", async () => {
    meterCheck.mockResolvedValue(answer());
    show({ ...DEFAULT_FORM, key: "singapore" });
    compare();
    await heading();
    expect(meterCheck.mock.calls[0][0].stop_c).toBe(32);
  });

  it.each([["A weather station in Doha", "worked out from its measured air"], ["A heat meter in Singapore", "A government heat meter"]])(
    "opens the example %j without the server, and says that it is one",
    async (name, about) => {
      show();
      fireEvent.click(screen.getByRole("button", { name }));
      expect(await heading()).toHaveTextContent("of the meter in");
      expect(screen.getByText("This is an example.").closest("p")).toHaveTextContent(about);
      expect(meterCheck).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Compare your own readings" }));
      expect(screen.getByLabelText("Your readings")).toBeInTheDocument();
    },
  );
});

describe("the figures behind it", () => {
  it("puts every hour in one of four, as the server counted them", () => {
    for (const way of ["alone", "hourly"] as const) {
      const hours = hoursOf(answer(), way);
      const count = (call: string) => hours.filter((h) => h.call === call).length;
      expect(hours).toHaveLength(doha.hours);
      expect(count("missed")).toBe(doha[way].missed.length);
      expect(count("sooner")).toBe(doha[way].sooner.length);
      expect(count("missed") + count("both")).toBe(doha.stop_hours);
    }
  });

  it("counts an hour with two readings once", () => {
    const check = answer();
    check.rows = [["2026-06-01T13:00", 31.0, 31.0, 31.0], ["2026-06-01T13:30", 32.4, 32.0, 32.0], ["2026-06-01T14:00", 30, 30, 30]];
    check.hourly = { ...check.hourly, missed: [], sooner: [] };
    expect(hoursOf(check, "hourly").map((h) => h.call)).toEqual(["both", "neither"]);
  });

  it("agrees with the server about when the board stops", () => {
    const check = answer();
    const rows = matchRows(check).slice(1);
    for (const [way, at] of [["alone", 6], ["hourly", 7]] as const) {
      const wrong = rows.flatMap((r, k) => (r[5] === "yes" && r[at] === "no" ? [k] : []));
      expect(wrong).toEqual(check[way].missed);
      expect(rows.flatMap((r, k) => (r[5] === "no" && r[at] === "yes" ? [k] : []))).toEqual(check[way].sooner);
    }
    expect(marksOf(check, "hourly")).toEqual({ average: true, close: true, missed: false });
  });
});
