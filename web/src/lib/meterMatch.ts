import type { LogMatch, MeterLogResponse } from "../types";

/** The board from the weather alone, or with each reading typed in as it was taken. */
export type Way = "hourly" | "alone";

/** What the meter and the board each said of an hour at the stop line. */
export type Call = "missed" | "both" | "sooner" | "neither";

export interface Hour {
  /** "2025-07-14" and 13. */
  date: string;
  hour: number;
  /** As at the hour's first reading. */
  meter_c: number;
  board_c: number;
  call: Call;
}

export const boardOf = (row: MeterLogResponse["rows"][number], way: Way) => (way === "alone" ? row[2] : row[3]);

/** Every clock hour that has a reading, by the server's own count of the missed ones. */
export function hoursOf(check: MeterLogResponse, way: Way): Hour[] {
  const missed = new Set(check[way].missed);
  const sooner = new Set(check[way].sooner);
  const hours: Hour[] = [];
  let begun = "";
  check.rows.forEach((row, k) => {
    const hour = row[0].slice(0, 13);
    const reached = row[1] >= check.stop_c;
    if (hour !== begun) {
      begun = hour;
      hours.push({
        date: hour.slice(0, 10), hour: Number(hour.slice(11)), meter_c: row[1], board_c: boardOf(row, way),
        call: missed.has(k) ? "missed" : sooner.has(k) ? "sooner" : reached ? "both" : "neither",
      });
    } else if (reached && hours[hours.length - 1].call === "neither") hours[hours.length - 1].call = "both";
  });
  return hours;
}

/** Our marks, and which of them this way of working meets. */
export function marksOf(check: MeterLogResponse, way: Way) {
  const { marks, stop_hours } = check;
  const match: LogMatch = check[way];
  return {
    average: Math.abs(match.average_c) <= marks.average_c,
    close: match.within_1c_pct >= marks.within_1c_pct,
    /** Nothing to say of it while the meter never got to the line. */
    missed: stop_hours ? (100 * match.missed.length) / stop_hours <= marks.missed_pct : null,
  };
}

export const fairTest = ({ days, near_hours, marks }: MeterLogResponse) =>
  days >= marks.days && near_hours >= marks.near_hours;

/** Every reading against the board, for a spreadsheet. */
export function matchRows(check: MeterLogResponse): (string | number)[][] {
  const line = check.stop_c.toFixed(1);
  const acts = (c: number) => (Math.round((c + check.early_c) * 10) / 10 >= check.stop_c ? "yes" : "no");
  return [
    [
      "Date", "Time", "Meter °C", "Board, weather alone °C", "Board, readings typed in °C",
      `Meter at ${line}`, `Board stops at ${line}, weather alone`, `Board stops at ${line}, readings typed in`,
    ],
    ...check.rows.map(([at, meter, alone, hourly]) => [
      at.slice(0, 10), at.slice(11), meter, alone, hourly, meter >= check.stop_c ? "yes" : "no", acts(alone), acts(hourly),
    ]),
  ];
}
