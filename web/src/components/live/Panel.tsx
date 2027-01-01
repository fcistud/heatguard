import type { CSSProperties, ReactNode } from "react";
import type { BoardWords, LiveLane, LiveResponse } from "../../types";
import { because, clock, countdown, DAY } from "../../lib/board";
import type { Group } from "../../lib/board";
import { arrivals, howHard, laneNames, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { useHeight } from "../../lib/useWidth";
import { TaskPick, Words } from "./Names";
import { Sign } from "./Sign";

interface Props {
  answer: LiveResponse;
  lanes: LiveLane[];
  group: Group;
  words: BoardWords[];
  task: string | null;
  onTask: (task: string | null) => void;
  minute: number;
  /** When tomorrow's usual shift starts, for a board whose shift is over. Null in a replay. */
  tomorrow: number | null;
  /** The signal has just changed, or nobody has answered a stop yet. */
  blink: boolean;
  /** Alone on the screen, where it takes the height that the notices and questions around it leave over. */
  full: boolean;
  children?: ReactNode;
}

/** One signal for the whole board, to be read from as far off as the screen allows. */
export function Panel({ answer, lanes, group, words, task, onTask, minute, tomorrow, blink, full, children }: Props) {
  const { ref, height } = useHeight<HTMLDivElement>(full);
  const { now } = group;
  const [lane] = group.lanes;
  const turn = group.turn ?? (now.signal !== "off" || tomorrow === null ? null : { at_min: tomorrow + DAY, what: "Next shift" });
  const over = now.signal === "off" && turn?.what !== "Shift starts";
  return (
    <div
      ref={ref} className={`signal signal-${now.signal} board`} data-blink={blink || undefined}
      data-short={(full && height > 0 && height < 420) || undefined}
      style={full && height > 0 ? { "--tall": `${height}px` } as CSSProperties : undefined}
    >
      <div className="board-top">
        <div className="board-task">
          <TaskPick lanes={lanes} task={task} onTask={onTask}>{laneNames(group.lanes, lanes)}</TaskPick>
          {group.lanes.length === 1 && (
            <span className="board-how">{[howHard(lane), arrivals(lane)].filter(Boolean).join(", ")}</span>
          )}
        </div>
        <p className="board-clock">
          <span className="sr-only">Time at the site </span>
          {clock(minute)}
        </p>
      </div>

      <div className="board-main">
        <Sign signal={now.signal} className="board-sign" />
        <p className="board-word" data-long={now.signal === "off" || undefined}>{SIGNAL_NAME[now.signal]}</p>
        {turn && (
          <div className="board-left">
            <p className="board-count" role="timer" data-long={turn.at_min - minute >= 60 || undefined}>
              {countdown(turn.at_min - minute)}
            </p>
            <p>
              {turn.what} {`at\u00a0${hhmm(turn.at_min)}`}
            </p>
          </div>
        )}
      </div>
      <Words words={words} signal={now.signal} className="board-words" />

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
