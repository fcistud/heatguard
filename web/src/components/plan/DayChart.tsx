import { useMemo, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { PlanDay } from "../../types";
import { HEAT_STEPS, heatStep } from "../../lib/heat";
import { hhmm, span } from "../../lib/time";
import { useWidth } from "../../lib/useWidth";

const SLOT = 30;
const LANE_H = 46;
const HEAT_H = 14;
const TOP = { heat: 18, usual: 58, plan: 130 };
const HEIGHT = TOP.plan + LANE_H + 22;

/** A bar with a rounded top and a square base. */
function bar(x: number, base: number, w: number, h: number): string {
  const r = Math.min(3, w / 2, h);
  return `M${x},${base}v${-(h - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${h - r}z`;
}

/**
 * One day, three lanes on a shared clock: how hot it is, what the usual shift allows, and
 * what the plan allows. Bar height is minutes of work per hour; the pale part is rest.
 */
export function DayChart({ day }: { day: PlanDay }) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [picked, setPicked] = useState<number | null>(null);

  const planned = useMemo(() => new Map(day.slots.map((s) => [s.start_min, s])), [day.slots]);
  const { from, to } = useMemo(() => {
    const busy = [
      ...day.strip.filter((s) => s.usual_work_min != null).map((s) => s.min),
      ...day.slots.map((s) => s.start_min),
      ...(day.ban ? [day.ban.start_min, day.ban.end_min] : []),
    ];
    const last = day.strip[day.strip.length - 1]?.min ?? 1410;
    return {
      from: Math.max(0, Math.floor(Math.min(...busy) / 60) * 60 - 60),
      to: Math.min(last + SLOT, Math.ceil((Math.max(...busy) + SLOT) / 60) * 60 + 60),
    };
  }, [day]);

  const slots = day.strip.filter((s) => s.min >= from && s.min < to);
  const x = (min: number) => ((min - from) / (to - from)) * width;
  const w = width / slots.length;
  const gap = w >= 12 ? 2 : 1;
  const everyHours = width / ((to - from) / 60) < 34 ? 2 : 1;
  const ticks = [];  // whole labels only: one at either edge would run into its neighbour
  for (let m = from + 60; m < to; m += 60 * everyHours) ticks.push(m);

  const banWide = day.ban ? x(day.ban.end_min) - x(day.ban.start_min) : 0;
  const current = picked == null ? null : slots.find((s) => s.min === picked);
  const plan = current && planned.get(current.min);
  const readout = !current
    ? "Point at the chart, or use the arrow keys, to read any half hour."
    : [
        `${hhmm(current.min)}`,
        current.wbgt_c != null ? `${current.wbgt_c.toFixed(1)} °C WBGT` : "no weather",
        current.banned ? "midday ban" : null,
        current.usual_work_min != null ? `usual shift: ${current.usual_work_min} min work an hour` : null,
        plan
          ? `plan: ${plan.task}, ${plan.work_min} min work, ${plan.rest_min} min rest`
          : "plan: off site",
      ]
        .filter(Boolean)
        .join(" · ");

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width) * slots.length);
    setPicked(slots[Math.min(slots.length - 1, Math.max(0, i))]?.min ?? null);
  };
  const step = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const i = slots.findIndex((s) => s.min === picked);
    const next = i < 0 ? 0 : Math.min(slots.length - 1, Math.max(0, i + by));
    setPicked(slots[next].min);
  };

  const heat = slots.map((s) => s.wbgt_c).filter((v): v is number => v != null);
  const lane = (y: number, label: string, note: string) => (
    <text x={0} y={y - 8} fontSize={12}>
      <tspan fontWeight={600} fill="var(--viz-ink)">
        {label}
      </tspan>
      <tspan dx={6} fill="var(--viz-ink-2)">
        {note}
      </tspan>
    </text>
  );

  return (
    <div className="viz" ref={ref}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        tabIndex={0}
        aria-label={
          `Half-hour chart. Usual shift: ${day.usual.inside_h} hours of work inside heat limits. ` +
          `Plan: ${day.blocks.map(span).join(" and ") || "no shift"}, ${day.inside_h} hours. ` +
          "The timetable below has every figure."
        }
        className="block touch-pan-y rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-heat-orange"
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setPicked(null)}
        onKeyDown={step}
      >
        {lane(TOP.heat, "Heat", heat.length ? `${Math.min(...heat).toFixed(0)} to ${Math.max(...heat).toFixed(0)} °C WBGT` : "")}
        {slots.map((s) => (
          <rect
            key={s.min}
            x={x(s.min)}
            y={TOP.heat}
            width={w + 0.5}
            height={HEAT_H}
            fill={s.wbgt_c == null ? "transparent" : `var(--heat-${heatStep(s.wbgt_c)})`}
          />
        ))}

        {lane(TOP.usual, "Usual shift", `${day.usual.inside_h} h of work inside limits`)}
        {lane(TOP.plan, "Plan", day.slots.length ? `${day.inside_h} h` : "no shift")}
        {slots.map((s) => {
          const p = planned.get(s.min);
          const left = x(s.min) + gap / 2;
          const wide = w - gap;
          return (
            <g key={s.min}>
              {s.usual_work_min != null && (
                <>
                  <rect x={left} y={TOP.usual} width={wide} height={LANE_H} fill="var(--viz-usual-track)" />
                  {s.usual_work_min > 0 && (
                    <path
                      d={bar(left, TOP.usual + LANE_H, wide, (s.usual_work_min / 60) * LANE_H)}
                      fill="var(--viz-usual)"
                    />
                  )}
                </>
              )}
              {p && (
                <>
                  <rect x={left} y={TOP.plan} width={wide} height={LANE_H} fill="var(--viz-plan-track)" />
                  {p.work_min > 0 && (
                    <path
                      d={bar(left, TOP.plan + LANE_H, wide, (p.work_min / 60) * LANE_H)}
                      fill="var(--viz-plan)"
                    />
                  )}
                </>
              )}
            </g>
          );
        })}

        {day.ban && (
          <g>
            <rect
              x={x(day.ban.start_min)}
              y={TOP.usual - 4}
              width={banWide}
              height={TOP.plan + LANE_H - TOP.usual + 4}
              fill="var(--viz-ban)"
              opacity={0.09}
            />
            {[day.ban.start_min, day.ban.end_min].map((m) => (
              <line
                key={m}
                x1={x(m)}
                x2={x(m)}
                y1={TOP.usual - 4}
                y2={TOP.plan + LANE_H}
                stroke="var(--viz-ban)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
              />
            ))}
            <text
              x={(x(day.ban.start_min) + x(day.ban.end_min)) / 2}
              y={TOP.plan - 10}
              textAnchor="middle"
              fontSize={11}
              fontWeight={600}
              fill="var(--viz-ink)"
            >
              {banWide >= 72 ? "Midday ban" : "Ban"}
            </text>
          </g>
        )}

        {current && (
          <rect
            x={x(current.min)}
            y={TOP.heat}
            width={w}
            height={TOP.plan + LANE_H - TOP.heat}
            fill="none"
            stroke="var(--viz-ink)"
            strokeWidth={1.5}
          />
        )}

        <line x1={0} x2={width} y1={TOP.usual + LANE_H} y2={TOP.usual + LANE_H} stroke="var(--viz-grid)" />
        <line x1={0} x2={width} y1={TOP.plan + LANE_H} y2={TOP.plan + LANE_H} stroke="var(--viz-grid)" />
        {ticks.map((m) => (
          <text
            key={m}
            x={x(m)}
            y={HEIGHT - 6}
            fontSize={11}
            fill="var(--viz-ink-2)"
            textAnchor="middle"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {hhmm(m)}
          </text>
        ))}
      </svg>

      <p aria-live="polite" className="mt-1 min-h-10 text-sm text-slate-600 dark:text-slate-300">
        {readout}
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
        <span>Bar height: minutes of work each hour. Pale part: rest.</span>
        <span className="inline-flex items-center gap-1">
          Heat
          {HEAT_STEPS.map((s) => (
            <span
              key={s.step}
              title={s.label}
              className="inline-block h-3 w-4"
              style={{ background: `var(--heat-${s.step})` }}
            />
          ))}
          {HEAT_STEPS[0].label} to {HEAT_STEPS[HEAT_STEPS.length - 1].label}
        </span>
      </div>
    </div>
  );
}
