import { useState } from "react";
import type { Clothing, Country, Intensity, Place, TaskInput } from "../../types";
import { dateToday, halfHours } from "../../lib/time";
import {
  arrivalDay, CITIES, COUNTRIES, countryOf, defaultLanguages, defaultShift, formProblem, hasMiddayBan,
} from "../../lib/question";
import type { SiteForm } from "../../lib/question";
import { BUTTON, Check, CONTROL, Field, NumberInput, TimeSelect } from "../ui/Field";

const INTENSITY: { value: Intensity; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "moderate", label: "Moderate" },
  { value: "heavy", label: "Heavy" },
  { value: "very_heavy", label: "Very heavy" },
];
const PLACES: { value: Place; label: string }[] = [
  { value: "sun", label: "In the sun" },
  { value: "sun_calm", label: "In the sun, little wind" },
  { value: "shade", label: "In shade" },
  { value: "indoor", label: "Indoors, no cooling" },
];
const MAX_TASKS = 4;
const LANGUAGES = [
  ["ar", "Arabic"], ["bn", "Bengali"], ["zh", "Chinese"], ["hi", "Hindi"], ["ne", "Nepali"], ["ta", "Tamil"], ["ur", "Urdu"],
];
/** Longer than this from start to finish, and there is little time left to sleep. */
const LONG_DAY = 720;
const FIRST_DAYS = ["Tomorrow", "Today", "Yesterday", ...Array.from({ length: 12 }, (_, i) => `${i + 2} days ago`)];

/** Their day in the heat goes with the date it was given on: it moves on by itself from there. */
const arrivedOn = (newArrivalDay: number) => ({ newArrivalDay, newArrivalAsOf: dateToday() });

const STARTS = halfHours(0, 1410);
const ENDS = halfHours(60, 1800);
const ANY = halfHours(0, 1800);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="border-t border-rule py-5 first:border-t-0 first:pt-0 last:pb-0">
      <legend className="float-left mb-3 w-full font-semibold">{title}</legend>
      <div className="clear-both space-y-3">{children}</div>
    </fieldset>
  );
}

const Pair = ({ children }: { children: React.ReactNode }) => <div className="grid grid-cols-2 gap-3">{children}</div>;

