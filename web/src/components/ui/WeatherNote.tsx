import type { WeatherProvenance } from "../../types";
import { longDate } from "../../lib/time";

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Never let recorded or old weather pass for a fresh forecast. */
export function WeatherNote({ weather }: { weather: WeatherProvenance }) {
  const warn = weather.source === "stale" || weather.source === "sample";
  const text = {
    live: `Forecast fetched ${when(weather.as_of)}.`,
    stale: `The weather service is not answering. This forecast is from ${when(weather.as_of)}: check conditions on site.`,
    sample: `Sample forecast from ${longDate(weather.as_of)}, for trying the planner. Do not run a shift on it.`,
    archive: "Recorded weather.",
  }[weather.source];
  return (
    <p
      role={warn ? "status" : undefined}
      className={
        warn
          ? "rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-heat-orange/40 dark:bg-orange-950/40 dark:text-amber-100"
          : "text-xs text-slate-500 dark:text-slate-400"
      }
    >
      {text}{" "}
      <a className="underline" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
        {weather.attribution}
      </a>
      , interpreted by HeatGuard.
    </p>
  );
}
