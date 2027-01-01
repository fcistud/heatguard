import { useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PastReading, Place } from "../../types";
import { boardMinute } from "../../lib/board";
import { changesOn, sources, stopLines } from "../../lib/heatSheet";
import type { SheetAbout, SheetDay, SheetHour } from "../../lib/heatSheet";
import { WHERE } from "../../lib/lane";
import { printOnly } from "../../lib/print";
import type { Entry } from "../../lib/record";
import { dayLabel, hhmm, longDay, span } from "../../lib/time";
import { CONTROL, Field } from "../ui/Field";
import { Drawer } from "../ui/Drawer";

const figure = (v: number | null | undefined, digits = 1) => (v == null ? "" : v.toFixed(digits));
const signed = (c: number) => `${c < 0 ? "−" : "+"}${Math.abs(c).toFixed(1)}\u00a0°C`;

/** A box that is filled in, or a line to write on. */
const Box = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd className={children ? "" : "day-blank"}>{children}</dd>
  </div>
);

/** What the meter read above our figure that day, for anyone who wants to know how far to trust it. */
function meterGap(day: SheetDay, past: PastReading[]): string {
  const gaps = past.filter((r) => {
    const at = boardMinute(day.date, r.at);
    return at >= day.start_min && at < day.end_min;
  }).map((r) => r.above_c);
  if (!gaps.length) return "";
  const mean = signed(gaps.reduce((a, b) => a + b, 0) / gaps.length);
  return gaps.length === 1 ? `${mean}, one reading` : `${mean} on average, ${gaps.length} readings`;
}

interface PageProps {
  day: SheetDay;
  about: SheetAbout;
  entries: Entry[];
  past: PastReading[];
  /** The time now on the sheet's own day, or null once that day is over. */
  minute: number | null;
  example: boolean;
}

