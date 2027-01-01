import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { PlanDay, PlanResponse } from "../../types";
import { api, ApiError } from "../../api";
import { hoursOf } from "../../lib/board";
import { remember, scopeOf } from "../../lib/boardMemory";
import { pastReadings } from "../../lib/readings";
import type { SiteForm } from "../../lib/question";
import { breaksTooLittle, CITIES, formProblem, planQuestion, usualBlocks } from "../../lib/question";
import { applyLever, averages, firstOpenDay, headline, leverText, sameBlocks, squeezed } from "../../lib/plan";
import { dayLabel, dayRange, hhmm, hours, longDay, perDay, spans } from "../../lib/time";
import { useAnswer } from "../../lib/useAnswer";
import { Compare } from "../ui/Compare";
import type { Option } from "../ui/Compare";
import { BUTTON, Segmented } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { PrintHead } from "../ui/PrintHead";
import { Table } from "../ui/Table";
import { Times } from "../ui/Times";
import { WeatherNote } from "../ui/WeatherNote";
import { CrewNotice } from "./CrewNotice";
import { DayChart } from "./DayChart";
import { Programme } from "./Programme";
import { MeterGuide, ShiftSheet } from "./ShiftSheet";

type When = "forecast" | "replay";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12 print:mt-7">
      <h2 className="mb-4 text-2xl print:mb-3 print:text-[17px]">
        <Times text={title} />
      </h2>
      {children}
    </section>
  );
}

/** Hands a day's hours to the live board, which signals them on the day. */
function RunOnBoard({ plan, day, form }: { plan: PlanResponse; day: PlanDay; form: SiteForm }) {
  const [done, setDone] = useState(false);
  if (!done) {
    return (
      <button
        type="button" className={BUTTON}
        onClick={() => {
          remember(scopeOf(form), { hours: { date: day.date, tz: plan.tz, today: hoursOf(day.blocks) }, ended: null });
          setDone(true);
        }}
      >
        Run these hours on the live board
      </button>
    );
  }
  return (
    <p role="status">
      The live board will run {spans(day.blocks)} on {longDay(day.date)}.{" "}
      <a className="link font-semibold" href="#live">
        Open the live board
      </a>
    </p>
  );
}

/** Each choice a site has, and the hours it leaves inside limits. */
function Choices({
  plan, form, onApply,
}: { plan: PlanResponse; form: SiteForm; onApply: (form: SiteForm) => void }) {
  const a = averages(plan.days);
  const usual = usualBlocks(form);
  const moved = plan.pattern.length > 0 && !sameBlocks(plan.pattern, usual);
  const options: Option[] = [
    { key: "usual", label: `Usual shift, ${spans(usual)}`, value: a.usual },
    { key: "reordered", label: "Usual shift, heavy work in its coolest hours", value: a.reordered },
    { key: "plan", label: `This plan${moved ? `, ${spans(plan.pattern)}` : ""}`, value: a.plan, plan: true },
    ...plan.levers.map((l) => ({
      key: l.id,
      label: `This plan with ${leverText(l.id, l.limits)}`,
      value: Math.round((a.plan + l.gain_h) * 10) / 10,
      action: (
        <button type="button" className={BUTTON} onClick={() => onApply(applyLever(form, l.id, l.limits))}>
          Try it
        </button>
      ),
    })),
  ];
  return (
    <>
      <Compare
        caption="Hours inside heat limits under each choice"
        write={perDay}
        whole={a.scheduled}
        options={options}
      />
      <p className="mt-3 max-w-[46em] text-sm text-mid print:max-w-none print:text-[11px] print:leading-[15px]">
        Hours of work inside heat limits for each person, averaged over these days, out of {hours(a.scheduled)}{" "}
        scheduled.
        {a.over > 0 && ` If nobody took the rests, ${hours(a.over)} of the usual shift would be past those limits.`}
        {plan.levers.some((l) => l.id === "meter_on_site") &&
          " Without a meter on site, the plan acts half a degree early, because a forecast can be too low."}
        {plan.levers.some((l) => l.id === "night_work") &&
          " Night work brings risks of its own: lighting, sleep and transport. Check permits and noise rules first."}
      </p>
    </>
  );
}

