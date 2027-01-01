import type { LiveLane } from "../../types";
import { coming, lasting, signalAt, SIGNALS, stretchAt, turnAt } from "../../lib/board";
import { laneNames, REASON, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { Sign } from "./Sign";

interface Props {
  lanes: LiveLane[];
  minute: number;
  drinkMinutes: number;
  /** In a replay, a tap on a signal goes straight to it. */
  onJump?: (minute: number) => void;
}

/** The four signals, always in the same place and colour, each with the next time it comes and for whom. */
export function Tiles({ lanes, minute, drinkMinutes, onJump }: Props) {
  const nows = lanes.map((lane) => ({ lane, now: signalAt(lane, minute, drinkMinutes) }));
  const signals = nows.map((n) => n.now.stretch.signal);
  const begun = lanes.some((l) => l.stretches.some((s) => s.signal === "work" && s.start_min <= minute));
  const allOff = signals.every((s) => s === "off");
  /** Nobody works now, so there is no drink signal: they drink while they rest. */
  const resting = !allOff && lanes.every((l) => ["rest", "stop"].includes(stretchAt(l, minute).signal));
  const name = { ...SIGNAL_NAME, work: begun ? "Work again" : "Start work" };
  const who = (some: LiveLane[]) => (some.length < lanes.length ? laneNames(some, lanes) : "");
  /** A stop can run into the midday break: then it is the end of both that counts. */
  const until = ({ lane, now }: (typeof nows)[number]) => {
    const turn = ["rest", "stop"].includes(now.signal) ? turnAt(lane, now, drinkMinutes) : null;
    return turn && ["Work again", "Start work"].includes(turn.what) && turn.at_min > now.end_min
      ? `${turn.what.toLowerCase()} at ${hhmm(turn.at_min)}` : `until ${hhmm(now.end_min)}`;
  };

  return (
    <ul className="tiles">
      {SIGNALS.map((signal) => {
        const on = nows.filter((n) => n.now.signal === signal);
        const next = nows
          .map(({ lane, now }) => ({ lane, c: coming(lane, minute, now)[signal] }))
          .filter((n) => n.c !== null);
        const at = Math.min(...next.map((n) => n.c!.at_min));
        const soonest = next.filter((n) => n.c!.at_min === at);
        const ends = [...new Set(on.map(until))];
        const sip = signal === "drink" && resting;
        const inside = (
          <>
            <span className="tile-name">
              {on.length || sip ? SIGNAL_NAME[signal] : name[signal]}
              <Sign signal={signal} />
            </span>
            <span className="tile-time">{on.length ? "Now" : sip ? "A cup" : soonest.length ? hhmm(at) : "–"}</span>
            <span className="tile-note first-letter:uppercase">
              {on.length
                ? [who(on.map((n) => n.lane)), ends.length === 1 && ends[0]].filter(Boolean).join(", ")
                : sip
                  ? "every 20 minutes, while nobody works"
                  : soonest.length
                    ? [who(soonest.map((n) => n.lane)), REASON[soonest[0].c!.reason], `in ${lasting(at - minute)}`]
                      .filter(Boolean).join(", ")
                    : "Not again today"}
            </span>
          </>
        );
        return (
          <li key={signal} className={`signal signal-${signal}`} aria-current={on.length > 0 || undefined}>
            {onJump && !on.length && !sip && soonest.length ? (
              <button type="button" className="tile" onClick={() => onJump(at)}>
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
