import { useEffect, useMemo, useState } from "react";
import type { PlanDay, PlanResponse } from "../../types";
import { api, ApiError } from "../../api";
import type { SiteForm } from "../../lib/question";
import { breaksTooLittle, formProblem, planQuestion } from "../../lib/question";
import {
  STATUS_TEXT, applyLever, averages, cycle, firstOpenDay, headline, leverText, squeezed, stretches,
} from "../../lib/plan";
import { dayLabel, hhmm, hours, span, spans } from "../../lib/time";
import { useAnswer } from "../../lib/useAnswer";
import { BUTTON, Segmented } from "../ui/Field";
import { Ladder } from "../ui/Ladder";
import { Notice } from "../ui/Notice";
import { Table } from "../ui/Table";
import { WeatherNote } from "../ui/WeatherNote";
import { CrewCard } from "./CrewCard";
import { DayChart } from "./DayChart";
import { MeterChecks } from "./MeterChecks";

type When = "forecast" | "replay";

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <h2 className="mb-3 text-base font-semibold text-slate-900 dark:text-slate-50">{title}</h2>
      {children}
    </section>
  );
}

/** What the plan is worth, split into the free part and the part that moves the shift. */
function Gain({ plan }: { plan: PlanResponse }) {
  const a = averages(plan.days);
  return (
    <>
      <Ladder
        whole={a.scheduled}
        unit="h"
        rungs={[
          { label: "Your shift as it is", value: a.usual },
          { label: "Same hours, heavy work in the cooler part", value: a.reordered },
          { label: "This plan", value: a.plan, accent: true },
        ]}
      />
      <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
        Hours of work inside heat limits, per person per day, out of {hours(a.scheduled)} scheduled.
        {a.over > 0 &&
          ` If nobody took the rests, ${hours(a.over)} of today's shift would be past those limits.`}
      </p>
      {a.banned > 0 && (
        <p className="mt-2 text-sm font-medium text-slate-900 dark:text-slate-50">
          The law stops outdoor work for {hours(a.banned)} a day of your usual shift. The plan uses
          other hours.
        </p>
      )}
    </>
  );
}

function Levers({
  plan, form, onApply,
}: { plan: PlanResponse; form: SiteForm; onApply: (form: SiteForm) => void }) {
  if (!plan.levers.length) return null;
  return (
    <Panel title="What would add more hours">
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {plan.levers.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5 first:pt-0 last:pb-0">
            <span className="min-w-0 flex-1 text-sm text-slate-700 dark:text-slate-200">
              {leverText(l.id, l.limits)}
            </span>
            <span className="text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-50">
              +{l.gain_h} h a day
            </span>
            <button
              type="button"
              className={BUTTON}
              onClick={() => onApply(applyLever(form, l.id, l.limits))}
            >
              Try it
            </button>
          </li>
        ))}
      </ul>
      {plan.levers.some((l) => l.id === "night_work") && (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          Night work brings its own risks: lighting, sleep and transport. Check permits and noise
          rules before you use it.
        </p>
      )}
    </Panel>
  );
}

function Timetable({ day }: { day: PlanDay }) {
  const arrivals = day.new_arrivals != null && !day.new_arrivals.as_crew;
  return (
    <Table
      caption="Timetable"
      head={["Time", "Task", "Each hour", ...(arrivals ? ["New arrivals"] : []), "Heat (WBGT)"]}
      numeric={[arrivals ? 4 : 3]}
      wideOnly={[arrivals ? 4 : 3]}
      rows={stretches(day.slots).map((s) => ({
        key: String(s.start_min),
        cells: [
          <span className="whitespace-nowrap font-medium tabular-nums">{span(s)}</span>,
          s.slot.dark ? `${s.slot.task} (in the dark)` : s.slot.task,
          s.slot.held_back ? (
            <>
              {cycle(s.slot.work_min)}
              <span className="block text-xs text-slate-500 dark:text-slate-400">
                More rest than the hour alone needs: strain builds up over a shift
              </span>
            </>
          ) : (
            cycle(s.slot.work_min)
          ),
          ...(arrivals
            ? [s.slot.new_arrival_min > 0 ? `${s.slot.new_arrival_min} min work` : "Out of the heat"]
            : []),
          `up to ${s.hottest.toFixed(1)} °C`,
        ],
      }))}
    />
  );
}

