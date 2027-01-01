import { useState } from "react";
import type { Country } from "../../types";
import { CITIES, COUNTRIES, countryOf, defaultLanguages, defaultShift } from "../../lib/question";
import type { SiteForm } from "../../lib/question";
import { BUTTON, CONTROL, Field, Pair } from "../ui/Field";

/** Where the site is, which also says whose heat rules it has. */
export function SiteFields({ form, onChange }: { form: SiteForm; onChange: (form: SiteForm) => void }) {
  const [locating, setLocating] = useState<string | null>(null);
  const set = (change: Partial<SiteForm>) => onChange({ ...form, ...change });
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
    <>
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
    </>
  );
}
