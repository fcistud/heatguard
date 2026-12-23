import { createPortal } from "react-dom";
import type { MeterCheck, PlanDay } from "../../types";
import { cycle, whenHotter } from "../../lib/plan";
import { printOnly } from "../../lib/print";
import { dayLabel, hhmm, span } from "../../lib/time";
import { BUTTON } from "../ui/Field";
import { Table } from "../ui/Table";

const who = (c: MeterCheck) => (c.new_arrivals ? `${c.task}, new arrivals` : c.task);

/** When to read the meter during a stretch: at its start, then every hour. */
function readings(c: MeterCheck): number[] {
  const out = [];
  for (let m = c.start_min; m < c.end_min; m += 60) out.push(m);
  return out;
}

/**
 * What each stretch can take on the site's heat meter, on screen and as a sheet to fill in.
 * `offset` is the difference that the site has already entered, which is in the figures shown.
 */
export function MeterChecks({ day, site, offset }: { day: PlanDay; site: string; offset: number }) {
  const forecast = new Map(day.slots.map((s) => [s.start_min, s.wbgt_c]));
  const crew = day.meter.filter((c) => !c.new_arrivals);
  const newArrivals = day.meter.filter((c) => c.new_arrivals);
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
        On the day, read a heat meter
      </h3>
      <p className="mb-2 max-w-2xl text-sm text-slate-700 dark:text-slate-200">
        Our figures for the heat can be 2&nbsp;°C out. At the start of each stretch, and then every
        hour, read the WBGT where the crew works. WBGT is not the air temperature.
      </p>
      <Table
        caption="Meter readings"
        head={["Time", "Task", "Meter (WBGT)"]}
        rows={day.meter.map((c) => ({
          key: `${c.start_min}${c.new_arrivals}`,
          cells: [
            <span className="whitespace-nowrap font-medium tabular-nums">{span(c)}</span>,
            who(c),
            <>
              Up to {c.up_to_c.toFixed(1)}&nbsp;°C: as planned
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                Above that: {whenHotter(c)}
              </span>
            </>,
          ],
        }))}
      />
      <p className="mt-2 max-w-2xl text-sm text-slate-700 dark:text-slate-200">
        If it reads lower, keep the planned rest.{" "}
        {offset === 0
          ? "If it is 1\u00a0°C or more away from our figures, on average over three days, enter the difference on the form, under Optional."
          : `Our figures already include the ${offset}\u00a0°C from your form. If the meter is still 1\u00a0°C or more away, on average over three days, adjust that number by the difference.`}
      </p>
      <button type="button" className={`${BUTTON} mt-3`} onClick={() => printOnly("meter")}>
        Print a sheet for the readings
      </button>
      {createPortal(
        <div className="print-meter" aria-hidden="true">
          <p className="mb-3 text-base font-semibold">
            Heat meter readings · {site} · {dayLabel(day.date)}
          </p>
          <Table
            caption="Meter sheet"
            head={["Time", "Task", "Plan", "Keep to it up to", "Above that", "Forecast", "Meter", "Work given"]}
            rows={crew.flatMap((c) =>
              readings(c).map((m) => ({
                key: String(m),
                cells: [
                  hhmm(m), c.task, cycle(c.work_min), `${c.up_to_c.toFixed(1)} °C`, whenHotter(c),
                  forecast.get(m)?.toFixed(1), "______", "______",
                ],
              })),
            )}
          />
          {newArrivals.map((c) => (
            <p key={c.start_min} className="mt-3">
              New arrivals, {span(c)}: {c.task}, {cycle(c.work_min)}, up to {c.up_to_c.toFixed(1)} °C.
              Above that: {whenHotter(c)}. No other work in the heat.
            </p>
          ))}
          {day.new_arrivals && !newArrivals.length && (
            <p className="mt-3">
              New arrivals:{" "}
              {day.new_arrivals.as_crew
                ? "as the crew. If the meter reads over 2 °C more than the forecast, take them out of the heat."
                : "no work in the heat on this day."}
            </p>
          )}
          <p className="mt-3">
            Read the WBGT where the crew works, not the air temperature. If it reads lower than the
            forecast, keep the planned rest.
          </p>
        </div>,
        document.body,
      )}
    </div>
  );
}
