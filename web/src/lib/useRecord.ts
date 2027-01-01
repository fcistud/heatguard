import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveLane, LiveResponse } from "../types";
import { DAY, heatAt } from "./board";
import type { Now } from "./board";
import { laneKey, laneNames, REASON, SIGNAL_NAME } from "./lane";
import { added, loadRecord, RECORD_KEY, saveRecord } from "./record";
import type { Entry } from "./record";
import { hhmm } from "./time";
import type { Call } from "./useCalls";

const KEY = "heatguard-seen";
/** The board says so every half minute, and a silence longer than this goes on record. */
const BEAT_MS = 30_000;
const SILENCE_MS = 5 * 60_000;
const UNANSWERED_MIN = [5, 15];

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

/** The last thing put on record for every crew, so that a reload does not say it all again. */
interface Seen {
  scope: string;
  date: string;
  minute: number;
  at: number;
  crews: Record<string, string>;
}

function lastSeen(scope: string, date: string): Seen | null {
  try {
    const seen = JSON.parse(localStorage.getItem(KEY) ?? "null") as Seen | null;
    return seen?.scope === scope && seen.date === date && seen.crews ? seen : null;
  } catch {
    return null;
  }
}

function keepSeen(seen: Seen): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    /* private browsing */
  }
}

interface Watch {
  scope: string;
  site: string;
  /** Null in a replay: that is nobody's working day. */
  board: LiveResponse | null;
  minute: number;
  clock: number;
  crews: { lane: LiveLane; now: Now }[];
  calls: Call[];
}

/** Writes down every signal the board shows for every task, and whatever somebody does about it. */
export function useRecord({ scope, site, board, minute, clock, crews, calls }: Watch) {
  const [entries, setEntries] = useState<Entry[]>(loadRecord);
  const seen = useRef<Seen | null>(null);
  const told = useRef(new Set<string>());

  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === RECORD_KEY) setEntries(loadRecord());
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  /** Another window on the same site keeps the same record, so it is read again before anything is added. */
  const put = useCallback((lines: { what: string; task?: string; wbgt_c?: number | null; from?: number; at?: number }[]) => {
    if (!board) return;
    const before = loadRecord();
    const after = lines.reduce((all, { what, task = "", wbgt_c = null, from, at }) => added(all, {
      ...moment(board.date, at ?? minute), site, task, what, wbgt_c, source: wbgt_c === null ? "" : heatFrom(board),
    }, moment(board.date, from ?? at ?? minute)), before);
    if (after !== before) saveRecord(after);
    setEntries(after);
  }, [board, minute, site]);
  const write = useCallback((what: string, task = "") => put([{ what, task }]), [put]);

  const working = crews.some((c) => c.now.signal !== "off");
  const today = board ? entries.filter((e) => e.site === site && e.date >= board.date) : [];
  const begun = today.length > 0;
  useEffect(() => {
    if (!board || !crews.length) return;
    const old = seen.current?.scope === scope && seen.current.date === board.date
      ? seen.current : lastSeen(scope, board.date);
    const lines: Parameters<typeof put>[0] = [];
    const worked = old !== null && Object.values(old.crews).some((what) => what !== SIGNAL_NAME.off);
    if (old && clock - old.at > SILENCE_MS && (worked || working)) {
      const [from, to] = [Math.max(old.minute, board.shift.start_min), Math.min(minute, board.shift.end_min)];
      const gap = [from, to].map((m) => hhmm(Math.floor(m))).join(" to ");
      if ((to - from) * 60_000 > SILENCE_MS) lines.push({ what: `No board open from ${gap}` });
    }
    const now: Record<string, string> = { ...old?.crews };
    const changes = new Map<string, { what: string; wbgt_c: number | null; from: number; lanes: LiveLane[] }>();
    for (const { lane, now: its } of crews) {
      const key = laneKey(lane);
      const why = its.signal === "drink" ? "" : REASON[its.stretch.reason].toLowerCase();
      const what = [SIGNAL_NAME[its.signal], why].filter(Boolean).join(", ");
      if (now[key] === what) continue;
      now[key] = what;
      if (its.signal === "off" && !begun) continue; // an idle board has nothing to put on record
      const wbgt_c = its.signal === "off" ? null : heatAt(lane, minute);
      const same = changes.get(`${what} ${wbgt_c}`);
      if (same) same.lanes.push(lane);
      else changes.set(`${what} ${wbgt_c}`, { what, wbgt_c, from: its.start_min, lanes: [lane] });
    }
    const everyone = crews.map((c) => c.lane);
    for (const { lanes, ...line } of changes.values()) lines.push({ ...line, task: laneNames(lanes, everyone) });
    for (const call of calls) {
      for (const after of UNANSWERED_MIN) {
        const name = `${board.date} ${call.crew} ${call.at_min} ${after}`;
        if (clock - call.since < after * 60_000 || told.current.has(name)) continue;
        told.current.add(name);
        const lane = everyone.find((l) => laneKey(l) === call.crew);
        lines.push({ what: `Stop not answered after ${after} minutes`, task: lane && laneNames([lane], everyone), from: call.at_min });
      }
    }
    if (lines.length) put(lines);
    const due = !old || clock - old.at >= BEAT_MS || changes.size > 0;
    if (due || seen.current !== old) {
      seen.current = { scope, date: board.date, minute, at: due ? clock : old.at, crews: now };
      if (due) keepSeen(seen.current);
    }
  }, [scope, board, crews, calls, minute, clock, working, begun, put]);

  return { today, all: entries, write };
}
