import { useState } from "react";
import type { FormEvent, Ref } from "react";
import type { LiveLane, LiveResponse, MeterReading, Place } from "../../types";
import { heatAt, localTime, paceAt } from "../../lib/board";
import { real } from "../../lib/clock";
import { laneKey, laneName, laneNames, WHERE } from "../../lib/lane";
import { hhmm, longDate } from "../../lib/time";
import { BUTTON, Check, CONTROL } from "../ui/Field";
import { Table } from "../ui/Table";

const time = (iso: string) => iso.slice(11, 16);

/** Air temperature typed in by mistake is about this much above the WBGT, or more. */
const FAR_ABOVE_C = 5;

/** What the site's own meter has taught the board. */
function Learned({ answer: { learned } }: { answer: LiveResponse }) {
  if (!learned || learned.adds_c < 0.1) return null;
  return (
    <>
      {" "}Your meter has kept reading higher than our figure, so {learned.adds_c.toFixed(1)}&nbsp;°C is added to it, from
      readings on {learned.days} {learned.days === 1 ? "day" : "days"}.
    </>
  );
}

/** Where the figure comes from and how far off it can be: a crew acts on it. */
function Source({ answer }: { answer: LiveResponse }) {
  const { reading, nearby, weather } = answer;
  if (reading) {
    const gap = reading.wbgt_c - reading.ours_c;
    const [h, m] = time(reading.at).split(":").map(Number);
    return (
      <>
        Your meter read {reading.wbgt_c.toFixed(1)}&nbsp;°C {WHERE[reading.place]} at {time(reading.at)}
        {Math.abs(gap) >= 0.1 && `, ${Math.abs(gap).toFixed(1)}\u00a0°C ${gap > 0 ? "above" : "below"} our figure`}. It
        counts for less as time passes, so take the next one by {hhmm(h * 60 + m + 60)}.
        {reading.offline && gap < 0 && " Without a connection a reading can make the board stricter, not looser."}
        {gap > FAR_ABOVE_C && " That is a long way above our figure: check that the meter shows WBGT, not air temperature."}
      </>
    );
  }
  if (nearby?.kind === "sensors") {
    return (
      <>
        Measured at {time(nearby.at)} at {nearby.name}, {nearby.km < 1 ? "under 1" : nearby.km}&nbsp;km away:{" "}
        {nearby.count === 1 ? "the nearest government heat sensor" : `the highest of the ${nearby.count} nearest government heat sensors`}.
        Usually within 2&nbsp;°C.
      </>
    );
  }
  if (nearby?.apart_c) {
    return (
      <>
        {nearby.name}, {nearby.km}&nbsp;km away, reports air {Math.abs(nearby.apart_c).toFixed(0)}&nbsp;°C{" "}
        {nearby.apart_c > 0 ? "hotter" : "cooler"} than the forecast. Both can’t be right, so the board goes by the hotter of
        the two. Check the heat with a meter.
      </>
    );
  }
  if (nearby) {
    return (
      <>
        Forecast for the site, corrected with the {time(nearby.at)} report from {nearby.name}, {nearby.km}&nbsp;km away.
        Usually within 2&nbsp;°C.
      </>
    );
  }
  if (weather.source === "archive") return <>Recorded weather for {longDate(answer.date)}.</>;
  if (weather.source === "sample") {
    return <>Sample weather from {longDate(answer.date)}, for trying the board. Do not run a shift on it.</>;
  }
  const from = hhmm(localTime(answer.tz, Date.parse(weather.as_of)).minute);
  return <>Forecast for the site from {from}, renewed every hour. Usually within 2&nbsp;°C.</>;
}

