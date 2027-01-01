import type { LiveLane, LiveResponse } from "../../types";
import { because, countdown, turnAt } from "../../lib/board";
import type { Now } from "../../lib/board";
import { arrivals, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { Sign } from "./Sign";

interface Props {
  answer: LiveResponse;
  lane: LiveLane;
  now: Now;
  minute: number;
  blink: boolean;
  /** Nobody has said yet that they have stopped. */
  calling: boolean;
  onAnswer: () => void;
}

/** What new arrivals do while the crew's own signal is on the board: they stop sooner, and often for the day. */
export function Arrivals({ answer, lane, now, minute, blink, calling, onAnswer }: Props) {
  if (now.signal === "off") return null;
  const turn = now.stretch.reason === "new" ? null : turnAt(lane, now, answer.drink_minutes);
  return (
    <section
      aria-label="New arrivals" className={`signal signal-${now.signal} arrivals`} data-blink={blink || undefined}
    >
      <Sign signal={now.signal} />
      <p className="arrivals-who">
        New arrivals
        <span>{[lane.task, arrivals(lane)].join(", ")}</span>
      </p>
      <p className="arrivals-word" role="status">{SIGNAL_NAME[now.signal]}</p>
      <p className="arrivals-why">{because(answer, lane, now, minute)}</p>
      {calling ? (
        <button type="button" className="board-btn board-btn-answer" onClick={onAnswer}>
          New arrivals have stopped
        </button>
      ) : turn && (
        <p className="arrivals-turn">
          <b>{countdown(turn.at_min - minute)}</b>
          {turn.what} at {hhmm(turn.at_min)}
        </p>
      )}
    </section>
  );
}
