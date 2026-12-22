import type { SiteCheckResponse } from "../../types";
import { restStep } from "../../lib/heat";
import { longDate, monthLabel, span } from "../../lib/time";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/**
 * Work minutes each hour allows, by month. A table with coloured cells: the numbers are the
 * chart, so it prints, scales and reads aloud without a separate version.
 */
export function SeasonHeatmap({ check }: { check: SiteCheckResponse }) {
  const { heatmap, ban_window: ban, ban_season_start: from, ban_season_end: to } = check;
  const inBan = (month: string, hour: number) =>
    ban != null && from != null && to != null &&
    month >= from.slice(0, 7) && month <= to.slice(0, 7) &&
    hour * 60 < ban.end_min && (hour + 1) * 60 > ban.start_min;
  const months = heatmap.rows.map((r) => r.month);

  return (
    <div className="viz">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[46rem] table-fixed border-separate border-spacing-[2px] text-center text-[11px] tabular-nums">
          <caption className="sr-only">
            Minutes of {heatmap.task} an hour that stay inside heat limits, by month and hour
          </caption>
          <thead>
            <tr>
              <th scope="col" className="w-20 text-left font-medium text-slate-500 dark:text-slate-400">
                Month
              </th>
              {HOURS.map((h) => (
                <th key={h} scope="col" className="font-medium text-slate-500 dark:text-slate-400">
                  {String(h).padStart(2, "0")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {heatmap.rows.map((r) => (
              <tr key={r.month}>
                <th scope="row" className="text-left text-sm font-medium text-slate-700 dark:text-slate-200">
                  {monthLabel(r.month)}
                </th>
                {r.work_min.map((m, h) => {
                  const step = restStep(m);
                  const edge = "2px solid var(--viz-ink)";
                  const banned = inBan(r.month, h);
                  const i = months.indexOf(r.month);
                  return (
                    <td
                      key={h}
                      title={`${monthLabel(r.month)}, ${String(h).padStart(2, "0")}:00: ${m} min of work an hour${banned ? ", inside the midday ban" : ""}`}
                      className="h-7"
                      style={{
                        background: `var(--heat-${step})`,
                        color: `var(--heat-ink-${step})`,
                        ...(banned && {
                          borderLeft: inBan(r.month, h - 1) ? undefined : edge,
                          borderRight: inBan(r.month, h + 1) ? undefined : edge,
                          borderTop: i > 0 && inBan(months[i - 1], h) ? undefined : edge,
                          borderBottom: i < months.length - 1 && inBan(months[i + 1], h) ? undefined : edge,
                        }),
                      }}
                    >
                      {m}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        Average minutes of work in each hour that stay inside limits. Darker needs more rest.
        {ban && from && to &&
          ` Outlined: the midday ban, ${span(ban)}, in force ${longDate(from)} to ${longDate(to)}.`}
      </p>
    </div>
  );
}
