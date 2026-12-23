import { useEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";
import type { SiteCheckResponse, TimeBlock } from "../../types";
import { HEAT_KEY, heatRgb } from "../../lib/heat";
import { dayLabel, hhmm, monthLabel, span, spans } from "../../lib/time";

const DAY = 1440;
const across = (min: number) => `${(100 * min) / DAY}%`;

interface Run extends TimeBlock {
  top: number;
  end: number;
}

function Box({ run, days, ban, title, children }: {
  run: Run; days: number; ban?: boolean; title?: string; children: ReactNode;
}) {
  return (
    <div
      className={`pointer-events-none absolute border-2 ${ban ? "border-white" : "border-ink"}`}
      style={{
        left: across(run.start_min),
        width: across(run.end_min - run.start_min),
        top: `${(100 * run.top) / days}%`,
        height: `${(100 * (run.end - run.top)) / days}%`,
      }}
    >
      <span
        className={`absolute left-0 top-0 px-1.5 pb-1 pt-0.5 text-xs tabular-nums print:px-1 max-sm:text-[11px] max-sm:leading-[14px] ${
          ban ? "bg-white text-ink" : "bg-ink text-white"
        } ${title ? "whitespace-nowrap" : ""}`}
      >
        {title && <b className="block font-semibold">{title}</b>}
        {children}
      </span>
    </div>
  );
}

/** Every hour of the season: hours across, days down, with the ban and the moved shift drawn on it. */
export function HeatField({ check, usual }: { check: SiteCheckResponse; usual: TimeBlock[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [at, setAt] = useState<{ day: number; hour: number; x: number; y: number; wide: number } | null>(null);
  const { field, months, ban_window: ban, ban_season_start: from, ban_season_end: to } = check;
  const days = field.length;

  useEffect(() => {
    const el = canvas.current;
    let g: CanvasRenderingContext2D | null = null;
    try {
      g = el?.getContext("2d") ?? null;
    } catch {
      /* a browser without canvas still has the tables below */
    }
    if (!el || !g || !days) return;
    el.width = 24;
    el.height = days;
    const pixels = g.createImageData(24, days);
    field.forEach((d, y) =>
      d.wbgt_c.forEach((c, x) => {
        if (c != null) pixels.data.set([...heatRgb(c), 255], 4 * (24 * y + x));
      }),
    );
    g.putImageData(pixels, 0, 0);
  }, [field, days]);

  const row = (iso: string) => {
    const i = field.findIndex((d) => d.date >= iso);
    return i < 0 ? days : i;
  };
  // Months whose shift is the same share one box.
  const runs: Run[] = [];
  months.forEach((m, i) => {
    const top = row(`${m.month}-01`);
    const end = i + 1 < months.length ? row(`${months[i + 1].month}-01`) : days;
    for (const b of m.blocks) {
      const same = runs.find((r) => r.start_min === b.start_min && r.end_min === b.end_min && r.end === top);
      if (same) same.end = end;
      else runs.push({ ...b, top, end });
    }
  });
  const banTop = from ? row(from) : 0;
  const banEnd = to ? field.filter((d) => d.date <= to).length : 0;

  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    const hour = Math.min(23, Math.max(0, Math.floor((24 * x) / box.width)));
    const day = Math.min(days - 1, Math.max(0, Math.floor((days * y) / box.height)));
    setAt({ day, hour, x, y, wide: box.width });
  };
  const reading = at && field[at.day]?.wbgt_c[at.hour];

  return (
    <figure className="m-0">
      <div className="pl-11 sm:pl-[92px]">
        <div className="relative h-5 text-xs tabular-nums text-mid" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => i * 180).map((m) => (
            <span
              key={m}
              className={`absolute ${m === 0 ? "" : m === DAY ? "-translate-x-full" : "-translate-x-1/2"} ${m % 360 ? "hidden sm:block print:block" : ""}`}
              style={{ left: across(m) }}
            >
              {hhmm(m)}
            </span>
          ))}
        </div>
        <div className="relative mb-2 h-4">
          <span className="absolute right-full mr-2 text-xs leading-4 sm:mr-3 sm:whitespace-nowrap sm:text-sm sm:leading-4">
            Usual<span className="max-sm:hidden"> shift</span>
          </span>
          <span className="sr-only">{spans(usual)}</span>
          {usual.map((b) => (
            <i
              key={b.start_min}
              className="absolute inset-y-0 border-[1.5px] border-ink"
              style={{ left: across(b.start_min), width: across(Math.min(DAY, b.end_min) - b.start_min) }}
            />
          ))}
        </div>
        <div
          role="img"
          aria-label={
            `Heat at ${check.site.name} for every hour of the season. ` +
            (ban ? `The midday ban covers ${span(ban)}. ` : "") +
            `The shift that fits, by month: ${months.map((m) => `${monthLabel(m.month)}, ${spans(m.blocks) || "none"}`).join("; ")}.`
          }
          className="relative"
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={() => setAt(null)}
        >
          <canvas ref={canvas} className="block h-[300px] w-full [image-rendering:pixelated] sm:h-[380px] print:h-[236px]" />
          {months.map((m) => (
            <span
              key={m.month}
              className="absolute right-full w-11 border-t border-rule pr-2 pt-1 text-right text-xs sm:w-[92px] sm:pr-3 sm:text-sm"
              style={{ top: `${(100 * row(`${m.month}-01`)) / days}%` }}
            >
              <span className="sm:hidden">{monthLabel(m.month).slice(0, 3)}</span>
              <span className="max-sm:hidden">{monthLabel(m.month)}</span>
            </span>
          ))}
          {ban && from && banEnd > banTop && (
            <Box run={{ ...ban, top: banTop, end: banEnd }} days={days} ban>
              <span className="max-sm:hidden">Midday ban</span>
              <span className="sm:hidden">Ban</span>
            </Box>
          )}
          {runs.map((r, i) => (
            <Box key={`${r.start_min}${r.top}`} run={r} days={days} title={i ? undefined : "Moved shift"}>
              {span(r)}
            </Box>
          ))}
          {at && (
            <div
              className="pointer-events-none absolute z-10 whitespace-nowrap bg-ink px-2 py-1 text-xs tabular-nums text-white"
              style={{ top: at.y + 16, left: Math.min(at.x + 14, at.wide - 190) }}
            >
              {dayLabel(field[at.day].date)}, {hhmm(at.hour * 60)}:{" "}
              {reading == null ? "no weather" : `${reading.toFixed(1)} °C WBGT`}
            </div>
          )}
        </div>
        <div className="mt-3 flex items-center gap-3 text-xs tabular-nums text-mid" aria-hidden="true">
          <span className="whitespace-nowrap">18 °C</span>
          <i className="block h-2 w-[220px]" style={{ background: HEAT_KEY }} />
          <span className="whitespace-nowrap">37 °C WBGT</span>
        </div>
      </div>
    </figure>
  );
}
