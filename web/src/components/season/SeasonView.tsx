import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { Country, SiteCheckResponse } from "../../types";
import { api, ApiError } from "../../api";
import type { SiteForm } from "../../lib/question";
import { CITIES, formProblem, shiftQuestion, usualBlocks } from "../../lib/question";
import { shareLink } from "../../lib/view";
import { squeezed } from "../../lib/plan";
import { dayLabel, dayRange, daysBetween, hours, monthLabel, perDay, shortDate, span, spans } from "../../lib/time";
import { useAnswer } from "../../lib/useAnswer";
import { Compare } from "../ui/Compare";
import { BUTTON, Field, NumberInput } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { PrintHead } from "../ui/PrintHead";
import { Table } from "../ui/Table";
import { WeatherNote } from "../ui/WeatherNote";
import { HeatField } from "./HeatField";
import { SeasonHeatmap } from "./SeasonHeatmap";

const CURRENCY: Record<Country, string> = {
  AE: "AED", SA: "SAR", QA: "QAR", KW: "KWD", OM: "OMR", BH: "BHD", SG: "SGD", ZZ: "",
};

const QUESTIONS = [
  "On which of these days did work slow down or stop?",
  "How many sick calls or first-aid visits came in those weeks, and how many were new arrivals?",
  "What did a slow week do to the programme, and who paid for it?",
  "Who decides the start time, and what would stop you moving it?",
];

const thousands = (n: number) => n.toLocaleString("en-GB");
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-12 print:mt-5 print:break-inside-avoid">
      <h2 className="text-2xl print:text-[17px]">{title}</h2>
      {note && <p className="mt-2 max-w-[46em] text-mid print:mt-1 print:text-[12px] print:leading-[16px]">{note}</p>}
      <div className="mt-4 print:mt-2">{children}</div>
    </section>
  );
}

function Months({ check }: { check: SiteCheckResponse }) {
  const law = check.per_worker.banned_h > 0;
  return (
    <Table
      caption="Month by month"
      head={["Month", "Shift that fits", "Usual", "Moved", "Past limits", ...(law ? ["Stopped by law"] : [])]}
      numeric={[2, 3, 4, 5]}
      wideOnly={[4, 5]}
      rows={check.months.map((m) => ({
        key: m.month,
        cells: [
          monthLabel(m.month),
          m.blocks.length
            ? m.blocks.map((b) => (
                <span key={b.start_min} className="mr-4 inline-block whitespace-nowrap">
                  {span(b)}
                </span>
              ))
            : "None worthwhile",
          perDay(m.usual_inside_h),
          <b className="font-semibold">{perDay(m.plan_inside_h)}</b>,
          perDay(m.over_h),
          ...(law ? [perDay(m.banned_h)] : []),
        ],
      }))}
    />
  );
}

/** What the hours are worth, both for sites that rest today and for sites that work through. */
function Worth({
  check, form, onChange,
}: { check: SiteCheckResponse; form: SiteForm; onChange: (form: SiteForm) => void }) {
  const w = check.per_worker;
  const crew = check.crew_size;
  const lostNow = w.scheduled_h - w.banned_h - w.usual_inside_h;
  const lostPlan = Math.max(0, w.scheduled_h - w.banned_h - w.plan_inside_h);
  const money = (h: number) =>
    `${CURRENCY[check.site.country]} ${Math.round(h * crew * form.hourCost).toLocaleString("en-GB")}`.trim();
  const priced = form.hourCost > 0;
  const cost = `Cost of one worker-hour${CURRENCY[check.site.country] && `, ${CURRENCY[check.site.country]}`}`;
  return (
    <>
      <ul className="max-w-[52em] divide-y divide-rule border-y border-rule print:max-w-none print:text-[12px] print:leading-[16px]">
        {w.banned_h > 0 && (
          <li className="py-3 print:py-1.5">
            <b className="font-semibold">If the site stops only when the law says so,</b> it lost {hours(w.banned_h)} per
            person{priced && `, or about ${money(w.banned_h)} for ${crew} people`}. The best shift inside your limits
            would have lost {hours(w.banned_moved_h)}.
            {w.banned_night_h < w.banned_moved_h &&
              ` With night work until 04:00, that falls to ${hours(w.banned_night_h)}.`}
          </li>
        )}
        <li className="py-3 print:py-1.5">
          <b className="font-semibold">If the crew already rests when it should,</b> moving the shift gives back{" "}
          {hours(w.recovered_h)} of work per person over the season
          {priced && `, worth about ${money(w.recovered_h)} for ${crew} people`}.
        </li>
        <li className="py-3 print:py-1.5">
          <b className="font-semibold">If the crew works through the heat today,</b> keeping to limits would cost{" "}
          {hours(lostNow)} per person at today’s times, and {hours(lostPlan)} with the shift moved
          {priced && `. That is ${money(lostNow)} against ${money(lostPlan)} for ${crew} people`}.
        </li>
      </ul>
      <p className="mt-4 max-w-[46em] text-sm text-mid print:mt-2 print:max-w-none print:text-[11px] print:leading-[15px]">
        This uses the weather as it turned out. A plan made from a forecast gains less by moving the shift: about 80% as
        much in our test on past forecasts, with a heat meter on site.
      </p>
      <Field
        label={cost}
        hint="Wages, housing, transport and overheads. It stays in this browser."
        className="mt-4 max-w-[300px] print:hidden"
      >
        <NumberInput
          value={form.hourCost}
          min={0}
          max={10000}
          step={0.5}
          onChange={(hourCost) => onChange({ ...form, hourCost })}
        />
      </Field>
    </>
  );
}