function ByTask({ day }: { day: PlanDay }) {
  const lost = day.tasks.filter((t) => t.plan_h < 0.25);
  const less = squeezed(day.tasks, 0.5).filter((t) => !lost.includes(t));
  return (
    <>
      <Table
        caption="Hours by task"
        head={["Task", "Wanted", "Usual", "Plan"]}
        numeric={[1, 2, 3]}
        rows={day.tasks.map((t) => ({
          key: t.name,
          cells: [
            t.name, perDay(t.asked_h), perDay(t.usual_h), <b className="font-semibold">{perDay(t.plan_h)}</b>,
          ],
        }))}
      />
      {lost.length > 0 && (
        <p className="mt-3 text-sm">
          No room inside limits for {lost.map((t) => t.name).join(" or ")}. Move it to shade, indoors with cooling, or a
          cooler week.
        </p>
      )}
      {less.length > 0 && (
        <p className="mt-3 text-sm">
          {less.map((t) => t.name).join(" and ")} {less.length > 1 ? "get" : "gets"} less time than today, so that harder
          work can use the coolest hours. To change that, tick “Put this first” on the task.
        </p>
      )}
    </>
  );
}

function Day({ plan, day, offset }: { plan: PlanResponse; day: PlanDay; offset: number }) {
  if (day.status === "no_data") {
    return <Notice>There is no weather for {dayLabel(day.date)}, so there is no plan.</Notice>;
  }
  return (
    <>
      {day.status === "too_hot" && (
        <div className="mb-6">
          <Notice tone="warn">
            {day.slots.length
              ? `Only ${hours(day.inside_h)} of ${dayLabel(day.date)} fit inside heat limits, less than a quarter of your usual day.`
              : `Too little of ${dayLabel(day.date)} fits inside heat limits to be worth a shift.`}{" "}
            Move this work indoors with cooling, under shade, or to another day.
          </Notice>
        </div>
      )}
      <DayChart day={day} />
      {day.slots.length > 0 && (
        <div className="mt-8 print:mt-5 print:break-inside-avoid">
          <ShiftSheet day={day} />
        </div>
      )}
      <div className="mt-12 grid gap-x-14 gap-y-10 lg:max-side:grid-cols-2 xl:grid-cols-2 print:mt-6 print:block print:text-[13px] print:leading-[18px]">
        <div className="min-w-0 max-w-[560px] print:hidden">
          <h3 className="mb-3 text-lg">Notice for the crew</h3>
          <CrewNotice day={day} languages={plan.languages} weather={plan.weather} />
        </div>
        <div className="max-w-[560px] space-y-9 print:max-w-none print:space-y-5">
          {day.slots.length > 0 && <MeterGuide day={day} site={plan.site.name} offset={offset} weather={plan.weather} />}
          <div>
            <h3 className="mb-3 text-lg">Hours inside limits, by task</h3>
            <ByTask day={day} />
          </div>
          {day.slots.length > 0 && (
            <div>
              <h3 className="mb-2 text-lg">Water</h3>
              <p>
                About {day.strain.water_ml_per_20_min} ml every 20 minutes for each person. They will sweat about{" "}
                {day.strain.sweat_l} litres over the shift.
              </p>
              {day.strain.sweat_limit_min != null && (
                <p className="mt-2">
                  Sweat loss reaches its safe limit around {hhmm(day.strain.sweat_limit_min)}. Meals and salts matter as
                  much as water that day.
                </p>
              )}
            </div>
          )}
          {day.reclaimable_h > 0 && (
            <p className="text-sm text-mid">
              Scenario analysis only: {hours(day.reclaimable_h)} inside the ban were within heat limits. The ban applies,
              and the plan keeps to it.
            </p>
          )}
        </div>
      </div>
    </>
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
  const question = useMemo(
    () => planQuestion(form, when === "replay", pastReadings(scopeOf(form))), [form, when],
  );
  const { answer, error, loading, retry } = useAnswer(problem ? null : question, api.plan);

  useEffect(() => setPicked(null), [answer]);

  const index = answer ? Math.min(picked ?? firstOpenDay(answer), answer.days.length - 1) : 0;
  const day = answer?.days[index];
  const quiet = answer?.weather.source !== "archive" &&
    !!answer?.days.length && answer.days.every((d) => d.status === "as_usual");
  const a = answer && averages(answer.days);
  const trimmed = answer?.days.some((d) => d.blocks.length > 0 && !sameBlocks(d.blocks, answer.pattern));
  const city = CITIES.find((c) => c.key === form.key)?.name;
  const place = answer && (city && city !== answer.site.name ? `${answer.site.name}, ${city}` : answer.site.name);

  return (
    <div>
      <PrintHead title="Shift plan" />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 print:text-[13px]">
        <p className="text-mid">
          {answer && day
            ? `${place}, ${dayRange(answer.days[0].date, answer.days[answer.days.length - 1].date)}`
            : "Shift plan"}
          {loading && answer && <span role="status"> (updating)</span>}
        </p>
        <Segmented
          label="Which days"
          value={when}
          onChange={setWhen}
          options={[
            { value: "forecast", label: "Next days" },
            { value: "replay", label: "Last summer’s hottest" },
          ]}
        />
      </div>

      {error && (
        <div className="mt-6">
          <Notice tone="warn" action={{ label: "Try again", onClick: retry }}>
            {error instanceof ApiError && error.kind === "network"
              ? "The planner is not reachable. Check your connection."
              : error.message}
          </Notice>
        </div>
      )}
      {!answer && !error && !problem && (
        <p role="status" className="py-10 text-mid">
          Working out the plan…
        </p>
      )}
      {!answer && problem && (
        <div className="mt-6">
          <Notice>Finish the form to see a plan.</Notice>
        </div>
      )}

      {answer && a && day && (
        <div className={loading ? "opacity-50" : ""}>
          <h1 className="mt-3 text-[30px] leading-[1.08] sm:text-[42px] print:text-[26px]">
            <Times text={headline(answer, form)} />
          </h1>
          <div className="mt-4 max-w-[46em] space-y-2 text-[16px] leading-[24px] print:text-[13px] print:leading-[18px]">
            {a.days > 0 && (
              <p>
                {quiet
                  ? "These days are mild: your usual shift stays inside heat limits with normal breaks. "
                  : `${hours(a.plan)} of a person’s day stay inside heat limits, against ${a.usual} at your usual times. ${trimmed ? "Hotter days finish sooner." : ""}`}
                {quiet && (
                  <button type="button" className="link font-semibold" onClick={() => setWhen("replay")}>
                    See last summer’s hottest days
                  </button>
                )}
              </p>
            )}
            <p>
              {answer.legal.description}
              {a.banned > 0 &&
                ` It stops ${hours(a.banned)} a day of your usual shift. The plan uses other hours.`}
              {answer.site.country === "ZZ" && answer.local_time &&
                ` Times are local: it was ${answer.local_time.slice(11)} at the site when we made this plan.`}
            </p>
            {breaksTooLittle(form) && (
              <p>
                Our Gulf plans keep each stretch to about five hours, with at least an hour’s break between. Your usual
                shift does not, so it changes even on a mild day.
              </p>
            )}
          </div>
          <div className="mt-3">
            <WeatherNote weather={answer.weather} />
          </div>

          <div className="mt-9">
            <Programme days={answer.days} usual={usualBlocks(form)} selected={index} onSelect={setPicked} />
          </div>

          <Section title={`${longDay(day.date)}${day.blocks.length ? `, ${spans(day.blocks)}` : ""}`}>
            {answer.weather.source !== "archive" && day.blocks.length > 0 && (
              <div className="mb-6 print:hidden">
                <RunOnBoard key={day.date + form.key} plan={answer} day={day} form={form} />
              </div>
            )}
            <Day plan={answer} day={day} offset={form.meterOffset} />
          </Section>

          <Section title="Hours inside limits, by choice">
            <Choices plan={answer} form={form} onApply={onChange} />
          </Section>
        </div>
      )}
    </div>
  );
}
