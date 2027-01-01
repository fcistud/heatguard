import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api, ApiError } from "../../api";
import type { MeterLogQuestion, MeterLogResponse, Place } from "../../types";
import { fairTest, hoursOf, marksOf, matchRows } from "../../lib/meterMatch";
import type { Way } from "../../lib/meterMatch";
import type { MeterLog, Point, ReadAs } from "../../lib/meterLog";
import { AHEAD, readLog } from "../../lib/meterLog";
import { countryOf, placeProblem, siteQuestion } from "../../lib/question";
import type { SiteForm } from "../../lib/question";
import { csvOf, download } from "../../lib/record";
import { dayRange, hhmm, longDate, shortDate } from "../../lib/time";
import { useAnswer } from "../../lib/useAnswer";
import { SiteFields } from "../plan/SiteFields";
import { BUTTON, CONTROL, Field, NumberInput, Section, Segmented } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { PrintHead } from "../ui/PrintHead";
import { Table } from "../ui/Table";
import { HourGrid } from "./HourGrid";
import { LogInput } from "./LogInput";
import { Scatter } from "./Scatter";

const PLACES: { value: Place; label: string }[] = [
  { value: "sun", label: "In the sun" },
  { value: "sun_calm", label: "In the sun, little wind" },
  { value: "shade", label: "In shade" },
];
const WAYS: { value: Way; label: string }[] = [
  { value: "hourly", label: "Readings typed in" },
  { value: "alone", label: "Weather alone" },
];
/** Where Singapore's rules begin to ask for rest every hour, and where Qatar's stop work. */
const stopLine = (country: string) => (country === "SG" ? 32 : 32.1);
const MOST_LISTED = 12;

