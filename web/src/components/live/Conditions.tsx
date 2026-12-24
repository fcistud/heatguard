import { useState } from "react";
import type { FormEvent, Ref } from "react";
import type { LiveLane, LiveResponse, MeterReading, Place } from "../../types";
import { heatAt, localTime } from "../../lib/board";
import { laneName, WHERE } from "../../lib/lane";
import { hhmm, longDate } from "../../lib/time";
import { BUTTON, CONTROL } from "../ui/Field";
import { Table } from "../ui/Table";

const time = (iso: string) => iso.slice(11, 16);

/** Air temperature typed in by mistake is about this much above the WBGT, or more. */
const FAR_ABOVE_C = 5;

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

/** The heat where the crew works, and where that figure comes from. */
export function HeatBar({ answer, lane, minute, onMeter }: {
  answer: LiveResponse; lane: LiveLane; minute: number; onMeter?: () => void;
}) {
  const slot = answer.slots[Math.min(answer.slots.length - 1, Math.max(0, Math.floor(minute / 30)))];
  const figure = (v: number | null | undefined, digits: number, unit: string) =>
    v == null ? "–" : `${v.toFixed(digits)}${unit}`;
  const parts = [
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
        <Source answer={answer} />{" "}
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
}

/** A reading from the site's own meter beats any forecast. */
export function Meter({ field, busy, problem, used, onReading, onForget }: MeterProps) {
  const [value, setValue] = useState("");
  const [place, setPlace] = useState<Place>("sun");
  const send = (e: FormEvent) => {
    e.preventDefault();
    const wbgt = Number(value.replace(",", "."));
    if (value.trim() && Number.isFinite(wbgt)) onReading({ wbgt_c: wbgt, at: new Date().toISOString(), place });
  };
  return (
    <form onSubmit={send}>
      <h2 className="text-2xl">Reading from a heat meter</h2>
      <p className="mt-2 max-w-[56ch]">
        A meter on site beats any forecast. Let it settle for 15 minutes where the crew works, then type in the WBGT. The
        board changes at once, and the reading fades out over three hours.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="w-28">
          <span className="mb-1 block text-xs text-mid">WBGT, °C</span>
          <input
            ref={field} className={`${CONTROL} tabular-nums`} inputMode="decimal" placeholder="30.5" value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        <label className="w-36">
          <span className="mb-1 block text-xs text-mid">Measured</span>
          <select className={CONTROL} value={place} onChange={(e) => setPlace(e.target.value as Place)}>
            <option value="sun">In the sun</option>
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
    </form>
  );
}

/** What the picked task allows at each reading, so a supervisor with a meter can check the board. */
export function Limits({ lane, minute }: { lane: LiveLane; minute: number }) {
  const heat = heatAt(lane, minute);
  const rows = lane.limits.map((l) => ({
    key: String(l.work_min),
    to: l.up_to_c as number | null,
    range: `Up\u00a0to\u00a0${l.up_to_c.toFixed(1)}\u00a0°C`,
    what: l.work_min === 60 ? "Work, no rest breaks needed" : `Work ${l.work_min}\u00a0min, rest ${60 - l.work_min}\u00a0min`,
  }));
  rows.push({ key: "stop", to: null, range: `Above\u00a0${lane.limits.at(-1)?.up_to_c.toFixed(1)}\u00a0°C`, what: "Stop" });
  const here = heat === null ? -1 : rows.findIndex((r) => r.to === null || heat <= r.to);
  return (
    <section>
      <h2 className="text-2xl">Limits for this task</h2>
      <p className="mb-3 mt-2">{laneName(lane)}, by the WBGT where the crew works.</p>
      <Table
        caption={`What ${lane.task} allows at each reading`}
        head={["WBGT", "Each hour", <span key="now" className="sr-only">Now</span>]}
        numeric={[2]}
        wideOnly={[2]}
        rows={rows.map((r, i) => {
          const now = i === here && heat !== null ? `Now ${heat.toFixed(1)}\u00a0°C` : "";
          return {
            key: r.key,
            strong: i === here,
            cells: [r.range, <>{r.what}{now && <span className="block sm:hidden">{now}</span>}</>, now],
          };
        })}
      />
      <p className="mt-3 max-w-[60ch] text-sm text-mid">
        WBGT is the measure that heat limits are written in. It combines air temperature, humidity, sun and wind, so it
        reads lower than a thermometer.
      </p>
    </section>
  );
}
