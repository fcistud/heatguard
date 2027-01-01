import { createPortal } from "react-dom";
import type { MeterCheck, PlanDay, WeatherProvenance } from "../../types";
import { cycle, notReady, whenHotter } from "../../lib/plan";
import { printOnly } from "../../lib/print";
import { hhmm, longDay, span, spans } from "../../lib/time";
import { BUTTON } from "../ui/Field";
import { Table } from "../ui/Table";

const DEG = "\u00a0°C";

/** When to read the meter during a stretch: at its start, then every hour. */
function readings(c: MeterCheck): number[] {
  const out = [];
  for (let m = c.start_min; m < c.end_min; m += 60) out.push(m);
  return out;
}

function newArrivalsLine({ task, as_crew, blocks }: NonNullable<PlanDay["new_arrivals"]>): string {
  if (as_crew) return "the same plan as the crew. It is cool enough for people who are not used to the heat.";
  if (!blocks.length) return "no work in the heat on this day. It is too hot for them, or they start later.";
  return `${task} only, ${spans(blocks)}. Their hours are short while their bodies adapt.`;
}

/** What to do in each stretch of the shift, and the heat-meter reading it holds good up to. */
export function ShiftSheet({ day }: { day: PlanDay }) {
  const forecast = new Map(day.slots.map((s) => [s.start_min, s]));
  const hottest = (c: MeterCheck) =>
    Math.max(...day.slots.filter((s) => s.start_min >= c.start_min && s.start_min < c.end_min).map((s) => s.wbgt_c));
  const work = (c: MeterCheck) => (
    <>
      <span className="whitespace-nowrap">{cycle(c.work_min)}</span>
      {!c.new_arrivals && forecast.get(c.start_min)?.held_back && (
        <span className="block text-xs text-mid">Extra rest, because strain builds up over the shift</span>
      )}
    </>
  );

  return (
    <div>
      <Table
        caption="Shift sheet"
        head={["Time", "Task", "Each hour", "Forecast", "Meter limit", "If the meter reads more"]}
        numeric={[3, 4]}
        wideOnly={[2, 3, 5]}
        roomy
        rows={day.meter.map((c) => ({
          key: `${c.start_min}${c.new_arrivals}`,
          cells: [
            <span className="whitespace-nowrap font-semibold">{span(c)}</span>,
            <>
              {c.task}
              {c.new_arrivals && ", new arrivals"}
              {forecast.get(c.start_min)?.dark && <span className="block text-sm text-mid print:text-[11px]">In the dark</span>}
              <span className="block text-sm text-mid sheet:hidden print:hidden">
                {cycle(c.work_min)}. Above the limit: {whenHotter(c)}.
              </span>
            </>,
            work(c),
            `${hottest(c).toFixed(1)}${DEG}`,
            <span className="font-semibold">{`${c.up_to_c.toFixed(1)}${DEG}`}</span>,
            <span className="first-letter:uppercase inline-block">{whenHotter(c)}</span>,
          ],
        }))}
      />
      {day.new_arrivals && (
        <p className="mt-4 max-w-[46em] print:mt-3 print:text-[13px]">
          <b className="font-semibold">New arrivals:</b> {newArrivalsLine(day.new_arrivals)}
        </p>
      )}
    </div>
  );
}

interface GuideProps {
  day: PlanDay;
  site: string;
  /** The meter difference the site has already entered. The figures shown include it. */
  offset: number;
  weather: WeatherProvenance;
}

/** How to use the meter limits on the day, with a sheet to fill in. */
export function MeterGuide({ day, site, offset, weather }: GuideProps) {
  const mark = notReady(weather);
  const forecast = new Map(day.slots.map((s) => [s.start_min, s]));
  const crew = day.meter.filter((c) => !c.new_arrivals);
  const newArrivals = day.meter.filter((c) => c.new_arrivals);
  return (
    <div>
      <h3 className="mb-2 text-lg">Heat meter</h3>
      <p>
        The forecast can be 2{DEG} out. Read a WBGT meter where the crew works at the start of each stretch, and every
        hour after. WBGT is not the air temperature. If it reads lower than the forecast, keep the planned rest.
      </p>
      <p className="mb-4 mt-2">
        {offset === 0
          ? `If the meter is 1${DEG} or more away from the forecast, averaged over three days, enter the difference on the form, under On site.`
          : `These figures include the ${offset}${DEG} from your form. If the meter is still 1${DEG} or more away, averaged over three days, adjust that number by the difference.`}
      </p>
      <button type="button" className={BUTTON} onClick={() => printOnly("meter")}>
        Print a sheet for the readings
      </button>
      {createPortal(
        <div className="print-meter" aria-hidden="true">
          {mark && <p className="mb-3 border border-ink px-2 py-1 text-[12px] font-semibold">{mark}</p>}
          <div className="mb-3 flex items-end justify-between gap-6">
            <p className="text-[21px] font-semibold leading-[25px]">
              Heat meter readings
              <span className="block text-[14px] font-normal leading-[20px]">
                {site}, {longDay(day.date)}
              </span>
            </p>
            <p className="w-[270px] border-b border-ink pb-1 text-[12px]">Read by</p>
          </div>
          <div className="mb-4 flex gap-6 text-[12px]">
            <p className="flex-1 border-b border-ink pb-1">Meter, model and serial no.</p>
            <p className="w-[270px] border-b border-ink pb-1">Calibrated until</p>
          </div>
          <table className="meter-sheet">
            <thead>
              <tr>
                <th scope="col" className="w-[46px]">Time</th>
                <th scope="col">Task and plan</th>
                <th scope="col" className="w-[66px]">Keep to it up to</th>
                <th scope="col" className="w-[190px]">Above that</th>
                <th scope="col" className="w-[62px]">Forecast</th>
                <th scope="col" className="write">Meter, °C WBGT</th>
                <th scope="col" className="write">Work given, min an hour</th>
              </tr>
            </thead>
            <tbody>
              {crew.flatMap((c) =>
                readings(c).map((m) => (
                  <tr key={m}>
                    <td className="font-semibold">{hhmm(m)}</td>
                    <td>
                      {c.task}
                      <br />
                      {cycle(c.work_min)}
                    </td>
                    <td className="font-semibold">{c.up_to_c.toFixed(1)} °C</td>
                    <td>{whenHotter(c)}</td>
                    <td>{forecast.get(m)?.wbgt_c.toFixed(1)}</td>
                    <td className="write" />
                    <td className="write" />
                  </tr>
                )),
              )}
            </tbody>
          </table>
          {newArrivals.map((c) => (
            <p key={c.start_min} className="mt-3 text-sm">
              New arrivals, {span(c)}: {c.task}, {cycle(c.work_min)}, up to {c.up_to_c.toFixed(1)} °C.
              Above that: {whenHotter(c)}. No other work in the heat.
            </p>
          ))}
          {day.new_arrivals && !newArrivals.length && (
            <p className="mt-3 text-sm">
              New arrivals:{" "}
              {day.new_arrivals.as_crew
                ? "as the crew. If the meter reads over 2 °C more than the forecast, take them out of the heat."
                : "no work in the heat on this day."}
            </p>
          )}
          <p className="mt-3 text-sm">
            Read the WBGT where the crew works, not the air temperature. If it reads lower than the forecast, keep the
            planned rest.
          </p>
        </div>,
        document.body,
      )}
    </div>
  );
}