function finding(check: SiteCheckResponse): string {
  const { days_over: over, period } = check;
  const summer = `summer ${period.start.slice(0, 4)}`;
  if (over === 0) return `The usual shift stayed inside heat limits all ${summer}`;
  return over === period.days
    ? `The usual shift went past heat limits every day in ${summer}`
    : `The usual shift went past heat limits on ${over} of ${period.days} days in ${summer}`;
}

/** The hours behind the finding, in two or three sentences. */
function Detail({ check }: { check: SiteCheckResponse }) {
  const w = check.per_worker;
  const { first_day_over: first, ban_season_start: ban } = check;
  if (check.days_over === 0) {
    return (
      <p>
        {thousands(w.usual_inside_h)} of {thousands(w.scheduled_h)} scheduled hours fitted inside limits with ordinary
        breaks.
      </p>
    );
  }
  const early = ban && first && first < ban && check.over_h_before_ban_season > 0;
  return (
    <p>
      Of {thousands(w.scheduled_h)} scheduled hours per person, {thousands(w.over_h)} were past the limits if nobody took
      extra rest.
      {early &&
        ` ${thousands(check.over_h_before_ban_season)} of those came before the midday ban season. The first was on ` +
        `${shortDate(first)}, ${days(daysBetween(first, ban))} before the ban began.`}
      {w.banned_h > 0 && ` The law stopped outdoor work for ${hours(w.banned_h)} of the usual shift.`}
    </p>
  );
}

interface Props {
  form: SiteForm;
  onChange: (form: SiteForm) => void;
}