/** One day on one page, for the site's safety file. */
function DayPage({ day, about, entries, past, minute, example }: PageProps) {
  const title = `${longDay(day.date)} ${day.date.slice(0, 4)}`;
  const known = new Map(day.hours.map((h) => [h.start_min, h]));
  const places = [...new Set(day.hours.flatMap((h) => h.heat.map((x) => x.place)))];
  const rows: number[] = [];
  for (let m = Math.floor(day.start_min / 60) * 60; m < day.end_min; m += 60) rows.push(m);
  const gone = (m: number) => minute === null || m + 60 <= minute;
  const changes = changesOn(day, entries);
  const crew = (key: string) => day.crews.find((c) => c.key === key)?.name ?? key;
  const wbgt = (h: SheetHour, place: Place) => figure(h.heat.find((x) => x.place === place)?.wbgt_c);
  // Nobody has to read the meter while everyone is on a break or under the ban.
  const indoors = (h: SheetHour) => Object.values(h.work).every((v) => ["", "Break", "Midday ban"].includes(String(v)));
  const work = (v: number | string | undefined) => {
    if (typeof v === "number") return v === 60 ? "All hour" : `${v} min`;
    return v && v !== "Break" ? <b>{v}</b> : v;
  };
  return (
    <div className="day-page">
      {example && <p className="day-mark">Example from a replay of {title.replace(/^\w+ /, "")}. Not a record.</p>}
      {!example && day.sample && <p className="day-mark">Sample weather, for trying the board. Not a record.</p>}
      <div className="day-head">
        <h2>Daily heat sheet</h2>
        <p>{title}</p>
      </div>
      <dl>
        <Box name="Site">{day.site}</Box>
        <Box name="Client and contract no.">{about.client}</Box>
        <Box name="Shift">{span(day)}</Box>
        <Box name="People outdoors">{day.people}</Box>
        <Box name="Heat meter, model and serial no.">{about.meter}</Box>
        <Box name="Calibrated until">{about.calibrated}</Box>
        <div className="day-two">
          <dt>Meter against the board’s own estimate</dt>
          <dd>{meterGap(day, past) || "No readings"}</dd>
        </div>
      </dl>

      <h3>Hour by hour</h3>
      <table>
        <thead>
          <tr>
            <th scope="col">From</th>
            <th scope="col" className="n">Air °C</th>
            <th scope="col" className="n">Humid. %</th>
            <th scope="col" className="n">Wind m/s</th>
            {places.map((p) => (
              <th key={p} scope="col" className="n">Board °C WBGT{places.length > 1 && `, ${WHERE[p]}`}</th>
            ))}
            <th scope="col" className="n">Meter °C WBGT</th>
            {day.crews.map((c) => (
              <th key={c.key} scope="col">
                <b>{c.name}</b>
                <br />
                {c.how}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => {
            const h = known.get(m);
            if (!h) {
              return (
                <tr key={m}>
                  <th scope="row">{hhmm(m)}</th>
                  <td colSpan={4 + places.length + day.crews.length}>{gone(m) && "No board open"}</td>
                </tr>
              );
            }
            return (
              <tr key={m}>
                <th scope="row">{hhmm(m)}</th>
                <td className="n">{figure(h.tdb_c)}</td>
                <td className="n">{figure(h.rh_pct, 0)}</td>
                <td className="n">{figure(h.wind_ms)}</td>
                {places.map((p) => <td key={p} className="n">{wbgt(h, p)}</td>)}
                <td className="n">
                  {h.meter ? `${figure(h.meter.wbgt_c)} at ${h.meter.at}` : gone(m) && !example && !indoors(h) && "not read"}
                </td>
                {day.crews.map((c) => <td key={c.key}>{work(h.work[c.key])}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="day-note">
        Highest WBGT the board showed in the hour. Under each task: the minutes of work it gave, or why there were none. The
        board’s figure comes from: {sources(day.hours)}.
      </p>

      <h3>Stops</h3>
      {day.stops.length === 0 ? <p>None.</p> : (
        <table>
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">For</th>
              <th scope="col">Why</th>
              <th scope="col" className="n">°C WBGT</th>
              <th scope="col">Everyone had stopped</th>
              <th scope="col">Stop ended</th>
            </tr>
          </thead>
          <tbody>
            {stopLines(day.stops).map(({ crews, stop: s }) => (
              <tr key={`${crews.join()} ${s.from_min}`}>
                <th scope="row">{hhmm(s.from_min)}</th>
                <td>{crews.map(crew).join(", ")}</td>
                <td>{s.why}</td>
                <td className="n">{figure(s.wbgt_c)}</td>
                <td>
                  {s.stopped_min !== null && hhmm(s.stopped_min)}
                  {s.stopped_min === null && !example && (s.asked
                    ? <b>{s.again === null && minute !== null ? "Not answered yet" : "No answer"}</b>
                    : "Not asked: nobody was at work")}
                </td>
                <td>{s.again}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {!example && (
        <>
          <h3>Also on record</h3>
          {changes.length === 0 ? <p>Nothing.</p> : (
            <ul className="day-changes">
              {changes.map((e, i) => (
                <li key={`${e.time} ${e.what} ${i}`}>
                  <b>{e.time}</b> {e.what}{e.task && ` (${e.task})`}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div className="day-sign">
        <p>Supervisor: name, signature, time</p>
        <p>Safety officer: name, signature, time</p>
      </div>
      <p className="day-note">
        Limits: ACGIH for each kind of work, ISO 7933 for body heat, and the law of the country. This sheet shows what the board
        signalled and what the meter read. It does not show what anyone did.
      </p>
    </div>
  );
}

interface Props {
  days: SheetDay[];
  about: SheetAbout;
  entries: Entry[];
  past: PastReading[];
  /** The board's day, and the time there. */
  today: string;
  minute: number;
  /** From a replay: shown as an example, with nothing to fill in. */
  example: boolean;
  onPeople: (date: string, people: string) => void;
  onAbout: (about: Partial<SheetAbout>) => void;
  onClose: () => void;
}

/** The daily heat sheets of a site, to fill in and print. */
export function HeatSheet({ days, about, entries, past, today, minute, example, onPeople, onAbout, onClose }: Props) {
  const [date, setDate] = useState(days[days.length - 1].date);
  const day = days.find((d) => d.date === date) ?? days[days.length - 1];
  const page = (
    <DayPage
      day={day} about={about} entries={entries} past={past} example={example}
      minute={!example && day.date === today && minute < day.end_min ? minute : null}
    />
  );
  const field = (label: string, value: string, change: (text: string) => void, hint?: string) => (
    <Field label={label}>
      <input className={CONTROL} value={value} maxLength={60} placeholder={hint} onChange={(e) => change(e.target.value)} />
    </Field>
  );
  return (
    <Drawer title="Daily heat sheet" done="Close" onClose={onClose} wide>
      <div className="mx-auto max-w-[840px]">
        <p className="max-w-[70ch]">
          {example
            ? "What the board would have filled in on that day. On a working day the page also has your meter readings, the time when everyone had stopped, and every gap."
            : "One page a day for the site’s safety file. It fills itself in while the board is open. It stays in this browser for 31 days, so print it or save it as a PDF when the shift ends."}
        </p>
        {!example && (
          <div className="mt-5 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {field("Client and contract no.", about.client, (client) => onAbout({ client }))}
            {field("Heat meter, model and serial no.", about.meter, (meter) => onAbout({ meter }))}
            {field("Calibrated until", about.calibrated, (calibrated) => onAbout({ calibrated }))}
            {field("People outdoors, a number only", day.people, (people) => onPeople(day.date, people))}
          </div>
        )}
        <div className="my-5 flex flex-wrap items-end gap-3">
          {days.length > 1 && (
            <label className="w-44">
              <span className="mb-1 block text-xs text-mid">Day</span>
              <select className={CONTROL} value={day.date} onChange={(e) => setDate(e.target.value)}>
                {[...days].reverse().map((d) => <option key={d.date} value={d.date}>{dayLabel(d.date)}</option>)}
              </select>
            </label>
          )}
          <button
            type="button" className="btn btn-main"
            onClick={() => printOnly("day", `Heat sheet ${day.date} ${day.site}`)}
          >
            Print or save as PDF
          </button>
        </div>
        <div className="day-paper" tabIndex={0} role="region" aria-label="The sheet">{page}</div>
      </div>
      {createPortal(<div className="print-day" aria-hidden="true">{page}</div>, document.body)}
    </Drawer>
  );
}