function newArrivalsLine({ task, as_crew, blocks }: NonNullable<PlanDay["new_arrivals"]>): string {
  if (as_crew) return "the same plan as the crew. It is cool enough for people who aren't used to the heat.";
  if (!blocks.length) return "no work in the heat on this day. It is too hot for them, or they start later.";
  return `${task} only, ${spans(blocks)}. Work is short on purpose while their bodies adapt.`;
}

function ByTask({ day }: { day: PlanDay }) {
  const lost = day.tasks.filter((t) => t.plan_h < 0.25);
  const less = squeezed(day.tasks, 0.5).filter((t) => !lost.includes(t));
  return (
    <>
      <Table
        caption="Hours by task"
        head={["Task", "Wanted", "Your shift", "Plan"]}
        numeric={[1, 2, 3]}
        rows={day.tasks.map((t) => ({
          key: t.name,
          cells: [t.name, `${t.asked_h} h`, `${t.usual_h} h`, `${t.plan_h} h`],
        }))}
      />
      {lost.length > 0 && (
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          No room inside limits for {lost.map((t) => t.name).join(" or ")}. Move it to shade, indoors
          with cooling, or a cooler week.
        </p>
      )}
      {less.length > 0 && (
        <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">
          {less.map((t) => t.name).join(" and ")} {less.length > 1 ? "get" : "gets"} less time than
          today, so that the harder work can use the coolest hours. To change that, tick "Put this
          first" on the task.
        </p>
      )}
    </>
  );
}

function DayDetail({ plan, day, offset }: { plan: PlanResponse; day: PlanDay; offset: number }) {
  if (day.status === "no_data") {
    return <Notice>There is no weather for {dayLabel(day.date)}, so there is no plan.</Notice>;
  }
  return (
    <div className="space-y-6">
      {day.status === "too_hot" && (
        <Notice tone="warn">
          Even the best two hours of {dayLabel(day.date)} would be mostly rest. Move this work
          indoors, under shade, or to another day.
        </Notice>
      )}
      <DayChart day={day} />
      {day.slots.length > 0 && (
        <>
          <Timetable day={day} />
          <MeterChecks day={day} site={plan.site.name} offset={offset} />
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-slate-50">
              Work inside limits, by task
            </h3>
            <ByTask day={day} />
          </div>
          <ul className="space-y-1 text-sm text-slate-700 dark:text-slate-200">
            <li>
              Water: about {day.strain.water_ml_per_20_min} ml every 20 minutes for each person.
              They will sweat about {day.strain.sweat_l} litres.
            </li>
            {day.strain.sweat_limit_min != null && (
              <li>
                Sweat loss reaches its safe limit around {hhmm(day.strain.sweat_limit_min)}. Meals
                and salts matter as much as water that day.
              </li>
            )}
            {day.new_arrivals && <li>New arrivals: {newArrivalsLine(day.new_arrivals)}</li>}
          </ul>
        </>
      )}
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-slate-50">
          Card for the crew
        </h3>
        <CrewCard day={day} languages={plan.languages} />
      </div>
      {day.reclaimable_h > 0 && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Scenario analysis only: {hours(day.reclaimable_h)} inside the ban were within heat limits.
          The ban applies, and the plan keeps to it.
        </p>
      )}
    </div>
  );
}

interface Props {
  form: SiteForm;
  onChange: (form: SiteForm) => void;
}

