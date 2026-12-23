import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Timeline, TimelineRow } from "../types";
import { PersonalRiskBadge } from "./PersonalRiskBadge";
import { SIGNAL_COLOR, SIGNAL_SHORT } from "../lib/signals";
import {
  COMPARISON_DISCLAIMER,
  SCIENCE_NOT_INSTRUCTION,
  conflictAnalysisLabel,
  effectiveLane,
  hasLegalScientificConflict,
  scientificLane,
} from "../lib/advisoryLane";

type WorkerKey = "veteran" | "newcomer";

interface Props {
  timeline: Timeline;
  worker: WorkerKey;
  selectedHour: number | null;
  onSelectHour: (hour: number) => void;
  availableDays: string[];
  focusDay: string;
  onSelectDay: (day: string) => void;
  loadingDay: boolean;
}

function Cell({
  children,
  color,
  selected,
  outline,
  onClick,
  label,
  conflict,
}: {
  children: React.ReactNode;
  color: string;
  selected: boolean;
  outline?: boolean;
  onClick: () => void;
  /** Accessible name — preferred over native title for conflict demotion. */
  label: string;
  conflict?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={`group relative flex h-12 min-w-0 flex-1 items-center justify-center rounded-md text-xs font-semibold text-white transition ${
        selected ? "ring-2 ring-offset-2 ring-slate-900" : ""
      }`}
      style={{
        backgroundColor: color,
        outline: outline ? "2px solid #dc2626" : undefined,
        outlineOffset: outline ? "-2px" : undefined,
      }}
    >
      {children}
      {conflict && (
        <>
          <span
            className="pointer-events-none absolute bottom-0.5 right-0.5 rounded bg-slate-900/70 px-0.5 text-[8px] font-bold text-slate-200"
            aria-hidden
          >
            ≠<span className="hidden sm:inline">instr</span>
          </span>
          <span
            role="tooltip"
            className="pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 z-20 hidden w-56 -translate-x-1/2 rounded-lg border border-slate-600 bg-slate-900 px-2.5 py-2 text-left text-xs font-normal leading-snug text-slate-200 group-hover:block group-focus-visible:block"
          >
            <span className="font-semibold text-white">Operational instruction above.</span>{" "}
            <span className="text-slate-400">{SCIENCE_NOT_INSTRUCTION}</span> Scientific
            assessment is comparison only — not license to work during a ban.
          </span>
        </>
      )}
    </button>
  );
}

