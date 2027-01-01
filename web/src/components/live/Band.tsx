import type { CSSProperties, ReactNode } from "react";
import type { BoardWords, LiveLane, LiveResponse } from "../../types";
import { because, countdown } from "../../lib/board";
import type { Group } from "../../lib/board";
import { arrivals, howHard, laneNames, SIGNAL_NAME } from "../../lib/lane";
import { hhmm } from "../../lib/time";
import { useHeight } from "../../lib/useWidth";
import { Words } from "./Names";
import { Sign } from "./Sign";

/** The bands of a full screen share the height that the notices and questions around them leave over. */
export function Bands({ count, full, children }: { count: number; full: boolean; children: ReactNode }) {
  const { ref, height } = useHeight<HTMLDivElement>(full);
  const share = full && height > 0 ? { "--share": `${(height + 6) / count - 6}px` } : null;
  return (
    <div
      ref={ref} className="bands" data-many={count > 3 || undefined}
      style={{ "--n": count, ...share } as CSSProperties}
    >
      {children}
    </div>
  );
}

/** One signal among several on the board: whose it is, what it says and until when. */
export function Band({ answer, lanes, group, words, minute, blink }: {
  answer: LiveResponse; lanes: LiveLane[]; group: Group; words: BoardWords[]; minute: number; blink: boolean;
}) {
  const { now, turn } = group;
  const [lane] = group.lanes;
  return (
    <section
      aria-label={laneNames(group.lanes, lanes)} className={`signal signal-${now.signal} band`}
      data-blink={blink || undefined} style={{ "--languages": words.length } as CSSProperties}
    >
      <Sign signal={now.signal} />
      <p className="band-who">
        {laneNames(group.lanes, lanes)}
        {group.lanes.length === 1 && <span>{[howHard(lane), arrivals(lane)].filter(Boolean).join(", ")}</span>}
      </p>
      <p className="band-word" data-long={now.signal === "off" || undefined}>{SIGNAL_NAME[now.signal]}</p>
      <div className="band-more">
        <Words words={words} signal={now.signal} className="band-words" />
        {now.signal !== "off" && <p>{because(answer, lane, now, minute)}</p>}
      </div>
      {turn && (
        <p className="band-turn">
          <b role="timer">{countdown(turn.at_min - minute)}</b>
          {turn.what} {`at\u00a0${hhmm(turn.at_min)}`}
        </p>
      )}
    </section>
  );
}