/** Last summer at this site, as a report to print and leave behind. */
export function SeasonView({ form, onChange }: Props) {
  const [copied, setCopied] = useState(false);
  const problem = formProblem(form);
  const question = useMemo(() => shiftQuestion(form), [form]);
  const { answer: check, error, loading, retry } = useAnswer(problem ? null : question, api.siteCheck);

  if (!check) {
    if (error) {
      return (
        <Notice tone="warn" action={{ label: "Try again", onClick: retry }}>
          {error instanceof ApiError && error.kind === "network"
            ? "The planner is not reachable. Check your connection."
            : error.message}
        </Notice>
      );
    }
    if (problem) return <Notice>Finish the form to see last summer.</Notice>;
    return (
      <p role="status" className="text-mid">
        Replaying last summer hour by hour. This takes a few seconds…
      </p>
    );
  }

  const w = check.per_worker;
  const ban = check.ban_season_start;
  const less = squeezed(check.tasks, 0.05 * w.scheduled_h);
  const usual = usualBlocks(form);
  const city = CITIES.find((c) => c.key === form.key)?.name;
  const place = city && city !== check.site.name ? `${check.site.name}, ${city}` : check.site.name;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareLink("season", form));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <article className={loading ? "opacity-50" : ""}>
      <PrintHead title="Season report" />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 print:text-[13px]">
        <p className="text-mid">
          {place}, {dayRange(check.period.start, check.period.end)}
          {loading && <span role="status"> (updating)</span>}
        </p>
        <div className="flex gap-2 print:hidden">
          <button type="button" className={BUTTON} onClick={copy}>
            {copied ? "Link copied" : "Copy link"}
          </button>
          <button type="button" className={`${BUTTON} btn-main`} onClick={() => window.print()}>
            Print or save PDF
          </button>
        </div>
      </div>
      <h1 className="mt-3 max-w-[22em] text-[30px] leading-[1.1] sm:text-[40px] print:text-[26px]">{finding(check)}</h1>
      <div className="mt-4 max-w-[46em] space-y-2 text-[16px] leading-[24px] print:text-[13px] print:leading-[18px]">
        <Detail check={check} />
        <p className="text-mid">
          Shift checked: {spans(usual)}, with {form.tasks.map((t) => `${t.name.toLowerCase()} ${t.hours}\u00a0h`).join(", ")}.{" "}
          {check.legal.description}
        </p>
      </div>

      <div className="mt-9 print:mt-4">
        <HeatField check={check} usual={usual} />
      </div>

      <Section
        title="Hours inside limits"
        note={`Per person over the season, out of ${thousands(w.scheduled_h)} scheduled.`}
      >
        <Compare
          caption="Hours inside heat limits over the season"
          write={(h) => `${thousands(h)} h`}
          whole={w.scheduled_h}
          options={[
            { key: "usual", label: `Usual shift, ${spans(usual)}, with the rests it needs`, value: w.usual_inside_h },
            { key: "reordered", label: "Usual shift, heavy work in its coolest hours", value: w.reordered_h },
            { key: "plan", label: "Shift moved to fit each month", value: w.plan_inside_h, plan: true },
          ]}
        />
      </Section>

      <Section
        title="Month by month"
        note="Average hours inside limits, per person per day, at the usual times and with the shift moved. Past limits is the usual shift if nobody rests."
      >
        <Months check={check} />
      </Section>

      <Section title={`When ${check.heatmap.task.toLowerCase()} fits`}>
        <SeasonHeatmap check={check} />
      </Section>

      <Section title="Hours by task">
        <div className="max-w-[640px] print:max-w-none">
        <Table
          caption="Hours by task over the season"
          head={["Task", "Wanted", "Usual", "Moved"]}
          numeric={[1, 2, 3]}
          rows={check.tasks.map((t) => ({
            key: t.name,
            cells: [
              t.name, `${t.asked_h} h`, `${t.usual_h} h`, <b className="font-semibold">{t.plan_h} h</b>,
            ],
          }))}
        />
        </div>
        {less.length > 0 && (
          <p className="mt-3 max-w-[46em] text-sm text-mid print:mt-2 print:max-w-none print:text-[11px] print:leading-[15px]">
            {less.map((t) => t.name).join(" and ")} would get less time than today, so that harder work can use the
            coolest hours.
          </p>
        )}
      </Section>

      <Section title="What the hours are worth">
        <Worth check={check} form={form} onChange={onChange} />
      </Section>

      <Section title="The hottest days">
        <Table
          caption="The hottest days"
          head={["Day", "Peak WBGT", "Past limits", "Usual", "Moved", ...(ban ? ["Midday ban"] : [])]}
          numeric={[1, 2, 3, 4]}
          wideOnly={[2, 5]}
          rows={check.hot_days.map((d) => ({
            key: d.date,
            cells: [
              <span className="whitespace-nowrap">{dayLabel(d.date)}</span>,
              `${d.peak_wbgt_c.toFixed(1)} °C`, perDay(d.over_h), perDay(d.usual_inside_h),
              <b className="font-semibold">{perDay(d.plan_inside_h)}</b>,
              ...(ban ? [d.ban_applied ? "In force" : "Not in force"] : []),
            ],
          }))}
        />
      </Section>

      <Section title="Questions for the site">
        <ol className="max-w-[46em] list-decimal space-y-2 pl-5 print:space-y-2.5 print:text-[12px]">
          {QUESTIONS.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ol>
      </Section>

      <section className="mt-12 max-w-[46em] space-y-2 border-t border-rule pt-4 text-sm text-mid print:mt-5 print:max-w-none print:pt-2 print:text-[11px] print:leading-[15px]">
        <p>
          Limits are hourly work and rest times for people used to the heat, in ordinary work clothes, with water and
          shade nearby. The weather is modelled for an area of several kilometres. It cannot see radiant heat from plant,
          still air behind walls, or what the crew really did. A heat meter on site closes part of that gap.{" "}
          <span className="print:hidden">
            If there is a log of last summer’s readings, <a className="link" href="#meter">check the board against it</a>.
          </span>
        </p>
        {check.period.days_without_data > 0 && (
          <p>{check.period.days_without_data} days had no weather and were left out.</p>
        )}
        {w.reclaimable_h > 0 && (
          <p>
            Scenario analysis only: {hours(w.reclaimable_h)} per person inside banned times were within these limits. The
            ban applies, and no shift here uses them.
          </p>
        )}
        <WeatherNote weather={check.weather} />
      </section>
    </article>
  );
}
