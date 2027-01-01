import { useCallback, useEffect, useRef, useState } from "react";
import type { LiveLane, LiveResponse } from "../types";
import { stretchAt } from "./board";
import { laneKey } from "./lane";
import { answered, changeSheets, loadSheets, noted, onShift } from "./heatSheet";
import type { SheetAbout, SheetDay } from "./heatSheet";
import type { Call } from "./useCalls";

interface Watch {
  scope: string;
  site: string;
  /** Null in a replay: that is nobody's working day. */
  board: LiveResponse | null;
  lanes: LiveLane[];
  minute: number;
  calls: Call[];
}

/** Fills in the day's heat sheet: once a minute, and whenever a signal changes or a reading comes in. */
export function useSheet({ scope, site, board, lanes, minute, calls }: Watch) {
  const [sheets, setSheets] = useState(() => ({ scope, ...loadSheets(scope) }));
  if (sheets.scope !== scope) setSheets({ scope, ...loadSheets(scope) });
  const written = useRef("");

  const change = useCallback((with_: Parameters<typeof changeSheets>[1]) => {
    setSheets({ scope, ...changeSheets(scope, with_) });
  }, [scope]);
  const changeDay = useCallback((date: string, with_: (day: SheetDay) => SheetDay) => {
    change((all) => ({ ...all, days: all.days.map((d) => (d.date === date ? with_(d) : d)) }));
  }, [change]);

  const signals = lanes.map((l) => `${laneKey(l)} ${stretchAt(l, minute).signal} ${stretchAt(l, minute).reason}`);
  const asked = calls.map((c) => c.crew);
  const now = JSON.stringify([scope, site, board?.date, Math.floor(minute), signals, board?.reading?.at, asked]);
  useEffect(() => {
    if (!board || written.current === now) return;
    written.current = now;
    const before = loadSheets(scope).days.find((d) => d.date === board.date);
    // Before the shift there is nothing to write, and after it only the end of the last stop.
    if (!onShift(lanes, minute) && !before?.stops.some((s) => s.again === null)) return;
    const day = noted(before, board, lanes, minute, site, asked);
    change((all) => ({ ...all, days: [...all.days.filter((d) => d.date !== day.date), day] }));
  }, [now, scope, site, board, lanes, minute, asked, change]);

  return {
    days: sheets.days,
    about: sheets.about,
    /** Everyone in these crews has stopped. */
    answer: (date: string, keys: string[], at: number) => changeDay(date, (d) => answered(d, keys, at)),
    setPeople: (date: string, people: string) => changeDay(date, (d) => ({ ...d, people })),
    setAbout: (about: Partial<SheetAbout>) => change((all) => ({ ...all, about: { ...all.about, ...about } })),
  };
}
