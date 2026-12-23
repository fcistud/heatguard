import { useMemo, useState } from "react";
import type { Country, SiteCheckResponse } from "../../types";
import { api, ApiError } from "../../api";
import type { SiteForm } from "../../lib/question";
import { formProblem, shiftQuestion, usualBlocks } from "../../lib/question";
import { shareLink } from "../../lib/view";
import { squeezed } from "../../lib/plan";
import { dayLabel, hours, longDate, monthLabel, span, spans } from "../../lib/time";
import { useAnswer } from "../../lib/useAnswer";
import { BUTTON, Field, NumberInput } from "../ui/Field";
import { Ladder } from "../ui/Ladder";
import { Notice } from "../ui/Notice";
import { Stat } from "../ui/Stat";
import { Table } from "../ui/Table";
import { WeatherNote } from "../ui/WeatherNote";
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 print:break-inside-avoid print:rounded-none print:border-0 print:px-0 print:py-3">
      <h2 className="mb-3 text-base font-semibold text-slate-900 dark:text-slate-50">{title}</h2>
      {children}
    </section>
  );
}

function Months({ check }: { check: SiteCheckResponse }) {
  const whole = check.per_worker.scheduled_h / check.period.days;
  const bar = (value: number, plan: boolean) => (
    <span className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className="hidden h-2.5 w-28 shrink-0 overflow-hidden rounded-r sm:block print:block print:w-16"
        style={{ background: `var(--viz-${plan ? "plan" : "usual"}-track)` }}
      >
        <span
          className="block h-full rounded-r"
          style={{
            width: `${Math.min(100, (value / whole) * 100)}%`,
            background: `var(--viz-${plan ? "plan" : "usual"})`,
          }}
        />
      </span>
      <span className="whitespace-nowrap tabular-nums">{value} h</span>
    </span>
  );
  return (
    <div className="viz">
      <Table
        caption="Month by month"
        head={["Month", "Shift that fits", "Your shift", "Moved", "Past limits"]}
        numeric={[4]}
        wideOnly={[4]}
        rows={check.months.map((m) => ({
          key: m.month,
          cells: [
            <span className="font-medium">{monthLabel(m.month)}</span>,
            m.blocks.length
              ? m.blocks.map((b) => (
                  <span key={b.start_min} className="mr-3 inline-block whitespace-nowrap tabular-nums">
                    {span(b)}
                  </span>
                ))
              : "None worthwhile",
            bar(m.usual_inside_h, false),
            bar(m.plan_inside_h, true),
            `${m.over_h} h`,
          ],
        }))}
      />
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        Average hours of work inside heat limits, per person per day: at today's times, and with the
        shift moved. Past limits: today's shift if nobody rests.
      </p>
    </div>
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
  return (
    <>
      <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-200">
        {w.banned_h > 0 && (
          <li>
            <strong>If your site stops only when the law says so:</strong> it lost {hours(w.banned_h)}{" "}
            per person{priced && `, or about ${money(w.banned_h)} for ${crew} people`}. The best shift inside
            your limits would have lost {hours(w.banned_moved_h)}.
            {w.banned_night_h < w.banned_moved_h &&
              ` With night work until 04:00, that falls to ${hours(w.banned_night_h)}.`}
          </li>
        )}
        <li>
          <strong>If your crew already rests when it should:</strong> moving the shift gives back{" "}
          {hours(w.recovered_h)} of work per person over the season
          {priced && `, worth about ${money(w.recovered_h)} for ${crew} people`}.
        </li>
        <li>
          <strong>If your crew works through the heat today:</strong> keeping to limits would cost{" "}
          {hours(lostNow)} per person at today's times, and {hours(lostPlan)} with the shift moved
          {priced && `. That is ${money(lostNow)} against ${money(lostPlan)} for ${crew} people`}.
        </li>
      </ul>
      <p className="mt-3 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
        This uses the weather as it turned out. A plan made from a forecast gains less by moving the
        shift: about 80% as much in our test on past forecasts, with a heat meter on site.
      </p>
      <Field
        label={`Cost of one worker-hour${CURRENCY[check.site.country] && ` (${CURRENCY[check.site.country]})`}`}
        hint="Wages, housing, transport and overheads. Stays in this browser."
        className="mt-4 max-w-xs print:hidden"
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

function lead(check: SiteCheckResponse): string {
  const { days_over: over, period, first_day_over: first, ban_season_start: ban } = check;
  const summer = `summer ${period.start.slice(0, 4)}`;
  if (over === 0) return `Your usual shift stayed inside heat limits all ${summer}.`;
  const start = over === period.days
    ? `Your usual shift went past heat limits every day in ${summer}.`
    : `Your usual shift went past heat limits on ${over} of ${period.days} days in ${summer}.`;
  return ban && first && first < ban && check.over_h_before_ban_season > 0
    ? `${start} It began before the midday ban did.`
    : start;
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
      <p role="status" className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
        Replaying last summer hour by hour. This takes a few seconds…
      </p>
    );
  }

  const w = check.per_worker;
  const ban = check.ban_season_start;
  const less = squeezed(check.tasks, 0.05 * w.scheduled_h);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareLink("season", form));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className={`space-y-5 transition-opacity print:space-y-0 ${loading ? "opacity-60" : ""}`}>
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 print:border-0 print:p-0 print:pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {check.site.name}, {longDate(check.period.start)} to {longDate(check.period.end)}
          </p>
          <div className="flex gap-2 print:hidden">
            <button type="button" className={BUTTON} onClick={copy}>
              {copied ? "Link copied" : "Copy link"}
            </button>
            <button type="button" className={BUTTON} onClick={() => window.print()}>
              Print or save PDF
            </button>
          </div>
        </div>
        <h1 className="mt-4 max-w-3xl text-balance font-display text-2xl font-bold text-slate-900 sm:mt-1 sm:text-3xl dark:text-slate-50">
          {lead(check)}
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
          Shift checked: {spans(usualBlocks(form))}, {form.tasks.map((t) => `${t.name} ${t.hours} h`).join(", ")}.{" "}
          {check.legal.description}
        </p>
        <div className={`mt-5 grid gap-3 ${ban ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
          <Stat
            label="Past heat limits"
            value={`${w.over_h} h`}
            hint="per person over the season, if nobody took extra rest"
          />
          {ban && (
            <Stat
              label="Before the ban season"
              value={`${check.over_h_before_ban_season} h`}
              hint={`of those, before ${longDate(ban)}`}
            />
          )}
          {w.banned_h > 0 ? (
            <Stat
              label="Stopped by law"
              value={`${w.banned_h} h`}
              hint="of your usual shift, when outdoor work must stop"
            />
          ) : (
            <Stat
              label="Days past limits"
              value={check.days_over}
              hint={`of ${check.period.days}, by an hour or more`}
            />
          )}
        </div>
      </section>

      <Section title="How much work fits inside the limits">
        <div className="max-w-2xl">
          <Ladder
            whole={w.scheduled_h}
            unit="h"
            rungs={[
              { label: "Your shift as it is, with the rests it needs", value: w.usual_inside_h },
              { label: "Same hours, heavy work in the cooler part", value: w.reordered_h },
              { label: "Shift moved to fit each month", value: w.plan_inside_h, accent: true },
            ]}
          />
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            Hours per person over the season, out of {w.scheduled_h.toLocaleString("en-GB")} scheduled.
          </p>
        </div>
        <div className="mt-5">
          <Table
            caption="Hours by task over the season"
            head={["Task", "Wanted", "Your shift", "Moved"]}
            numeric={[1, 2, 3]}
            rows={check.tasks.map((t) => ({
              key: t.name,
              cells: [t.name, `${t.asked_h} h`, `${t.usual_h} h`, `${t.plan_h} h`],
            }))}
          />
          {less.length > 0 && (
            <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
              {less.map((t) => t.name).join(" and ")} would get less time than today, so that harder
              work can use the coolest hours.
            </p>
          )}
        </div>
      </Section>

      <Section title="Month by month">
        <Months check={check} />
      </Section>

      <Section title={`When ${check.heatmap.task.toLowerCase()} fits`}>
        <SeasonHeatmap check={check} />
      </Section>

      <Section title="What the hours are worth">
        <Worth check={check} form={form} onChange={onChange} />
      </Section>

      <Section title="The hottest days">
        <Table
          caption="The hottest days"
          head={["Day", "Peak WBGT", "Past limits", "Your shift", "Moved", ...(ban ? ["Midday ban"] : [])]}
          numeric={[1, 2, 3, 4]}
          wideOnly={[2, 5]}
          rows={check.hot_days.map((d) => ({
            key: d.date,
            cells: [
              <span className="whitespace-nowrap">{dayLabel(d.date)}</span>,
              `${d.peak_wbgt_c.toFixed(1)} °C`, `${d.over_h} h`, `${d.usual_inside_h} h`,
              `${d.plan_inside_h} h`, ...(ban ? [d.ban_applied ? "In force" : "Not in force"] : []),
            ],
          }))}
        />
      </Section>

      <Section title="Does this match your summer?">
        <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700 dark:text-slate-200 print:space-y-4">
          {QUESTIONS.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ol>
      </Section>

      <section className="space-y-2 px-1 text-xs text-slate-500 dark:text-slate-400">
        <p>
          Limits are hourly work and rest times for people used to the heat, in ordinary work clothes,
          with water and shade nearby. The weather is modelled for an area of several kilometres. It
          cannot see radiant heat from plant, still air behind walls, or what your crew really did. A
          site heat meter closes part of that gap.
        </p>
        {check.period.days_without_data > 0 && (
          <p>{check.period.days_without_data} days had no weather and were left out.</p>
        )}
        {w.reclaimable_h > 0 && (
          <p>
            Scenario analysis only: {hours(w.reclaimable_h)} per person inside banned times were within
            these limits. The ban applies, and no shift here uses them.
          </p>
        )}
        <WeatherNote weather={check.weather} />
      </section>
    </div>
  );
}