/** The heat where the crews work, and where that figure comes from. */
export function HeatBar({ answer, lanes, minute, onMeter }: {
  answer: LiveResponse; lanes: LiveLane[]; minute: number; onMeter?: () => void;
}) {
  // One figure for every kind of place, the hottest first.
  const [lane, ...elsewhere] = lanes
    .filter((l, i) => lanes.findIndex((x) => x.place === l.place) === i)
    .sort((a, b) => (heatAt(b, minute) ?? 0) - (heatAt(a, minute) ?? 0));
  const slot = answer.slots[Math.min(answer.slots.length - 1, Math.max(0, Math.floor(minute / 30)))];
  const figure = (v: number | null | undefined, digits: number, unit: string) =>
    v == null ? "–" : `${v.toFixed(digits)}${unit}`;
  const parts = [
    ...elsewhere.map((l) => [`Heat ${WHERE[l.place]}`, figure(heatAt(l, minute), 1, "\u00a0°C")]),
    ["Air", figure(slot?.tdb_c, 1, "\u00a0°C")],
    ["Humidity", figure(slot?.rh_pct, 0, "%")],
    ["Wind", figure(slot?.wind_ms, 1, "\u00a0m/s")],
  ];
  return (
    <section aria-label="Heat at the site" className="heatbar">
      <dl>
        <div className="heatbar-main">
          <dt>Heat {WHERE[lane.place]}{answer.now && " now"}</dt>
          <dd>
            {figure(heatAt(lane, minute), 1, "\u00a0°C")} <span>WBGT</span>
          </dd>
        </div>
        {parts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p>
        <Source answer={answer} />
        {answer.now && <Learned answer={answer} />}{" "}
        {onMeter && (
          <button type="button" className="link whitespace-nowrap" onClick={onMeter}>
            {answer.reading ? "Enter a new reading" : "Enter a meter reading"}
          </button>
        )}
      </p>
    </section>
  );
}

interface MeterProps {
  field: Ref<HTMLInputElement>;
  busy: boolean;
  problem: string | null;
  /** A reading is in use now. */
  used: boolean;
  onReading: (reading: MeterReading) => void;
  onForget: () => void;
  /** How many readings of the last month the board learns from, and the way to drop them. */
  kept: number;
  onForgetAll: () => void;
  /** The site takes a reading every hour. */
  hourly: boolean;
  onHourly: (on: boolean) => void;
}

/** A reading from the site's own meter beats any forecast. */
export function Meter({
  field, busy, problem, used, onReading, onForget, kept, onForgetAll, hourly, onHourly,
}: MeterProps) {
  const [value, setValue] = useState("");
  const [place, setPlace] = useState<Place>("sun");
  const send = (e: FormEvent) => {
    e.preventDefault();
    const wbgt = Number(value.replace(",", "."));
    if (value.trim() && Number.isFinite(wbgt)) onReading({ wbgt_c: wbgt, at: new Date(real()).toISOString(), place });
  };
  return (
    <form onSubmit={send}>
      <h2 className="text-2xl">Reading from a heat meter</h2>
      <p className="mt-2 max-w-[56ch]">
        A meter on site beats any forecast. Let it settle for 15 minutes where the crew works, then type in the WBGT. The
        board changes at once, and the reading counts for less and less over six hours. Without a connection it can make the
        board stricter, not looser. Readings on three or more days also teach the board how much hotter than the forecast
        your site is.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="w-28">
          <span className="mb-1 block text-xs text-mid">WBGT, °C</span>
          <input
            ref={field} className={`${CONTROL} tabular-nums`} inputMode="decimal" placeholder="30.5" value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <label className="w-44">
          <span className="mb-1 block text-xs text-mid">Measured</span>
          <select className={CONTROL} value={place} onChange={(e) => setPlace(e.target.value as Place)}>
            <option value="sun">In the sun</option>
            <option value="sun_calm">In the sun, little wind</option>
            <option value="shade">In the shade</option>
            <option value="indoor">Indoors</option>
          </select>
        </label>
        <button type="submit" className={`${BUTTON} btn-main`} disabled={busy || !value.trim()}>
          Use this reading
        </button>
        {used && (
          <button type="button" className={BUTTON} onClick={onForget}>
            Remove the last reading
          </button>
        )}
      </div>
      {problem && (
        <p role="alert" className="mt-3 max-w-[56ch] border border-alert px-3 py-2 text-sm">
          {problem}
        </p>
      )}
      <div className="mt-4 max-w-[56ch]">
        <Check checked={hourly} onChange={onHourly}>
          <span>
            We read a heat meter on site every hour.{" "}
            <span className="text-mid">The board says when a reading is due, and a missed one goes on record.</span>
          </span>
        </Check>
      </div>
      {kept > 0 && (
        <p className="mt-3 max-w-[56ch] text-sm text-mid">
          {kept} {kept === 1 ? "reading" : "readings"} from the last 30 days {kept === 1 ? "is" : "are"} kept in this
          browser.{" "}
          <button type="button" className="link" onClick={onForgetAll}>
            Forget {kept === 1 ? "it" : "them"}
          </button>{" "}
          if the meter moved or was faulty.
        </p>
      )}
      <p className="mt-3 max-w-[56ch] text-sm text-mid">
        Is there a log of past readings? <a className="link" href="#meter">Check the board against it</a>.
      </p>
    </form>
  );
}

/** What every task allows at each reading, so that a supervisor with a meter can check the board. */
export function Limits({ lanes, minute }: { lanes: LiveLane[]; minute: number }) {
  const steps = [...new Set(lanes.flatMap((l) => l.limits.map((x) => x.work_min)))].sort((a, b) => b - a);
  const slot = Math.floor(minute / 30);
  const because = (why: string) => laneNames(lanes.filter((l) => l.stricter[slot] === why), lanes);
  const marked = (on: boolean, text: string) =>
    on ? <b className="limit-now">{text}<span className="sr-only">, now</span></b> : text;
  const [early, body, hour] = [because("early"), because("body"), because("hour")];
  return (
    <section className="limits">
      <h2 className="text-2xl">Most work allowed at each reading</h2>
      <p className="mb-3 mt-2 max-w-[60ch]">
        Minutes of work an hour, up to these readings in °C WBGT where the crew works. The mark shows what the board allows
        now.
      </p>
      <Table
        caption="The highest WBGT for each amount of work, by task"
        head={[
          "Task", ...steps.map((m) => (m === 60 ? "All hour" : `${m} min`)),
          <span key="stop" className="inline-block whitespace-normal max-sm:w-[6ch]">Stop above</span>,
        ]}
        numeric={[...steps, 0].map((_, i) => i + 1)}
        rows={lanes.map((lane) => {
          const pace = paceAt(lane, minute);
          const upTo = (m: number) => lane.limits.find((x) => x.work_min === m)?.up_to_c.toFixed(1);
          return {
            key: laneKey(lane),
            cells: [
              laneName(lane),
              ...steps.map((m) => marked(pace === m, upTo(m) ?? "–")),
              marked(pace === 0, lane.limits[lane.limits.length - 1]?.up_to_c.toFixed(1) ?? "–"),
            ],
          };
        })}
      />
      {early && (
        <p className="mt-3 max-w-[60ch] text-sm">
          {early}: the figure now is an estimate, so the board acts up to 0.5&nbsp;°C before a limit. A reading from a meter on
          site takes that away.
        </p>
      )}
      {body && (
        <p className="mt-3 max-w-[60ch] text-sm">
          {body}: heat has built up in the body since the shift began, so the board gives more rest than this table.
        </p>
      )}
      {hour && (
        <p className="mt-3 max-w-[60ch] text-sm">
          {hour}: work and rest are set for a whole hour, by the hotter half of it, so there is less work now than in this
          table.
        </p>
      )}
      <p className="mt-3 max-w-[60ch] text-sm text-mid">
        WBGT is the measure that heat limits are written in. It combines air temperature, humidity, sun and wind, so it
        reads lower than a thermometer.
      </p>
    </section>
  );
}
