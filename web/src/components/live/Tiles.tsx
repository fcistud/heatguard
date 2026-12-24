import type { LiveLane } from "../../types";
import { coming, lasting, SIGNALS } from "../../lib/board";
import type { Now } from "../../lib/board";
import { REASON, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { Sign } from "./Sign";

interface Props {
  lane: LiveLane;
  now: Now;
  minute: number;
  /** In a replay, a tap on a signal goes straight to it. */
  onJump?: (minute: number) => void;
}

/** The four signals, always in the same place and colour, each with the next time it comes. */
export function Tiles({ lane, now, minute, onJump }: Props) {
  const next = coming(lane, minute, now);
  const name = { ...SIGNAL_NAME, work: now.stretch.signal === "work" ? "Back to work" : "Start work" };
  return (
    <ul className="tiles">
      {SIGNALS.map((signal) => {
        const on = now.signal === signal;
        const c = next[signal];
        const inside = (
          <>
            <span className="tile-name">
              {on ? SIGNAL_NAME[signal] : name[signal]}
              <Sign signal={signal} />
            </span>
            <span className="tile-time">{on ? "Now" : c ? hhmm(c.at_min) : "–"}</span>
            <span className="tile-note first-letter:uppercase">
              {on
                ? `Until ${hhmm(now.end_min)}`
                : c ? [REASON[c.reason], `in ${lasting(c.at_min - minute)}`].filter(Boolean).join(", ") : "Not again today"}
            </span>
          </>
        );
        return (
          <li key={signal} className={`signal signal-${signal}`} aria-current={on || undefined}>
            {onJump && c && !on ? (
              <button type="button" className="tile" onClick={() => onJump(c.at_min)}>
                {inside}
              </button>
            ) : (
              <div className="tile">{inside}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