/** A choice inside a task: plain text with an arrow, so that the task names stay readable. */
function Quiet<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return (
    <select className="quiet" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

interface Props {
  form: SiteForm;
  onChange: (form: SiteForm) => void;
}

/** Everything the planner needs from a site. Nothing here is stored on a server. */
export function SiteFormPanel({ form, onChange }: Props) {
  const [locating, setLocating] = useState<string | null>(null);
  const set = (change: Partial<SiteForm>) => onChange({ ...form, ...change });
  const setTask = (i: number, change: Partial<TaskInput>) =>
    set({ tasks: form.tasks.map((t, j) => (j === i ? { ...t, ...change } : t)) });
  const problem = formProblem(form);
  const country = countryOf(form);

  /** A new country has other rules, so the starting shift changes with it. */
  const moveTo = (change: Partial<SiteForm>) => {
    const next = { ...form, ...change };
    const there = countryOf(next);
    onChange(there === country ? next : { ...next, ...defaultShift(there), languages: defaultLanguages(there) });
  };

  const locate = () => {
    if (!navigator.geolocation) {
      setLocating("This browser cannot share a location.");
      return;
    }
    setLocating("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        // About a kilometre is all a weather forecast can use.
        set({ lat: coords.latitude.toFixed(2), lon: coords.longitude.toFixed(2) });
        setLocating(null);
      },
      () => setLocating("Location was not shared. Type the coordinates instead."),
      { timeout: 10_000 },
    );
  };

  return (
    <form onSubmit={(e) => e.preventDefault()} aria-label="Your site">
      <Section title="Site">
        <Field label="Place">
          <select
            className={CONTROL}
            value={form.key}
            onChange={(e) => moveTo({ key: e.target.value, country })}
          >
            {CITIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
            <option value="">Another place</option>
          </select>
        </Field>
        {!form.key && (
          <>
            <Field label="Country, for its heat rules">
              <select
                className={CONTROL}
                value={form.country}
                onChange={(e) => moveTo({ country: e.target.value as Country })}
              >
                {COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Pair>
              <Field label="Latitude">
                <input
                  className={CONTROL}
                  inputMode="decimal"
                  placeholder="25.14"
                  value={form.lat}
                  onChange={(e) => set({ lat: e.target.value })}
                />
              </Field>
              <Field label="Longitude">
                <input
                  className={CONTROL}
                  inputMode="decimal"
                  placeholder="55.23"
                  value={form.lon}
                  onChange={(e) => set({ lon: e.target.value })}
                />
              </Field>
            </Pair>
            <button type="button" className={BUTTON} onClick={locate}>
              Use my location
            </button>
            {locating && (
              <p role="status" className="text-xs text-mid">
                {locating}
              </p>
            )}
          </>
        )}
        <Field label="Site name, for the notice">
          <input
            className={CONTROL}
            maxLength={60}
            placeholder="Tower 4"
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
      </Section>

      <Section title={hasMiddayBan(country) ? "Usual summer shift" : "Usual shift"}>
        <Pair>
          <Field label="Start">
            <TimeSelect value={form.start} options={STARTS} onChange={(start) => set({ start })} />
          </Field>
          <Field label="Finish">
            <TimeSelect value={form.end} options={ENDS} onChange={(end) => set({ end })} />
          </Field>
        </Pair>
        {form.end - form.start > LONG_DAY && (
          <p className="text-xs">
            From start to finish is {(form.end - form.start) / 60} hours, before the bus home. Check what local law allows, and
            that the crew has time to sleep.
          </p>
        )}
        <Check checked={form.hasBreak} onChange={(hasBreak) => set({ hasBreak })}>
          Midday break
        </Check>
        {form.hasBreak && (
          <Pair>
            <Field label="Break starts">
              <TimeSelect value={form.breakStart} options={ANY} onChange={(breakStart) => set({ breakStart })} />
            </Field>
            <Field label="Break ends">
              <TimeSelect value={form.breakEnd} options={ANY} onChange={(breakEnd) => set({ breakEnd })} />
            </Field>
          </Pair>
        )}
      </Section>

      <Section title="How far it can move">
        <Pair>
          <Field label="Earliest start">
            <TimeSelect value={form.earliest} options={STARTS} onChange={(earliest) => set({ earliest })} />
          </Field>
          <Field label="Latest finish">
            <TimeSelect value={form.latest} options={ENDS} onChange={(latest) => set({ latest })} />
          </Field>
        </Pair>
        <Check checked={form.splitOk} onChange={(splitOk) => set({ splitOk })}>
          The break can be longer than today’s
        </Check>
        {country === "SG" && (
          <p className="text-xs text-mid">
            Within 150 m of homes or a hospital, building noise limits are stricter outside 07:00 to 19:00. Check them
            before you widen these hours.
          </p>
        )}
      </Section>

      <Section title="Work, per person per day">
        <div className="flex justify-between text-xs text-mid" aria-hidden="true">
          <span>Task</span>
          <span className="w-14">Hours</span>
        </div>
        <ul className="!mt-1 space-y-3">
          {form.tasks.map((t, i) => (
            <li key={i}>
              <div className="flex gap-2">
                <Field label={`Task ${i + 1}`} hideLabel className="min-w-0 flex-1">
                  <input
                    className={CONTROL}
                    maxLength={40}
                    value={t.name}
                    onChange={(e) => setTask(i, { name: e.target.value })}
                  />
                </Field>
                <Field label={`Hours, task ${i + 1}`} hideLabel className="w-14">
                  <NumberInput
                    value={t.hours}
                    min={0.5}
                    max={12}
                    step={0.5}
                    onChange={(h) => setTask(i, { hours: h })}
                  />
                </Field>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-4">
                <Quiet
                  label={`Effort, task ${i + 1}`}
                  value={t.intensity}
                  options={INTENSITY}
                  onChange={(intensity) => setTask(i, { intensity })}
                />
                <Quiet
                  label={`Where, task ${i + 1}`}
                  value={t.place}
                  options={PLACES}
                  onChange={(place) => setTask(i, { place })}
                />
              </div>
              {form.tasks.length > 1 && (
                <div className="mt-0.5 flex items-center justify-between text-sm text-mid">
                  <Check checked={t.critical} onChange={(critical) => setTask(i, { critical })}>
                    Put this first
                  </Check>
                  <button
                    type="button"
                    aria-label={`Remove ${t.name || `task ${i + 1}`}`}
                    className="link hover:text-ink"
                    onClick={() => set({ tasks: form.tasks.filter((_, j) => j !== i) })}
                  >
                    Remove
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {form.tasks.length < MAX_TASKS && (
          <button
            type="button"
            className={BUTTON}
            onClick={() =>
              set({
                tasks: [
                  ...form.tasks,
                  {
                    name: `Task ${form.tasks.length + 1}`,
                    intensity: "moderate",
                    place: "sun",
                    hours: 1,
                    critical: false,
                  },
                ],
              })
            }
          >
            Add a task
          </button>
        )}
        <p className="text-xs text-mid">
          Light: inspecting, driving, wiring. Moderate: plastering, blockwork, fixing shutters. Heavy: tying rebar, digging,
          carrying. Very heavy: breaking concrete by hand. If unsure, choose the harder one.
        </p>
        <p className="text-xs text-mid">
          “Little wind” is for a trench, a pit, a courtyard or inside a scaffold with sheeting. A task you put first gets the
          coolest hours.
        </p>
        <Field label="Clothes">
          <select
            className={CONTROL} value={form.clothing} onChange={(e) => set({ clothing: e.target.value as Clothing })}
          >
            <option value="normal">Work clothes, one layer</option>
            <option value="double">Overalls over work clothes</option>
          </select>
        </Field>
        <p className="text-xs text-mid">Sealed suits hold in so much heat that this plan does not cover them.</p>
      </Section>

      <Section title="Crew">
        <Pair>
          <Field label="People">
            <NumberInput value={form.crewSize} min={1} max={100000} onChange={(crewSize) => set({ crewSize })} />
          </Field>
          <Field label="New to the heat">
            <NumberInput
              value={form.newArrivals}
              min={0}
              max={100000}
              onChange={(newArrivals) => set({ newArrivals, ...arrivedOn(arrivalDay(form)) })}
            />
          </Field>
        </Pair>
        {form.newArrivals > 0 && (
          <Field
            label="Their first day in the heat"
            hint="New means arrived less than two weeks ago, or back after a week or more away or ill. Count only the days they worked."
          >
            <select
              className={CONTROL}
              value={arrivalDay(form)}
              onChange={(e) => set(arrivedOn(Number(e.target.value)))}
            >
              {FIRST_DAYS.map((day, i) => (
                <option key={day} value={i - 1}>
                  {day}
                </option>
              ))}
            </select>
          </Field>
        )}
      </Section>

      <Section title="On site">
        <Pair>
          {[0, 1].map((i) => (
            <Field key={i} label={i ? "And in" : "Board words in"}>
              <select
                className={CONTROL} value={form.languages[i] ?? ""}
                onChange={(e) => {
                  const next = [form.languages[0] ?? "", form.languages[1] ?? ""];
                  next[i] = e.target.value;
                  set({ languages: [...new Set(next.filter(Boolean))] });
                }}
              >
                <option value="">English only</option>
                {LANGUAGES.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </Pair>
        <Field label="Emergency number, for the notice">
          <input
            className={CONTROL}
            maxLength={40}
            type="tel"
            value={form.contact}
            onChange={(e) => set({ contact: e.target.value })}
          />
        </Field>
        <Check checked={form.hourlyMeter} onChange={(hourlyMeter) => set({ hourlyMeter })}>
          <span>
            We read a heat meter on site every hour.{" "}
            <span className="text-mid">
              Without one, the plan acts half a degree early. With one, the board says when a reading is due.
            </span>
          </span>
        </Check>
        <Field
          label="Heat meter, difference in °C"
          hint="How far your WBGT meter reads above our forecast, averaged over three days. Use a minus if it reads below, and 0 if the difference is under 1 °C."
        >
          <NumberInput
            value={form.meterOffset}
            min={-5}
            max={8}
            step={0.5}
            onChange={(meterOffset) => set({ meterOffset })}
          />
        </Field>
      </Section>

      {problem && (
        <p role="alert" className="mt-5 border border-alert px-3 py-2 text-sm">
          {problem}
        </p>
      )}
    </form>
  );
}