export function BanVsAdaptiveTimeline({
  timeline,
  worker,
  selectedHour,
  onSelectHour,
  availableDays,
  focusDay,
  onSelectDay,
  loadingDay,
}: Props) {
  const rows = timeline.rows;
  const chartData = rows.map((r) => ({
    time: r.time,
    wbgt: r.wbgt_c,
    hour: r.hour,
  }));
  const coolest = Math.min(...rows.map((r) => r.wbgt_c));
  const hottest = Math.max(...rows.map((r) => r.wbgt_c));

  const adv = (r: TimelineRow) => effectiveLane(r, worker);
  const scientific = (r: TimelineRow) => scientificLane(r, worker);

  return (
    <div>
      <p className="mb-3 text-xs leading-relaxed text-slate-500">
        {COMPARISON_DISCLAIMER}
      </p>
      {/* Day scrubber */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-medium text-slate-500">Day</label>
          <select
            aria-label="Day"
            value={focusDay}
            onChange={(e) => onSelectDay(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
          >
            {availableDays.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          {availableDays.length > 1 && (
            <input
              type="range"
              aria-label="Day of the season"
              min={0}
              max={availableDays.length - 1}
              value={Math.max(0, availableDays.indexOf(focusDay))}
              onChange={(e) => onSelectDay(availableDays[Number(e.target.value)])}
              className="w-40 accent-indigo-500"
            />
          )}
          {loadingDay && (
            <span className="text-xs text-slate-400">loading…</span>
          )}
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="font-medium text-slate-500">
            Gap hours (missed by ban):
          </span>
          <span className="rounded-full bg-red-50 px-2.5 py-0.5 font-bold text-red-600">
            {timeline.gap_hours}
          </span>
        </div>
      </div>

      {/* The heat, the ban and our advice on the same hour columns */}
      <div className="space-y-2">
        <div className="sm:flex sm:items-center sm:gap-3">
          <div className="mb-1 text-xs font-semibold text-slate-500 sm:mb-0 sm:w-32 sm:shrink-0 sm:text-right">
            WBGT, {coolest.toFixed(0)} to {hottest.toFixed(0)} °C
          </div>
          <div className="h-24 min-w-0 sm:flex-1">
            <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 320, height: 96 }}>
              <AreaChart data={chartData} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="wbgtFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#dc2626" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#f59e0b" stopOpacity={0.05} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="time" scale="band" hide />
                <YAxis domain={["dataMin - 2", "dataMax + 2"]} hide />
                <Tooltip
                  formatter={(v) => [`${v} °C`, "WBGT"]}
                  contentStyle={{
                    borderRadius: 8,
                    border: "1px solid #e2e8f0",
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="wbgt"
                  stroke="#dc2626"
                  strokeWidth={2}
                  fill="url(#wbgtFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="sm:flex sm:items-center sm:gap-3">
          <div className="mb-1 text-xs font-semibold text-slate-500 sm:mb-0 sm:w-32 sm:shrink-0 sm:text-right">
            Calendar ban
          </div>
          <div className="flex gap-0.5 sm:flex-1 sm:gap-1">
            {rows.map((r) => (
              <Cell
                key={r.hour}
                color={r.banned ? "#334155" : "#cbd5e1"}
                selected={selectedHour === r.hour}
                onClick={() => onSelectHour(r.hour)}
                label={`${r.time} — ${r.banned ? "work banned by calendar rule" : "work permitted by calendar rule"}`}
              >
                {r.banned && <span className="hidden sm:inline">BAN</span>}
              </Cell>
            ))}
          </div>
        </div>

        <div className="sm:flex sm:items-center sm:gap-3">
          <div className="mb-1 text-xs font-semibold text-slate-500 sm:mb-0 sm:w-32 sm:shrink-0 sm:text-right">
            HeatGuard (operational)
          </div>
          <div className="flex gap-0.5 sm:flex-1 sm:gap-1">
            {rows.map((r) => {
              const a = adv(r);
              const s = scientific(r);
              const conflict = hasLegalScientificConflict(r.banned, s);
              const label = conflict
                ? conflictAnalysisLabel(r.time, a.signal, s.signal)
                : `${r.time} — operational ${a.signal}${r.gap ? " (MISSED by ban)" : ""}${a.elevated_risk ? " · elevated personal risk" : ""}`;
              return (
                <Cell
                  key={r.hour}
                  color={SIGNAL_COLOR[a.signal]}
                  selected={selectedHour === r.hour}
                  outline={r.gap}
                  onClick={() => onSelectHour(r.hour)}
                  label={label}
                  conflict={conflict}
                >
                  <span className="flex flex-col items-center leading-none">
                    <span>{r.gap ? "!" : SIGNAL_SHORT[a.signal][0]}</span>
                    {a.elevated_risk && (
                      <PersonalRiskBadge score={a.personal_risk_score ?? 0} elevated compact />
                    )}
                  </span>
                </Cell>
              );
            })}
          </div>
        </div>

        {/* hour axis */}
        <div className="sm:flex sm:items-center sm:gap-3">
          <div className="sm:w-32 sm:shrink-0" />
          <div className="flex gap-0.5 sm:flex-1 sm:gap-1">
            {rows.map((r) => (
              <div
                key={r.hour}
                className="min-w-0 flex-1 text-center text-xs tabular-nums text-slate-400"
              >
                {r.time.slice(0, 2)}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* legend */}
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
        {(["WORK", "REST_IN_SHADE", "DRINK_NOW", "STOP"] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span
              className="h-3 w-3 rounded-sm"
              style={{ backgroundColor: SIGNAL_COLOR[s] }}
            />
            {SIGNAL_SHORT[s]} (operational)
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm border-2 border-red-600 bg-transparent" />
          MISSED by ban (gap)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded bg-slate-800 px-1 py-0.5 text-xs font-bold text-slate-200">
            ≠instr
          </span>
          Legal conflict — science shown as analysis only, not an instruction
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-xs font-semibold text-orange-800">
            ELEVATED
          </span>
          ML personal risk (advisory)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-slate-700" />
          Ban active
        </span>
      </div>
    </div>
  );
}
