import type { CSSProperties } from "react";
import type { PlanDay, TimeBlock } from "../../types";
import { HEAT_KEY, heatStrip } from "../../lib/heat";
import { dayLabel, hhmm, perDay, span, spans, wholeHours } from "../../lib/time";

// The chart starts 92 px in, like the ones below it on the page.
const ROW = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 sm:gap-x-3 sm:grid-cols-[80px_minmax(0,1fr)_repeat(3,44px)]";

interface Props {
  days: PlanDay[];
  usual: TimeBlock[];
  selected: number;
  onSelect: (index: number) => void;
}

/** The days of the plan on one clock, one row each, drawn on the heat of that day. */
export function Programme({ days, usual, selected, onSelect }: Props) {
  const last = Math.max(1440, ...usual.map((b) => b.end_min), ...days.flatMap((d) => d.blocks.map((b) => b.end_min)));
  const at = (min: number) => `${(100 * min) / last}%`;
  const box = (b: TimeBlock) => ({ left: at(b.start_min), width: at(b.end_min - b.start_min) });
  const hours = Array.from({ length: Math.floor(last / 180) + 1 }, (_, i) => i * 180);
  const number = "hidden text-right tabular-nums sm:block";

  return (
    <div>
      <div className={`${ROW} text-xs text-mid`} aria-hidden="true">
        <span className="hidden sm:block" />
        <div
          className="clock relative col-span-2 h-5 tabular-nums sm:col-span-1"
          style={{ "--steps": last / 180 } as CSSProperties}
        >
          {hours.map((m, i) => (
            <span
              key={m}
              className={`absolute ${m === 0 ? "" : m === last ? "-translate-x-full" : "-translate-x-1/2"} sm:-translate-x-1/2 ${i % 2 ? "second max-sm:hidden" : ""}`}
              style={{ left: at(m) }}
            >
              {hhmm(m)}
            </span>
          ))}
        </div>
        <span className={number}>Peak</span>
        <span className={number}>Usual</span>
        <span className={number}>Plan</span>
      </div>

      <div className={`${ROW} mb-2 text-xs text-mid sm:text-sm`}>
        <span className="col-span-2 sm:col-span-1">Usual shift</span>
        <div className="relative col-span-2 h-4 sm:col-span-1">
          <span className="sr-only">{spans(usual)}</span>
          {usual.map((b) => (
            <i key={b.start_min} className="absolute inset-y-0 border-[1.5px] border-ink" style={box(b)} />
          ))}
        </div>
      </div>

      <div role="group" aria-label="Day" className="space-y-3 sm:space-y-[2px]">
        {days.map((d, i) => {
          const ban = d.ban;
          const above = !days[i - 1]?.ban;
          const below = !days[i + 1]?.ban;
          const on = i === selected;
          return (
            <button
              key={d.date}
              type="button"
              aria-pressed={on}
              onClick={() => onSelect(i)}
              className={`${ROW} group w-full text-left`}
            >
              <span className={`whitespace-nowrap text-sm sm:text-[15px] ${on ? "font-semibold" : "text-mid group-hover:text-ink"}`}>
                <span className={on ? "border-b-2 border-ink pb-px" : ""}>{dayLabel(d.date)}</span>
                <span className="sr-only">, {spans(d.blocks) || "no shift"}, </span>
              </span>
              <span className="text-sm tabular-nums sm:hidden">
                <b className="font-semibold">{perDay(d.inside_h)}</b>{" "}
                <span className="text-mid">({d.usual.inside_h.toFixed(1)} usual)</span>
              </span>
              <span
                className="relative col-span-2 mt-1 block h-10 bg-wash sm:col-span-1 sm:mt-0 sm:h-[46px]"
                style={{ backgroundImage: heatStrip(d.strip.slice(0, last / 30).map((s) => s.wbgt_c)) }}
              >
                {ban && (
                  <i
                    className={`absolute -inset-y-px border-x-2 border-white ${above ? "sm:top-0 sm:border-t-2" : ""} ${below ? "sm:bottom-0 sm:border-b-2" : ""}`}
                    style={box(ban)}
                  />
                )}
                {ban && above && (
                  <i className="fits absolute top-0 hidden text-xs not-italic text-ink sm:block" style={box(ban)}>
                    <span className="title w-max bg-white px-1.5 pb-0.5">Midday ban</span>
                    <span className="brief w-max bg-white px-1.5 pb-0.5">Ban</span>
                  </i>
                )}
                {d.blocks.map((b) => (
                  <i
                    key={b.start_min}
                    className="fits absolute inset-y-[11px] flex items-center justify-center overflow-hidden bg-ink text-xs font-semibold not-italic tabular-nums text-white outline outline-1 outline-white sm:inset-y-[12px]"
                    style={box(b)}
                  >
                    <span className="times">{span(b)}</span>
                    <span className="hours">{wholeHours(b)}</span>
                  </i>
                ))}
              </span>
              <span className={number}>
                {d.strip.length > 0 && Math.max(...d.strip.map((s) => s.wbgt_c ?? -99)).toFixed(1)}
              </span>
              <span className={number}>{perDay(d.usual.inside_h)}</span>
              <span className={`${number} font-semibold`}>{perDay(d.inside_h)}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-x-10 gap-y-3 text-xs text-mid">
        <p className="min-w-[20em] max-w-[40em] flex-1">
          Hours are work inside heat limits for each person. Peak is the hottest half hour, in °C WBGT, in the sun.{" "}
          <span className="print:hidden">Choose a day to see its shift sheet.</span>
        </p>
        <div className="w-[220px]" aria-hidden="true">
          <i className="block h-2" style={{ background: HEAT_KEY }} />
          <span className="mt-1 flex justify-between tabular-nums">
            <span>18 °C</span>
            <span>WBGT</span>
            <span>37 °C</span>
          </span>
        </div>
      </div>
    </div>
  );
}