const signed = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${Math.abs(c).toFixed(1)} °C`;
const many = (n: number, one: string) => `${n.toLocaleString("en-GB")} ${one}${n === 1 ? "" : "s"}`;

type ExampleKey = "doha" | "singapore";
const EXAMPLES: Record<ExampleKey, { label: string; load: () => Promise<{ default: unknown }>; about: ReactNode }> = {
  doha: {
    label: "A weather station in Doha",
    load: () => import("../../examples/meter-doha.json"),
    about: (
      <>
        Doha’s airport through June 2026, held against the 32.1 °C at which Qatar’s rules stop outdoor work. An airport
        has no heat meter. This WBGT is worked out from its measured air, humidity and wind, with the sunshine from our own
        weather model, so a real meter is the harder test.
      </>
    ),
  },
  singapore: {
    label: "A heat meter in Singapore",
    load: () => import("../../examples/meter-singapore.json"),
    about: (
      <>
        A government heat meter on sample days of 2026, held against the 32 °C at which Singapore’s rules ask for rest every
        hour. Of the 17 that saw enough heat for a fair test, it is the middle one by how close the board came. Sun between
        clouds moves the heat within minutes there. The live board also goes by the public meters nearby, which this check
        leaves out.{" "}
        <a className="link" href="https://data.gov.sg/datasets/d_87884af1f85d702d4f74c6af13b4853d/view" target="_blank" rel="noreferrer">
          Readings by NEA
        </a>
        , under the Singapore Open Data Licence.
      </>
    ),
  },
};

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12 min-w-0 print:mt-4 print:break-inside-avoid">
      <h2 className="mb-4 text-2xl print:mb-1.5 print:text-[15px]">{title}</h2>
      {children}
    </section>
  );
}

/** The years of a log: "2025", or "2025 and 2026". */
const yearsOf = ({ first, last }: MeterLog) => [...new Set([first, last].map((p) => p.date.slice(0, 4)))].join(" and ");

/** What was read, to be held against the log itself. */
function whatWasRead({ readings, first, last, highest }: MeterLog): string {
  const when = ({ date, minute }: Point) => `${longDate(date)} at ${hhmm(minute)}`;
  const top = `${highest.c.toFixed(1)} °C`;
  if (readings === 1) return `1 reading, on ${when(first)}: ${top}.`;
  return first.date === last.date
    ? `${many(readings, "reading")} on ${longDate(first.date)}, from ${hhmm(first.minute)} to ${hhmm(last.minute)}. ` +
      `The highest is ${top}, at ${hhmm(highest.minute)}.`
    : `${many(readings, "reading")}, from ${when(first)} to ${when(last)}. The highest is ${top}, on ${when(highest)}.`;
}

/** What we read, and how, where the log could be read in more than one way. */
function Reading({ log, onTurn }: { log: MeterLog; onTurn: (to: ReadAs) => void }) {
  const turn = (label: string, to: ReadAs) => (
    <button key={label} type="button" className="link mr-3" onClick={() => onTurn(to)}>
      {label}
    </button>
  );
  const { noHalves, midnight, moved, undated, column, others } = log;
  return (
    <ul
      aria-label="How the log was read"
      className="mt-3 max-w-[46em] space-y-1 text-sm text-mid print:hidden"
    >
      <li>{whatWasRead(log)}</li>
      {log.order && log.example && (
        <li>
          Dates are read with the {log.order} first: the log begins on {longDate(log.first.date)}.{" "}
          {log.orders.map((order) => turn(`Put the ${order} first`, { order }))}
        </li>
      )}
      {log.guessedYear && <li>The dates have no year. We took {yearsOf(log)}.</li>}
      {log.filledYear && (
        <li>
          Some dates have no year. We took it from the dates around them, so “{log.filledYear.text}” is{" "}
          {longDate(log.filledYear.date)}.
        </li>
      )}
      {noHalves && (
        <li>
          The times do not say AM or PM.{" "}
          {noHalves.asWritten
            ? `They are read as they stand, so ${noHalves.time} is early in the morning. `
            : `Those after noon are read as the afternoon, so ${noHalves.time} is ${noHalves.afternoon}. `}
          {turn(noHalves.asWritten ? "Read those after noon as the afternoon" : "Read them as they stand", {
            asWritten: !noHalves.asWritten,
          })}
        </li>
      )}
      {midnight && (
        <li>
          The log goes on to another day without a new date. We put {midnight.time} on {longDate(midnight.date)}.
        </li>
      )}
      {moved && (
        <li>
          The times were in {moved.zone} and were changed to the site’s time: {moved.from} became {moved.to}.
        </li>
      )}
      {column && others.length > 0 && (
        <li>
          The figures are from the column “{column}”.{" "}
          {others.map(({ at, name }) => turn(`Use “${name}”`, { column: at }))}
        </li>
      )}
      {log.vague !== null && (
        <li>
          {log.vague ? `The heading “${log.vague.slice(0, 60)}” does not say WBGT.` : "No heading says WBGT."}{" "}
          The figures are read as WBGT.
        </li>
      )}
      {log.fahrenheit && <li>Figures in °F were converted to °C.</li>}
      {log.cut && <li>The log is longer than we can compare at once. These are its latest readings.</li>}
      {log.skipped.length > 0 && (
        <li>
          {many(log.skipped.length, "line")} had no reading that we could use, such as “{log.skipped[0].slice(0, 60)}”.
          {undated &&
            (undated.lines === log.skipped.length
              ? ` The date could not be read: “${undated.cell.slice(0, 40)}”.`
              : ` In ${undated.lines} of them the date could not be read, such as “${undated.cell.slice(0, 40)}”.`)}
        </li>
      )}
    </ul>
  );
}

const NUMBER = ["none", "one", "two", "three"];

/** In words, how the board did by our own marks. */
function Verdict({ check }: { check: MeterLogResponse }) {
  const met = (way: Way) => {
    const tested = Object.values(marksOf(check, way)).filter((m) => m !== null);
    const n = tested.filter(Boolean).length;
    if (n < tested.length) return `${NUMBER[n]} of our ${NUMBER[tested.length]} marks`;
    return n === 2 ? "both marks that this log can test" : "all three of our marks";
  };
  const { marks, days, near_hours } = check;
  return (
    <div className="mt-4 max-w-[46em] space-y-2 print:mt-2 print:text-[12px] print:leading-[16px]">
      <p>
        {met("hourly") === met("alone")
          ? `Either way, the board meets ${met("alone")}.`
          : `With the readings typed in, the board meets ${met("hourly")}. From the weather alone it meets ${met("alone")}.`}
      </p>
      {!fairTest(check) && (
        <p>
          This log has {many(days, "day")}, with {many(near_hours, "hour")} within a degree of the line or above it. We call it
          a fair test from {marks.days} days and {marks.near_hours} such hours.
        </p>
      )}
    </div>
  );
}

/** A figure, and in words when it is off our mark. */
function Score({ ok, off, children }: { ok: boolean | null; off: string; children: ReactNode }) {
  return (
    <>
      {children}
      {ok === false && <span className="block text-xs font-normal text-alert print:inline print:pl-1.5 print:text-[11px]">{off}</span>}
    </>
  );
}

function Result({ check, mine, children }: { check: MeterLogResponse; mine: boolean; children?: ReactNode }) {
  const [way, setWay] = useState<Way>("hourly");
  const { alone, hourly, marks, rows, stop_c, stop_hours } = check;
  const meter = mine ? "your meter" : "the meter";
  const line = `${stop_c.toFixed(1)} °C`;
  const share = (n: number) => (stop_hours ? `${Math.round((100 * n) / stop_hours)}%` : "–");
  const met = { alone: marksOf(check, "alone"), hourly: marksOf(check, "hourly") };
  const both = (write: (w: Way) => ReactNode) => [
    write("alone"), <b className="font-semibold">{write("hourly")}</b>,
  ];
  const hours = useMemo(() => hoursOf(check, way), [check, way]);
  const missed = hours.filter((h) => h.call === "missed");
  const [from, to] = [rows[0][0], rows[rows.length - 1][0]].map((at) => at.slice(0, 10));
  return (
    <article>
      <PrintHead title="Meter check" />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 print:text-[13px]">
        <p className="text-mid">
          {check.site.name}, {dayRange(from, to)}, {many(check.readings, "reading")}
        </p>
        <div className="flex flex-wrap gap-2 print:hidden">
          <button type="button" className={BUTTON} onClick={() => download("heatguard-meter-check.csv", csvOf(matchRows(check)))}>
            Download CSV
          </button>
          <button type="button" className={`${BUTTON} btn-main`} onClick={() => window.print()}>
            Print or save PDF
          </button>
        </div>
      </div>
      {children}
      <h1 className={`${mine ? "mt-3" : "mt-8 print:mt-3"} max-w-[22em] text-[30px] leading-[1.1] sm:text-[40px] print:max-w-none print:text-[22px]`}>
        The board was within 1 °C of {meter} in {hourly.within_1c_pct}% of readings
      </h1>
      <p className="mt-4 max-w-[46em] text-[16px] leading-[24px] print:mt-2 print:max-w-none print:text-[12px] print:leading-[16px]">
        That is with each reading typed in as it was taken, and the board then held against the next one. From the weather
        alone it was {alone.within_1c_pct}%.{" "}
        {stop_hours
          ? `The meter reached ${line} in ${many(stop_hours, "hour")}. The board would have missed ${hourly.missed.length} of them, or ${alone.missed.length} without the meter.`
          : `The meter never reached ${line}, so there was no stop to miss.`}
      </p>

      <div className="mt-8 max-w-[820px] print:mt-3 print:max-w-none">
        <Table
          caption="The board against the meter"
          head={[
            "", <>Weather<br className="sm:hidden" /> alone</>, <>Readings<br className="sm:hidden" /> typed in</>,
            <>Our<br className="sm:hidden" /> mark</>,
          ]}
          numeric={[1, 2, 3]}
          rows={[
            {
              key: "average",
              cells: [
                "Average difference",
                ...both((w) => <Score ok={met[w].average} off="too far">{signed(check[w].average_c)}</Score>),
                `±${marks.average_c} °C`,
              ],
            },
            {
              key: "close",
              cells: [
                "Readings within 1\u00a0°C",
                ...both((w) => <Score ok={met[w].close} off="too few">{check[w].within_1c_pct}%</Score>),
                `≥ ${marks.within_1c_pct}%`,
              ],
            },
            {
              key: "missed",
              cells: [
                "Stop hours missed",
                ...both((w) => <Score ok={met[w].missed} off="too many">{share(check[w].missed.length)}</Score>),
                `≤ ${marks.missed_pct}%`,
              ],
            },
            { key: "sooner", cells: ["Extra hours stopped", ...both((w) => check[w].sooner.length), ""] },
          ]}
        />
      </div>
      <Verdict check={check} />

      <Part title="Hour by hour">
        <div className="mb-4 flex flex-wrap print:hidden">
          <Segmented label="What the board goes by" value={way} onChange={setWay} options={WAYS} />
        </div>
        <HourGrid hours={hours} />
      </Part>

      <div className="sheet:grid sheet:grid-cols-[minmax(0,440px)_minmax(0,1fr)] sheet:gap-14 print:grid print:grid-cols-[260px_minmax(0,1fr)] print:gap-10">
        <Part title="Reading by reading">
          <Scatter check={check} way={way} />
        </Part>
        <Part title={missed.length ? `Hours at ${line} that the board missed` : "No stop missed"}>
          {missed.length ? (
            <>
              <Table
                caption="Hours that the board missed"
                head={["Day", "Time", "Meter", "Board"]}
                numeric={[2, 3]}
                rows={missed.slice(0, MOST_LISTED).map((h) => ({
                  key: `${h.date}${h.hour}`,
                  cells: [
                    shortDate(h.date), `${String(h.hour).padStart(2, "0")}:00`, `${h.meter_c.toFixed(1)} °C`,
                    `${h.board_c.toFixed(1)} °C`,
                  ],
                }))}
              />
              {missed.length > MOST_LISTED && (
                <p className="mt-3 text-sm text-mid">And {missed.length - MOST_LISTED} more, in the CSV file.</p>
              )}
            </>
          ) : (
            <p>
              {stop_hours ? `The board was there in every hour that the meter reached ${line}.` : `The meter never reached ${line}.`}
            </p>
          )}
        </Part>
      </div>

      <div className="mt-12 max-w-[46em] space-y-2 border-t border-rule pt-4 text-sm text-mid print:mt-3 print:max-w-none print:space-y-1 print:pt-1.5 print:text-[10px] print:leading-[13px]">
        <p>
          On site the meter comes first. When it is read, the board takes that figure at once, and what is tested here is how
          far the board can be trusted until the next reading. The board acts {check.early_c} °C before its figure gets to the
          line, and that is counted here.
        </p>
        <p>
          The live board also uses the nearest airport’s last report, or Singapore’s public heat meters. Our records of past
          weather do not have those, so they are left out. {check.weather.attribution}.
        </p>
      </div>
    </article>
  );
}

interface Props {
  form: SiteForm;
  onChange: (form: SiteForm) => void;
}

/** A site's own heat-meter log against the live board: how close it came, and which stops it would have missed. */
export function MeterView({ form, onChange }: Props) {
  const country = countryOf(form);
  const [text, setText] = useState<string | null>(null);
  const [readAs, setReadAs] = useState<ReadAs>({});
  const [place, setPlace] = useState<Place>("sun");
  const [line, setLine] = useState<number | null>(null);
  const [example, setExample] = useState<{ key: ExampleKey; check: MeterLogResponse } | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const stop = line ?? stopLine(country);
  const ahead = AHEAD[country];

  const { log, problem } = useMemo((): { log: MeterLog | null; problem: string | null } => {
    if (text === null) return { log: null, problem: null };
    try {
      return { log: readLog(text, { ...readAs, ahead }), problem: null };
    } catch (e) {
      return { log: null, problem: e instanceof Error ? e.message : "That log could not be read." };
    }
  }, [text, readAs, ahead]);
  const turn = (to: ReadAs) => setReadAs((was) => ({ ...was, ...to }));
  const nowhere = placeProblem(form);
  const question: MeterLogQuestion | null =
    log && !nowhere ? { site: siteQuestion(form), place, stop_c: stop, days: log.days } : null;
  const { answer, error, loading, retry } = useAnswer(question, api.meterCheck);

  const open = async (key: ExampleKey) => {
    const check = (await EXAMPLES[key].load()).default as MeterLogResponse;
    setExample({ key, check });
    top.current?.scrollIntoView?.({ block: "start" });
  };
  const read = (pasted: string) => {
    setReadAs({});
    setText(pasted);
  };

  if (example) {
    return (
      <div ref={top} className="scroll-mt-4 pt-6 side:pt-9 print:p-0">
        <Result key={example.key} check={example.check} mine={false}>
          <div className="mt-4 max-w-[60em] border border-rule bg-wash px-4 py-3 print:mt-2 print:max-w-none print:border-0 print:bg-white print:p-0 print:text-[11px] print:leading-[15px]">
            <p>
              <b className="font-semibold">This is an example.</b> {EXAMPLES[example.key].about}
            </p>
            <p className="mt-2 flex flex-wrap gap-x-6 gap-y-1 print:hidden">
              <button type="button" className="link" onClick={() => setExample(null)}>
                Compare your own readings
              </button>
              {(Object.keys(EXAMPLES) as ExampleKey[]).filter((key) => key !== example.key).map((key) => (
                <button key={key} type="button" className="link" onClick={() => void open(key)}>
                  {EXAMPLES[key].label}
                </button>
              ))}
            </p>
          </div>
        </Result>
      </div>
    );
  }

  return (
    <div ref={top} className="scroll-mt-4 side:grid side:grid-cols-[288px_minmax(0,1fr)] side:gap-10 print:block">
      <aside className="pt-6 side:border-r side:border-rule side:py-9 side:pr-8 print:hidden">
        <form onSubmit={(e) => e.preventDefault()} aria-label="Your site and meter">
          <Section title="Where the meter is">
            <SiteFields form={form} onChange={onChange} />
            <Field label="The meter stands">
              <select className={CONTROL} value={place} onChange={(e) => setPlace(e.target.value as Place)}>
                {PLACES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </Field>
          </Section>
          <Section title="Your stop line">
            <Field
              label="WBGT, °C" hint="The reading at which work stops on your site. Qatar’s rules say 32.1 °C."
            >
              <NumberInput value={stop} min={20} max={45} step={0.1} onChange={(n) => setLine(Math.round(n * 10) / 10)} />
            </Field>
          </Section>
        </form>
      </aside>
      <div className="min-w-0 border-t border-rule pt-6 side:border-0 side:pt-9 print:p-0">
        {log && text !== null ? (
          <>
            <button
              type="button" className="link mb-4 print:hidden"
              onClick={() => setText(null)}
            >
              Compare other readings
            </button>
            {nowhere ? (
              <Notice>{nowhere}</Notice>
            ) : error ? (
              <Notice tone="warn" action={{ label: "Try again", onClick: retry }}>
                {error instanceof ApiError && error.kind === "network"
                  ? "The server is not reachable. Check your connection."
                  : error.message}
              </Notice>
            ) : !answer ? (
              <p role="status" className="text-mid">
                Fetching the weather for {dayRange(log.first.date, log.last.date)}, and holding{" "}
                {many(log.readings, "reading")} against the board. This takes a few seconds…
              </p>
            ) : (
              <div className={loading ? "opacity-50" : ""}>
                <Result check={answer} mine>
                  <Reading log={log} onTurn={turn} />
                </Result>
              </div>
            )}
            {(nowhere || error || !answer) && <Reading log={log} onTurn={turn} />}
          </>
        ) : (
          <>
            <h1 className="max-w-[22em] text-[30px] leading-[1.1] sm:text-[40px]">Check the board against your heat meter</h1>
            <p className="mb-8 mt-4 max-w-[46em] text-[16px] leading-[24px]">
              Put in the readings that your site has taken. You will see how close the live board would have come, and every
              hour that your meter called a stop and the board did not. Nothing you put in is stored.
            </p>
            <LogInput onRead={read} problem={problem} />
            <div className="mt-10 max-w-[46em] border-t border-rule pt-5">
              <h2 className="text-base font-semibold">No readings to hand?</h2>
              <p className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
                {(Object.keys(EXAMPLES) as ExampleKey[]).map((key) => (
                  <button key={key} type="button" className="link" onClick={() => void open(key)}>
                    {EXAMPLES[key].label}
                  </button>
                ))}
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
