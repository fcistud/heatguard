import type { SiteCheckResponse } from "../../types";
import { restColour } from "../../lib/heat";
import { monthLabel, shortDate, span } from "../../lib/time";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const two = (h: number) => String(h).padStart(2, "0");

/** Work minutes that each hour allows, by month. A table with coloured cells: the numbers are the chart. */
export function SeasonHeatmap({ check }: { check: SiteCheckResponse }) {
  const { heatmap, ban_window: ban, ban_season_start: from, ban_season_end: to } = check;
  const months = heatmap.rows.map((r) => r.month);
  const banMonths = from && to ? months.filter((m) => m >= from.slice(0, 7) && m <= to.slice(0, 7)) : [];
  const banHours = ban ? HOURS.filter((h) => h * 60 < ban.end_min && (h + 1) * 60 > ban.start_min) : [];

  return (
    <div>
      <div className="overflow-x-auto" tabIndex={0} role="group" aria-label={`Month by hour, for ${heatmap.task}`}>
        <table className="w-full min-w-[780px] table-fixed border-collapse text-center text-xs tabular-nums print:min-w-0 print:text-[8px]">
          <caption className="sr-only">
            Minutes of {heatmap.task} an hour that stay inside heat limits, by month and hour
          </caption>
          <thead>
            <tr>
              <th scope="col" className="w-[92px] pb-1.5 text-left font-normal text-mid">
                Month
              </th>
              {HOURS.map((h) => (
                <th
                  key={h}
                  scope="col"
                  className={`font-normal text-mid ${banHours.includes(h) ? "border-b-4 border-ink pb-0.5" : "pb-1.5"}`}
                >
                  {two(h)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {heatmap.rows.map((r) => (
              <tr key={r.month}>
                <th scope="row" className="text-left text-sm font-normal print:text-[12px]">
                  {monthLabel(r.month)}
                </th>
                {r.work_min.map((m, h) => {
                  const banned = banMonths.includes(r.month) && banHours.includes(h);
                  return (
                    <td
                      key={h}
                      title={`${monthLabel(r.month)}, ${two(h)}:00: ${m} min of work an hour${banned ? ", inside the midday ban" : ""}`}
                      className="h-8 border border-white p-0 print:h-5"
                      style={restColour(m)}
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
      <p className="mt-3 max-w-[46em] text-sm text-mid print:mt-2 print:max-w-none print:text-[11px] print:leading-[15px]">
        Average minutes of work in each hour that stay inside limits, in the {heatmap.place === "sun" ? "sun" : heatmap.place === "shade" ? "shade" : "uncooled building"}.
        {ban && from && ` The black bar marks the midday ban, ${span(ban)}, from ${shortDate(from)}.`}
      </p>
    </div>
  );
}
