import type { SiteCheckResponse } from "../../types";
import { restStep } from "../../lib/heat";
import { longDate, monthLabel, span } from "../../lib/time";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const GAP = 3; // px between cells: room for the ban outline to sit on the page, not on a cell
const ROW = 28;
const STEPS = [0, 1, 2, 3, 4, 5, 6];

const two = (h: number) => String(h).padStart(2, "0");

/**
 * Work minutes each hour allows, by month. A table with coloured cells: the numbers are the
 * chart, so it prints, scales and reads aloud without a separate version.
 */
export function SeasonHeatmap({ check }: { check: SiteCheckResponse }) {
  const { heatmap, ban_window: ban, ban_season_start: from, ban_season_end: to } = check;
  const months = heatmap.rows.map((r) => r.month);
  const banMonths = from && to ? months.filter((m) => m >= from.slice(0, 7) && m <= to.slice(0, 7)) : [];
  const banHours = ban ? HOURS.filter((h) => h * 60 < ban.end_min && (h + 1) * 60 > ban.start_min) : [];
  const across = banHours.length;
  const down = banMonths.length;

  return (
    <div className="viz">
      <div className="overflow-x-auto">
        <table
          className="w-full min-w-[46rem] table-fixed border-separate text-center text-[11px] tabular-nums print:min-w-0 print:text-[8px]"
          style={{ borderSpacing: GAP }}
        >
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
                  {two(h)}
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
                  const banned = banMonths.includes(r.month) && banHours.includes(h);
                  const corner = r.month === banMonths[0] && h === banHours[0];
                  return (
                    <td
                      key={h}
                      title={`${monthLabel(r.month)}, ${two(h)}:00: ${m} min of work an hour${banned ? ", inside the midday ban" : ""}`}
                      className="relative p-0"
                      style={{
                        height: ROW,
                        background: `var(--heat-${step})`,
                        color: `var(--heat-ink-${step})`,
                      }}
                    >
                      {m}
                      {corner && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute rounded-[3px]"
                          style={{
                            left: -GAP,
                            top: -GAP,
                            width: `calc(${across * 100}% + ${(across + 1) * GAP}px)`,
                            height: down * ROW + (down + 1) * GAP,
                            border: `${GAP - 0.5}px solid var(--viz-ink)`,
                          }}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
        <p>
          Average minutes of work in each hour that stay inside limits.
          {ban && from && ` Outlined: hours the midday ban touches, ${span(ban)}, from ${longDate(from)}.`}
        </p>
        <p className="flex flex-wrap items-center gap-1">
          No rest needed
          {STEPS.map((step) => (
            <span
              key={step}
              aria-hidden="true"
              className="inline-block h-3 w-4"
              style={{ background: `var(--heat-${step})` }}
            />
          ))}
          All rest
        </p>
      </div>
    </div>
  );
}
