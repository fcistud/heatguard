import type { ReactNode } from "react";
import type { LiveLane, LiveResponse } from "../../types";
import { because, clock, countdown, DAY, turnAt } from "../../lib/board";
import type { Now } from "../../lib/board";
import { arrivals, howHard, laneName, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { Sign } from "./Sign";

interface Props {
  answer: LiveResponse;
  lane: LiveLane;
  index: number;
  onPick: (index: number) => void;
  now: Now;
  minute: number;
  /** When tomorrow's usual shift starts, for a board whose shift is over. Null in a replay. */
  tomorrow: number | null;
  /** The signal has just changed, or nobody has answered a stop yet. */
  blink: boolean;
  children?: ReactNode;
}

/** The signal, readable from across a site. */
export function Panel({ answer, lane, index, onPick, now, minute, tomorrow, blink, children }: Props) {
  const turn = turnAt(lane, now, answer.drink_minutes)
    ?? (tomorrow === null ? null : { at_min: tomorrow + DAY, what: "Next shift" });
  const over = now.signal === "off" && turn?.what !== "Shift starts";
  const others = answer.words.filter((w) => w.code !== "en");
  return (
    <div className={`signal signal-${now.signal} board`} data-blink={blink || undefined}>
      <div className="board-top">
        <label className="board-task">
          <span className="sr-only">Task on the board</span>
          <span className="board-name">
            {laneName(lane)}
            {answer.lanes.length > 1 && (
              <svg viewBox="0 0 12 8" aria-hidden="true">
                <path d="M1 1.5 6 6.5l5-5" fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            )}
            <select value={index} onChange={(e) => onPick(Number(e.target.value))}>
              {answer.lanes.map((l, i) => (
                <option key={i} value={i}>
                  {laneName(l)}
                </option>
              ))}
            </select>
          </span>
          <span className="board-how">{[howHard(lane), arrivals(lane)].filter(Boolean).join(", ")}</span>
        </label>
        <p className="board-clock">
          <span className="sr-only">Time at the site </span>
          {clock(minute)}
        </p>
      </div>

      <div className="board-main">
        <Sign signal={now.signal} className="board-sign" />
        <p className="board-word" data-long={now.signal === "off" || undefined} role="status" aria-live="assertive">
          {SIGNAL_NAME[now.signal]}
        </p>
        {turn && (
          <div className="board-left">
            <p className="board-count" role="timer" data-long={turn.at_min - minute >= 60 || undefined}>
              {countdown(turn.at_min - minute)}
            </p>
            <p>
              {turn.what} at {hhmm(turn.at_min)}
            </p>
          </div>
        )}
      </div>

      {now.signal !== "off" && (
        <p className="board-words">
          {others.map((w) => (
            <span key={w.code} lang={w.code} dir={w.rtl ? "rtl" : "ltr"}>
              {w[now.signal as "work"]}
            </span>
          ))}
        </p>
      )}

      <div className="board-foot">
        <p className="board-why">
          {now.signal === "off"
            ? over ? "The shift is over for today." : "Nobody is on shift yet."
            : because(answer, lane, now, minute)}
        </p>
        <div className="board-buttons">{children}</div>
      </div>
    </div>
  );
}
