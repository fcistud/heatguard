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

interface Shown {
  board: LiveResponse;
  lane: LiveLane;
  now: Now;
  minute: number;
}

/** Writes down every signal the board shows. `shown` is null in a replay: that is nobody's working day. */
export function useRecord(site: string, shown: Shown | null) {
  const [entries, setEntries] = useState<Entry[]>(loadRecord);
  const last = useRef("");

  const write = useCallback((what: string, wbgt_c: number | null = null, from?: number) => {
    if (!shown) return;
    const { board, lane, minute } = shown;
    const entry: Entry = {
      ...moment(board.date, minute), site, task: laneName(lane), what, wbgt_c,
      source: wbgt_c === null ? "" : heatFrom(board),
    };
    setEntries((before) => {
      const after = added(before, entry, moment(board.date, from ?? minute));
      if (after !== before) saveRecord(after);
      return after;
    });
  }, [shown, site]);

  const today = shown ? entries.filter((e) => e.site === site && e.date >= shown.board.date) : [];
  const begun = today.length > 0;
  useEffect(() => {
    if (!shown) return;
    const { board, lane, now, minute } = shown;
    const key = [site, board.date, laneName(lane), now.signal, now.start_min].join("|");
    if (key === last.current) return;
    last.current = key;
    if (now.signal === "off") {
      if (begun) write(SIGNAL_NAME.off, null, now.start_min); // an idle board has nothing to put on record
      return;
    }
    const why = now.signal === "drink" ? "" : REASON[now.stretch.reason].toLowerCase();
    write([SIGNAL_NAME[now.signal], why].filter(Boolean).join(", "), heatAt(lane, minute), now.start_min);
  }, [shown, site, begun, write]);

  return { today, all: entries, write };
}