/** When to work, on what, with how much rest: for the coming days or last summer's worst. */
export function PlanView({ form, onChange }: Props) {
  const [when, setWhen] = useState<When>("forecast");
  const [picked, setPicked] = useState<number | null>(null);
  const problem = formProblem(form);
  const question = useMemo(() => planQuestion(form, when === "replay"), [form, when]);
  const { answer, error, loading, retry } = useAnswer(problem ? null : question, api.plan);

  useEffect(() => setPicked(null), [answer]);

  const index = answer ? Math.min(picked ?? firstOpenDay(answer), answer.days.length - 1) : 0;
  const day = answer?.days[index];
  const quiet = answer?.weather.source !== "archive" &&
    answer?.days.length && answer.days.every((d) => d.status === "as_usual");

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label="Which days"
          value={when}
          onChange={setWhen}
          options={[
            { value: "forecast", label: "Next days" },
            { value: "replay", label: "Last summer's hottest" },
          ]}
        />
        {loading && answer && (
          <span role="status" className="text-sm text-slate-500 dark:text-slate-400">
            Updating…
          </span>
        )}
      </div>

      {error && (
        <Notice tone="warn" action={{ label: "Try again", onClick: retry }}>
          {error instanceof ApiError && error.kind === "network"
            ? "The planner is not reachable. Check your connection."
            : error.message}
        </Notice>
      )}
      {!answer && !error && !problem && (
        <p role="status" className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
          Working out the plan…
        </p>
      )}
      {!answer && problem && (
        <Notice>Finish the form to see a plan.</Notice>
      )}

      {answer && day && (
        <div className={`space-y-5 transition-opacity ${loading ? "opacity-60" : ""}`}>
          <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {answer.site.name}, {dayLabel(answer.days[0].date)} to{" "}
              {dayLabel(answer.days[answer.days.length - 1].date)}
            </p>
            <h1 className="mt-1 text-balance font-display text-2xl font-bold text-slate-900 sm:text-3xl dark:text-slate-50">
              {headline(answer, form)}
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
              {answer.legal.description}
              {answer.site.country === "ZZ" && answer.local_time &&
                ` Times are local: it was ${answer.local_time.slice(11)} at the site when we made this plan.`}
            </p>
            {breaksTooLittle(form) && (
              <p className="mt-2 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
                Our Gulf plans keep each stretch to about five hours, with at least an hour's break between.
                Your usual shift doesn't, so it changes even on a mild day.
              </p>
            )}
            <div className="mt-5 max-w-2xl">
              <Gain plan={answer} />
            </div>
            {quiet && (
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
                These days are mild.{" "}
                <button type="button" className="font-medium underline" onClick={() => setWhen("replay")}>
                  See last summer's hottest days
                </button>{" "}
                to test the planner.
              </p>
            )}
            <div className="mt-4">
              <WeatherNote weather={answer.weather} />
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div role="group" aria-label="Day" className="mb-5 flex gap-2 overflow-x-auto pb-1">
              {answer.days.map((d, i) => (
                <button
                  key={d.date}
                  type="button"
                  aria-pressed={i === index}
                  onClick={() => setPicked(i)}
                  className={`shrink-0 rounded-xl border px-3 py-2 text-left transition ${
                    i === index
                      ? "border-slate-900 bg-slate-900 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900"
                      : "border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  }`}
                >
                  <span className="block text-sm font-semibold">{dayLabel(d.date)}</span>
                  <span className="block text-xs opacity-80">
                    {STATUS_TEXT[d.status]}
                    {d.blocks.length > 0 && `, ${d.inside_h} h`}
                  </span>
                </button>
              ))}
            </div>
            <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-slate-50">
              {dayLabel(day.date)}
              {day.blocks.length > 0 && `: ${spans(day.blocks)}`}
            </h2>
            <DayDetail plan={answer} day={day} offset={form.meterOffset} />
          </section>

          <Levers plan={answer} form={form} onApply={onChange} />
        </div>
      )}
    </div>
  );
}
