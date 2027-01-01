import type { CSSProperties, PointerEvent } from "react";
import type { LiveLane, LiveResponse } from "../../types";
import { signalAt, SIGNALS } from "../../lib/board";
import { arrivals, howHard, laneKey, laneName, REASON, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { Sign } from "./Sign";

interface Props {
  title: string;
  answer: LiveResponse;
  /** The one task on the board, or null when it shows them all. */
  task: string | null;
  onTask: (task: string | null) => void;
  minute: number;
  onJump?: (minute: number) => void;
}

/** The whole shift for every task, on one clock. */
export function DayLanes({ title, answer, task, onTask, minute, onJump }: Props) {
  const { shift, lanes } = answer;
  const from = Math.floor(shift.start_min / 60) * 60;
  const to = Math.ceil(shift.end_min / 60) * 60;
  const x = (m: number) => `${(100 * (Math.min(to, Math.max(from, m)) - from)) / (to - from)}%`;
  const wide = (m: number) => `${(100 * m) / (to - from)}%`;
  const hours: number[] = [];
  for (let m = from; m < to; m += 60) hours.push(m);
  const on = minute >= from && minute <= to;

  const jump = (e: PointerEvent<HTMLDivElement>) => {
    if (!onJump || (e.type === "pointermove" && !e.buttons)) return;
    const box = e.currentTarget.getBoundingClientRect();
    onJump(from + ((e.clientX - box.left) / box.width) * (to - from));
  };

  const strip = (lane: LiveLane) => (
    <div className={`lane ${onJump ? "cursor-pointer touch-pan-y" : ""}`} onPointerDown={jump} onPointerMove={jump}>
      {lane.stretches.filter((s) => s.signal !== "off" && s.end_min > from && s.start_min < to).map((s) => (
        <span
          key={s.start_min}
          className={`lane-part fits signal signal-${s.signal}`}
          style={{ left: x(s.start_min), width: wide(Math.min(to, s.end_min) - Math.max(from, s.start_min)) }}
        >
          {REASON[s.reason] && s.end_min - s.start_min >= 30 && <span className="words">{REASON[s.reason]}</span>}
        </span>
      ))}
      {lane.drinks.map((d) => (
        <i key={d} className="lane-drink signal signal-drink" style={{ left: `min(${x(d)}, 100% - 4px)` }} />
      ))}
      {on && <i className="lane-now" style={{ left: x(minute) }} />}
    </div>
  );

  return (
    <section className="mt-10">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <h2 className="text-2xl">{title}</h2>
        <ul className="lanes-key" aria-hidden="true">
          {SIGNALS.map((s) => (
            <li key={s}>
              <i className={`signal signal-${s}`}>
                <Sign signal={s} />
              </i>
              {SIGNAL_NAME[s]}
            </li>
          ))}
        </ul>
      </div>
      <div className="lanes-row lanes-head" aria-hidden="true">
        <span className="max-sm:hidden" />
        <div className="lanes-axis clock" style={{ "--steps": hours.length } as CSSProperties}>
          {hours.map((m, i) => (
            <span key={m} className={i % 2 ? "second" : i % 4 ? "fourth" : ""} style={{ left: x(m) }}>
              {hhmm(m)}
            </span>
          ))}
        </div>
      </div>
      {lanes.map((lane, i) => {
        const now = signalAt(lane, minute, answer.drink_minutes);
        const key = laneKey(lane);
        return (
          <div key={key + i} className="lanes-row">
            <button
              type="button" aria-pressed={key === task} className="lanes-name"
              onClick={() => onTask(key === task ? null : key)}
            >
              <i className={`signal signal-${now.signal}`} aria-hidden="true">
                <Sign signal={now.signal} />
              </i>
              <span>
                <span className={`lanes-task ${key === task ? "font-semibold" : ""}`}>{laneName(lane)}</span>{" "}
                <span className="lanes-how">
                  {[howHard(lane), arrivals(lane)].filter(Boolean).join(", ")}
                  <span className="sr-only">
                    . Now: {SIGNAL_NAME[now.signal]}
                    {Number.isFinite(now.end_min) && `, until ${hhmm(now.end_min)}`}
                  </span>
                </span>
              </span>
            </button>
            {strip(lane)}
          </div>
        );
      })}
      {on && (
        <div className="lanes-row lanes-foot" aria-hidden="true">
          <span className="max-sm:hidden" />
          <b className="lanes-now" style={{ "--at": x(minute) } as CSSProperties}>
            <span>{hhmm(Math.floor(minute))}</span>
          </b>
        </div>
      )}
    </section>
  );
}
