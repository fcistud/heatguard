import { hhmm } from "../../lib/time";

const SPEEDS = [
  { value: 60, label: "1 min a second" },
  { value: 300, label: "5 min a second" },
  { value: 1, label: "Real time" },
];

interface Props {
  date: string;
  days: { first: string; last: string };
  minute: number;
  from: number;
  to: number;
  playing: boolean;
  speed: number;
  onPlay: (playing: boolean) => void;
  onSpeed: (speed: number) => void;
  onJump: (minute: number) => void;
  onDay: (day: string) => void;
}

/** Plays a past day on the board. The board itself says that it is not today. */
export function ReplayBar(p: Props) {
  return (
    <div className="replay">
      <div className="replay-play">
        <button type="button" className="btn btn-main w-[76px]" onClick={() => p.onPlay(!p.playing)}>
          {p.playing ? "Pause" : "Play"}
        </button>
        <input
          type="range" aria-label="Time of day" aria-valuetext={hhmm(Math.floor(p.minute))}
          min={p.from} max={p.to} step={1} value={Math.floor(p.minute)}
          onChange={(e) => p.onJump(Number(e.target.value))}
        />
        <b className="font-semibold tabular-nums">{hhmm(Math.floor(p.minute))}</b>
      </div>
      <div className="replay-set">
        <select className="control" aria-label="Speed" value={p.speed} onChange={(e) => p.onSpeed(Number(e.target.value))}>
          {SPEEDS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <input
          type="date" className="control" aria-label="Day to replay" min={p.days.first} max={p.days.last} value={p.date}
          onChange={(e) => {
            const day = e.target.value;
            if (day >= p.days.first && day <= p.days.last) p.onDay(day);
          }}
        />
      </div>
    </div>
  );
}
