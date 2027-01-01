import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveLane, LiveResponse } from "../types";
import { DAY, heatAt } from "./board";
import type { Now } from "./board";
import { laneName, REASON, SIGNAL_NAME } from "./lane";
import { added, loadRecord, saveRecord } from "./record";
import type { Entry } from "./record";
import { hhmm } from "./time";

/** What the heat figure stood on when the board showed it. */
function heatFrom({ reading, nearby, weather }: LiveResponse): string {
  if (reading) return `meter on site at ${reading.at.slice(11, 16)}`;
  if (nearby?.kind === "sensors") return `government sensors at ${nearby.at.slice(11, 16)}`;
  if (nearby) return `forecast and ${nearby.name} at ${nearby.at.slice(11, 16)}`;
  return weather.source === "sample" ? "sample weather" : "forecast";
}

/** The date and time of a minute on the board's day: a night shift runs into the next one. */
function moment(date: string, minute: number) {
  const day = new Date(Date.parse(date) + (minute < DAY ? 0 : 864e5)).toISOString().slice(0, 10);
  return { date: day, time: hhmm(Math.floor(minute)) };
}

/** One crew's signal on the board. */
export interface Shown {
  lane: LiveLane;
  now: Now;
}

/**
 * Writes down every signal the board shows, the crew's first and then that of new arrivals beside it. `board` is
 * null in a replay: that is nobody's working day.
 */
export function useRecord(site: string, board: LiveResponse | null, minute: number, shown: Shown[]) {
  const [entries, setEntries] = useState<Entry[]>(loadRecord);
  const last = useRef(new Map<string, string>());

  const write = useCallback((what: string, lane: LiveLane, wbgt_c: number | null = null, from?: number) => {
    if (!board) return;
    const entry: Entry = {
      ...moment(board.date, minute), site, task: laneName(lane), what, wbgt_c,
      source: wbgt_c === null ? "" : heatFrom(board),
    };
    setEntries((before) => {
      const after = added(before, entry, moment(board.date, from ?? minute));
      if (after !== before) saveRecord(after);
      return after;
    });
  }, [board, minute, site]);

  const today = board ? entries.filter((e) => e.site === site && e.date >= board.date) : [];
  const begun = today.length > 0;
  useEffect(() => {
    if (!board) return;
    for (const { lane, now } of shown) {
      const crew = `${site}|${laneName(lane)}`;
      const key = [board.date, now.signal, now.start_min].join("|");
      if (key === last.current.get(crew)) continue;
      last.current.set(crew, key);
      if (now.signal === "off") {
        if (begun) write(SIGNAL_NAME.off, lane, null, now.start_min); // an idle board has nothing to put on record
        continue;
      }
      const why = now.signal === "drink" ? "" : REASON[now.stretch.reason].toLowerCase();
      write([SIGNAL_NAME[now.signal], why].filter(Boolean).join(", "), lane, heatAt(lane, minute), now.start_min);
    }
  }, [board, shown, minute, site, begun, write]);

  return { today, all: entries, write };
}
