import { useState } from "react";
import type { PointerEvent } from "react";
import { shortDate } from "../../lib/time";
import type { Call, Hour } from "../../lib/meterMatch";
import { useWidth } from "../../lib/useWidth";

const ROW = 17;
const LEFT = 44;
const TOP = 20;
const FILL: Record<Call, string> = { missed: "#a12026", both: "#a9adb5", sooner: "url(#sooner)", neither: "#eeeff0" };
const NAME: Record<Call, string> = {
  missed: "Meter at the line, board not", both: "Both at the line", sooner: "Board stops, meter below", neither: "Neither",
};
const CALLS: Call[] = ["missed", "both", "sooner", "neither"];

/** Every hour of the log as one cell: days across, the clock down. The hours that the board missed are the dark ones. */
export function HourGrid({ hours }: { hours: Hour[] }) {
  const { ref, width } = useWidth<HTMLDivElement>(900);
  const [picked, setPicked] = useState<Hour | null>(null);
  const days = [...new Set(hours.map((h) => h.date))];
  const column = new Map(days.map((d, i) => [d, i]));
  const first = Math.min(...hours.map((h) => h.hour));
  const last = Math.max(...hours.map((h) => h.hour));
  const wide = Math.min(30, (width - LEFT) / days.length);
  const gap = wide > 6 ? 1 : 0;
  const x = (h: Hour) => LEFT + (column.get(h.date) ?? 0) * wide;
  const y = (hour: number) => TOP + (hour - first) * ROW;
  const cells = (call: Call) =>
    hours.filter((h) => h.call === call)
      .map((h) => `M${x(h).toFixed(1)} ${y(h.hour)}h${(wide - gap).toFixed(1)}v${ROW - 1}h-${(wide - gap).toFixed(1)}z`).join("");
  // A date needs about 52 pixels.
  const every = Math.max(1, Math.ceil(52 / wide));
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const day = days[Math.floor((e.clientX - box.left - LEFT) / wide)];
    const hour = first + Math.floor((e.clientY - box.top - TOP) / ROW);
    setPicked(hours.find((h) => h.date === day && h.hour === hour) ?? null);
  };
  const count = (call: Call) => hours.filter((h) => h.call === call).length;

  return (
    <div ref={ref}>
      <ul className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm print:text-[11px]">
        {CALLS.map((call) => (
          <li key={call} className="flex items-center gap-2">
            <svg width="14" height="14" aria-hidden>
              <rect width="14" height="14" fill={FILL[call]} stroke={call === "sooner" ? "#8d9097" : "none"} />
            </svg>
            {NAME[call]} <b className="font-semibold tabular-nums">{count(call)} h</b>
          </li>
        ))}
      </ul>
      <p className="mb-1 min-h-[20px] text-sm tabular-nums text-mid print:hidden" aria-hidden>
        {picked &&
          `${shortDate(picked.date)}, ${String(picked.hour).padStart(2, "0")}:00: meter ${picked.meter_c.toFixed(1)} °C, ` +
          `board ${picked.board_c.toFixed(1)} °C`}
      </p>
      <svg
        role="img" width="100%" height={TOP + (last - first + 1) * ROW} className="print:h-auto"
        aria-label={`Each hour of the log. ${CALLS.map((c) => `${NAME[c]}: ${count(c)} hours`).join(". ")}.`}
        viewBox={`0 0 ${width} ${TOP + (last - first + 1) * ROW}`}
        preserveAspectRatio="xMinYMin meet"
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setPicked(null)}
      >
        <defs>
          <pattern id="sooner" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="#fff" />
            <rect width="1.6" height="5" fill="#8d9097" />
          </pattern>
        </defs>
        {days.map((d, i) => i % every === 0 && (
          <text key={d} x={LEFT + i * wide} y={12} fontSize="12" fill="#50535a">{shortDate(d)}</text>
        ))}
        {Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((h) => h % 2 === 0).map((h) => (
          <text key={h} x={0} y={y(h) + 12} fontSize="12" fill="#50535a">{String(h).padStart(2, "0")}:00</text>
        ))}
        {CALLS.map((call) => <path key={call} d={cells(call)} fill={FILL[call]} />)}
        {picked && (
          <rect x={x(picked) - 1} y={y(picked.hour) - 1} width={wide + 1} height={ROW + 1} fill="none" stroke="#17181b" strokeWidth="2" />
        )}
      </svg>
    </div>
  );
}
