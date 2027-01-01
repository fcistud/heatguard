import { useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import type { MeterCheck, PlanDay, TimeBlock } from "../../types";
import { heatColour } from "../../lib/heat";
import { hhmm, span } from "../../lib/time";

const SLOT = 30;

/** Work and rest in turn, an hour at a time, as the sheet tells the crew to take them. */
function turns(from: number, to: number, workMin: number): { start: number; long: number; work: boolean }[] {
  const out = [];
  for (let m = from; m < to; m += 60) {
    const long = Math.min(60, to - m);
    const work = (long * workMin) / 60;
    if (work > 0) out.push({ start: m, long: work, work: true });
    if (work < long) out.push({ start: m + work, long: long - work, work: false });
  }
  return out;
}

/** Neighbouring half hours of the usual shift that allow the same work. */
function usualRuns(day: PlanDay): { start: number; end: number; work: number }[] {
  const out: { start: number; end: number; work: number }[] = [];
  for (const s of day.strip) {
    if (s.usual_work_min == null) continue;
    const last = out[out.length - 1];
    if (last && last.end === s.min && last.work === s.usual_work_min) last.end += SLOT;
    else out.push({ start: s.min, end: s.min + SLOT, work: s.usual_work_min });
  }
  return out;
}

/** Stretches of one task in a row, however the rest changes within them. */
function tasks(meter: MeterCheck[]): (TimeBlock & { task: string })[] {
  const out: (TimeBlock & { task: string })[] = [];
  for (const c of meter) {
    const last = out[out.length - 1];
    if (last && last.task === c.task && last.end_min === c.start_min) last.end_min = c.end_min;
    else out.push({ task: c.task, start_min: c.start_min, end_min: c.end_min });
  }
  return out;
}

/** One day: the heat, the meter reading that the plan stands up to, and the two shifts below. */
export function DayChart({ day }: { day: PlanDay }) {
  const [picked, setPicked] = useState<number | null>(null);
  const crew = day.meter.filter((c) => !c.new_arrivals);

  const busy = [
    ...day.strip.filter((s) => s.usual_work_min != null).map((s) => s.min),
    ...day.slots.map((s) => s.start_min),
    ...(day.ban ? [day.ban.start_min, day.ban.end_min] : []),
  ];
  const end = (day.strip[day.strip.length - 1]?.min ?? 1410) + SLOT;
  const from = Math.max(0, Math.floor(Math.min(...busy) / 60) * 60 - 60);
  const to = Math.min(end, Math.ceil((Math.max(...busy) + SLOT) / 60) * 60 + 60);
  const slots = day.strip.filter((s) => s.min >= from && s.min < to);

  const levels = [...slots.map((s) => s.wbgt_c).filter((v): v is number => v != null), ...crew.map((c) => c.up_to_c)];
  const low = Math.floor((Math.min(...levels) - 1.5) / 2) * 2;
  const high = Math.ceil((Math.max(...levels) + 0.5) / 2) * 2;
  const step = high - low > 12 ? 4 : 2;
  const grid = [];
  for (let c = Math.ceil(low / step) * step; c <= high; c += step) if (c > low) grid.push(c);
  const clock = [];
  for (let m = from; m < to; m += 60) clock.push(m);

  const x = (min: number) => `${(100 * (min - from)) / (to - from)}%`;
  const wide = (min: number) => `${(100 * min) / (to - from)}%`;
  const y = (c: number) => `${(100 * (c - low)) / (high - low)}%`;

  const planned = new Map(day.slots.map((s) => [s.start_min, s]));
  const current = picked == null ? undefined : slots.find((s) => s.min === picked);
  const plan = current && planned.get(current.min);
  const readout = current && [
    current.wbgt_c == null ? "no weather" : `${current.wbgt_c.toFixed(1)} °C WBGT`,
    current.banned && (day.ban && current.min < day.ban.end_min && current.min + SLOT > day.ban.start_min
      ? "midday ban" : "stopped by law"),
    plan && `plan: ${plan.task}, ${plan.work_min} min work an hour`,
    current.usual_work_min != null && `usual shift: ${current.usual_work_min} min an hour inside limits`,
  ].filter(Boolean).join(" · ");

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width) * slots.length);
    setPicked(slots[Math.min(slots.length - 1, Math.max(0, i))]?.min ?? null);
  };
  const key = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const i = slots.findIndex((s) => s.min === picked);
    setPicked(slots[i < 0 ? 0 : Math.min(slots.length - 1, Math.max(0, i + by))].min);
  };

  const lane = (name: string, hours: string, bars: { start: number; long: number; work: boolean }[], fill: string) => (
    <div className="mt-1.5">
      <span className="text-xs sm:hidden">{name}</span>
      <div className="relative h-[22px]">
        <span className="absolute right-full mr-3 whitespace-nowrap text-xs leading-[22px] max-sm:hidden">{name}</span>
        {bars.map((b) => (
          <i
            key={b.start}
            className={`absolute inset-y-0 border ${fill} ${b.work ? "" : "!bg-white"}`}
            style={{ left: x(b.start), width: wide(b.long) }}
          />
        ))}
        <span className="sr-only">{hours}</span>
      </div>
    </div>
  );

  return (
    <div className="pl-7 sm:pl-[92px]">
      <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-mid">
        <span>Heat in the sun, °C WBGT</span>
        {crew.length > 0 && (
          <span className="flex items-center gap-2">
            <i className="w-5 border-t-2 border-ink" />
            Highest meter reading the plan allows
          </span>
        )}
      </div>
      <div
        role="img"
        tabIndex={0}
        aria-label={
          `Heat through the day against the plan. Usual shift: ${day.usual.inside_h} hours of work inside heat limits. ` +
          `Plan: ${day.blocks.map(span).join(" and ") || "no shift"}, ${day.inside_h} hours. ` +
          "The shift sheet below has every figure."
        }
        className="relative touch-pan-y"
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setPicked(null)}
        onBlur={() => setPicked(null)}
        onKeyDown={key}
      >
        <div className="relative h-[168px] border-b border-ink">
          {grid.map((c) => (
            <div key={c} className="absolute inset-x-0 border-t border-rule" style={{ bottom: y(c) }}>
              <span className="absolute right-full mr-2 -translate-y-1/2 text-xs tabular-nums text-mid sm:mr-3">
                {c}
              </span>
            </div>
          ))}
          {slots.map((s) => (
            <i
              key={s.min}
              className="absolute bottom-0"
              style={{
                left: x(s.min),
                width: `calc(${wide(SLOT)} - 1px)`,
                height: s.wbgt_c == null ? 0 : y(s.wbgt_c),
                background: heatColour(s.wbgt_c),
              }}
            />
          ))}
          {crew.map((c) => (
            <i
              key={c.start_min}
              className="absolute border-t-2 border-ink not-italic"
              style={{ left: x(c.start_min), width: wide(c.end_min - c.start_min), bottom: y(c.up_to_c) }}
            >
              <span className="absolute bottom-full left-0 pb-0.5 text-xs font-semibold tabular-nums max-sm:text-[11px]">
                {c.up_to_c.toFixed(1)}
              </span>
            </i>
          ))}
        </div>

        <div className="relative">
          <div className="relative h-0 text-xs leading-[14px] sm:h-[34px]">
            {tasks(crew).map((t) => (
              <span
                key={t.start_min}
                className="fits absolute bottom-0 flex h-[30px] items-end font-medium [font-stretch:86%] max-sm:hidden"
                style={{ left: x(t.start_min), width: wide(t.end_min - t.start_min) }}
              >
                <span className="words pr-1">{t.task}</span>
              </span>
            ))}
          </div>
          {lane("Plan", `${day.inside_h} hours`,
            crew.flatMap((c) => turns(c.start_min, c.end_min, c.work_min)), "border-ink bg-ink")}
          {lane("Usual shift", `${day.usual.inside_h} hours`,
            usualRuns(day).flatMap((r) => turns(r.start, r.end, r.work)), "border-line bg-line")}
          {day.ban && (
            <div
              className="ban absolute inset-y-0 -bottom-1.5"
              style={{ left: x(day.ban.start_min), width: wide(day.ban.end_min - day.ban.start_min) }}
            >
              <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap bg-white px-1.5 py-0.5 text-xs">
                Midday ban
              </span>
            </div>
          )}
        </div>

        <div
          className="clock relative mt-2.5 h-5 text-xs tabular-nums text-mid"
          style={{ "--steps": clock.length } as CSSProperties}
          aria-hidden="true"
        >
          {clock.map((m, i) => (
            <span
              key={m}
              className={`absolute ${i === 0 ? "sm:-translate-x-1/2" : "-translate-x-1/2"} ${
                i % 2 ? "second" : i % 4 ? "fourth" : ""
              }`}
              style={{ left: x(m) }}
            >
              {hhmm(m)}
            </span>
          ))}
        </div>

        {current && (
          <>
            <i
              className="pointer-events-none absolute bottom-[26px] top-0 border-x border-ink"
              style={{ left: x(current.min), width: wide(SLOT) }}
            />
            <div
              className="pointer-events-none absolute -top-2 z-10 -translate-y-full whitespace-nowrap bg-ink px-2 py-1 text-xs text-white max-sm:!left-0 max-sm:!right-0 max-sm:whitespace-normal"
              style={
                current.min < (from + to) / 2
                  ? { left: x(current.min) }
                  : { right: `calc(100% - ${x(current.min + SLOT)})` }
              }
            >
              <b className="font-semibold">{hhmm(current.min)}</b> {readout}
            </div>
          </>
        )}
      </div>
      <p aria-live="polite" className="sr-only">
        {current && `${hhmm(current.min)}: ${readout}`}
      </p>
      <p className="mt-1 text-xs text-mid">
        In the shifts, solid is work and open is rest. The usual shift shows the rest that limits would need.
      </p>
    </div>
  );
}
