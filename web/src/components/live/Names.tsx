import type { ReactNode } from "react";
import type { BoardWords, LiveLane } from "../../types";
import type { Signal } from "../../lib/board";
import { laneKey, laneName } from "../../lib/lane";

/** What the board is for, and the way to change it. The real control lies unseen over the name. */
export function TaskPick({ lanes, task, onTask, children }: {
  lanes: LiveLane[]; task: string | null; onTask: (task: string | null) => void; children: ReactNode;
}) {
  return (
    <label className="board-name">
      {children}
      {lanes.length > 1 && (
        <>
          <svg viewBox="0 0 12 8" aria-hidden="true">
            <path d="M1 1.5 6 6.5l5-5" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
          <select aria-label="Tasks on the board" value={task ?? ""} onChange={(e) => onTask(e.target.value || null)}>
            <option value="">All tasks</option>
            {lanes.map((l) => (
              <option key={laneKey(l)} value={laneKey(l)}>
                {laneName(l)}
              </option>
            ))}
          </select>
        </>
      )}
    </label>
  );
}

/** The signal in the crew's own languages. */
export function Words({ words, signal, className }: { words: BoardWords[]; signal: Signal; className: string }) {
  if (signal === "off" || !words.length) return null;
  return (
    <p className={className}>
      {words.map((w) => (
        <span key={w.code} lang={w.code} dir={w.rtl ? "rtl" : "ltr"}>
          {w[signal]}
        </span>
      ))}
    </p>
  );
}
