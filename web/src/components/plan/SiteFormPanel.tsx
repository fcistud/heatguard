import { useState } from "react";
import type { Country, Intensity, Place, TaskInput } from "../../types";
import { halfHours } from "../../lib/time";
import {
  CITIES, COUNTRIES, countryOf, defaultShift, formProblem, hasMiddayBan,
} from "../../lib/question";
import type { SiteForm } from "../../lib/question";
import { BUTTON, CONTROL, Field, NumberInput, TimeSelect } from "../ui/Field";

const INTENSITY: { value: Intensity; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "moderate", label: "Moderate" },
  { value: "heavy", label: "Heavy" },
  { value: "very_heavy", label: "Very heavy" },
];
const PLACES: { value: Place; label: string }[] = [
  { value: "sun", label: "In the sun" },
  { value: "shade", label: "In shade" },
  { value: "indoor", label: "Indoors, no cooling" },
];
const MAX_TASKS = 4;
const FIRST_DAYS = ["Tomorrow", "Today", "Yesterday", ...Array.from({ length: 12 }, (_, i) => `${i + 2} days ago`)];

const STARTS = halfHours(0, 1410);
const ENDS = halfHours(60, 1800);
const ANY = halfHours(0, 1800);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="border-t border-slate-200 pt-4 first:border-t-0 first:pt-0 dark:border-slate-800">
      <legend className="float-left mb-3 w-full text-sm font-semibold text-slate-900 dark:text-slate-50">
        {title}
      </legend>
      <div className="clear-both space-y-3">{children}</div>
    </fieldset>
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
    onChange(countryOf(next) === country ? next : { ...next, ...defaultShift(countryOf(next)) });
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
    <form className="space-y-5" onSubmit={(e) => e.preventDefault()} aria-label="Your site">
      <Section title="Site">
        <Field label="Where">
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
            <option value="">Another place…</option>
          </select>
        </Field>
        {!form.key && (
          <>
            <Field label="Country" hint="Decides which heat rules apply.">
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
            <div className="grid grid-cols-2 gap-3">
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
            </div>
            <button type="button" className={BUTTON} onClick={locate}>
              Use my location
            </button>
            {locating && (
              <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                {locating}
              </p>
            )}
          </>
        )}
        <Field label="Site name (printed on the card)">
          <input
            className={CONTROL}
            maxLength={60}
            placeholder="Tower 4, block B"
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
      </Section>

      <Section title={hasMiddayBan(country) ? "Your usual summer shift" : "Your usual shift"}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start">
            <TimeSelect value={form.start} options={STARTS} onChange={(start) => set({ start })} />
          </Field>
          <Field label="Finish">
            <TimeSelect value={form.end} options={ENDS} onChange={(end) => set({ end })} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            className="h-4 w-4 accent-heat-orange"
            checked={form.hasBreak}
            onChange={(e) => set({ hasBreak: e.target.checked })}
          />
          Midday break
        </label>
        {form.hasBreak && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Break starts">
              <TimeSelect
                value={form.breakStart}
                options={ANY}
                onChange={(breakStart) => set({ breakStart })}
              />
            </Field>
            <Field label="Break ends">
              <TimeSelect
                value={form.breakEnd}
                options={ANY}
                onChange={(breakEnd) => set({ breakEnd })}
              />
            </Field>
          </div>
        )}
      </Section>

      <Section title="How far it could move">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Earliest start">
            <TimeSelect
              value={form.earliest}
              options={STARTS}
              onChange={(earliest) => set({ earliest })}
            />
          </Field>
          <Field label="Latest finish">
            <TimeSelect value={form.latest} options={ENDS} onChange={(latest) => set({ latest })} />
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-heat-orange"
            checked={form.splitOk}
            onChange={(e) => set({ splitOk: e.target.checked })}
          />
          The day can be split by a break longer than today's
        </label>
        {country === "SG" && (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Within 150 m of homes or a hospital, building noise limits are stricter outside 07:00 to
            19:00. Check them before you widen these hours.
          </p>
        )}
      </Section>

      <Section title="The work, per person per day">
        <ul className="space-y-3">
          {form.tasks.map((t, i) => (
            <li
              key={i}
              className="rounded-xl border border-slate-200 p-3 dark:border-slate-700"
            >
              <div className="flex items-end gap-2">
                <Field label={`Task ${i + 1}`} className="min-w-0 flex-1">
                  <input
                    className={CONTROL}
                    maxLength={40}
                    value={t.name}
                    onChange={(e) => setTask(i, { name: e.target.value })}
                  />
                </Field>
                <Field label="Hours" className="w-20">
                  <NumberInput
                    value={t.hours}
                    min={0.5}
                    max={12}
                    step={0.5}
                    onChange={(h) => setTask(i, { hours: h })}
                  />
                </Field>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Field label="Effort">
                  <select
                    className={CONTROL}
                    value={t.intensity}
                    onChange={(e) => setTask(i, { intensity: e.target.value as Intensity })}
                  >
                    {INTENSITY.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Where">
                  <select
                    className={CONTROL}
                    value={t.place}
                    onChange={(e) => setTask(i, { place: e.target.value as Place })}
                  >
                    {PLACES.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              {form.tasks.length > 1 && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-heat-orange"
                      checked={t.critical}
                      onChange={(e) => setTask(i, { critical: e.target.checked })}
                    />
                    Put this first
                  </label>
                  <button
                    type="button"
                    aria-label={`Remove ${t.name || `task ${i + 1}`}`}
                    className="text-xs font-medium text-slate-500 underline hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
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
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Light: inspecting, driving. Moderate: blockwork, plastering. Heavy: rebar, digging. Very
          heavy: breaking concrete by hand. Put a task first if the programme waits for it: it then
          gets the best hours.
        </p>
      </Section>

      <Section title="Crew">
        <div className="grid grid-cols-2 gap-3">
          <Field label="People">
            <NumberInput
              value={form.crewSize}
              min={1}
              max={100000}
              onChange={(crewSize) => set({ crewSize })}
            />
          </Field>
          <Field label="New to the heat">
            <NumberInput
              value={form.newArrivals}
              min={0}
              max={100000}
              onChange={(newArrivals) => set({ newArrivals })}
            />
          </Field>
        </div>
        {form.newArrivals > 0 && (
          <Field
            label="Their first day in the heat"
            hint="New means arrived less than two weeks ago, or back from a long break. Count only the days they worked."
          >
            <select
              className={CONTROL}
              value={form.newArrivalDay}
              onChange={(e) => set({ newArrivalDay: Number(e.target.value) })}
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

      <Section title="Optional">
        <Field label="Site emergency number (printed on the card)">
          <input
            className={CONTROL}
            maxLength={40}
            type="tel"
            value={form.contact}
            onChange={(e) => set({ contact: e.target.value })}
          />
        </Field>
        <Field
          label="Site heat meter, difference in °C"
          hint="How far your WBGT meter reads above our figure, averaged over three days. Use a minus if it reads below. Leave it at 0 if the difference is under 1 °C."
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
        <p
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-heat-orange/40 dark:bg-orange-950/40 dark:text-amber-100"
        >
          {problem}
        </p>
      )}
    </form>
  );
}
