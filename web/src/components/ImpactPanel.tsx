import type { ImpactReport } from "../types";
import { ANALYTIC_METRIC_HINT } from "../lib/advisoryLane";
import { Compare } from "./ui/Compare";
import { Stat } from "./ui/Stat";

/** What the engine measured over one summer. No money and no health outcomes: see docs/ROI_AND_CLAIMS.md. */
export function ImpactPanel({ impact }: { impact: ImpactReport }) {
  const ban = Math.round(impact.calendar_work_hours_per_worker);
  const signals = Math.round(impact.heatguard_work_hours_per_worker);
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="Danger hours the ban missed"
          value={impact.danger_hours_caught_vs_ban.toLocaleString("en-GB")}
          accent="stop"
          hint={`of ${impact.total_danger_hours.toLocaleString("en-GB")} hours past limits in ${impact.season_days} days`}
        />
        <Stat
          label="Danger hours the ban covered"
          value={`${impact.ban_coverage_pct}%`}
          hint="the fixed midday window"
        />
        <Stat
          label="Banned hours inside limits"
          value={impact.ban_only_safe_hours.toLocaleString("en-GB")}
          hint={ANALYTIC_METRIC_HINT}
        />
      </div>
      <div className="max-w-2xl">
        <Compare
          caption="Work hours per person over the summer"
          write={(h) => `${h.toLocaleString("en-GB")} h`}
          whole={ban}
          options={[
            { key: "ban", label: "Work each person can do if only the ban stops it", value: ban },
            { key: "signals", label: "Work left if every hour past limits stops too", value: signals, plan: true },
          ]}
        />
        <p className="mt-3 text-sm text-slate-600">
          Stopping for the heat at today&apos;s times gives up {(ban - signals).toLocaleString("en-GB")} hours
          per person over the summer. The shift plan tab moves the work to cooler hours instead.
        </p>
      </div>
    </div>
  );
}
