import type { WeatherProvenance } from "../../types";
import { longDate } from "../../lib/time";

function when(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

/** Never let recorded or old weather pass for a fresh forecast. */
export function WeatherNote({ weather }: { weather: WeatherProvenance }) {
  const warn = weather.source === "stale" || weather.source === "sample";
  const text = {
    live: `Forecast from ${when(weather.as_of)}.`,
    stale: `The weather service is not answering. This forecast is from ${when(weather.as_of)}. Check conditions on site.`,
    sample: `Sample forecast from ${longDate(weather.as_of)}, for trying the planner. Do not run a shift on it.`,
    archive: "Recorded weather.",
  }[weather.source];
  return (
    <p role={warn ? "status" : undefined} className={warn ? "border border-alert px-3 py-2 text-sm" : "text-sm text-mid print:text-[11px] print:leading-[15px]"}>
      {text}{" "}
      <a className="link" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
        {weather.attribution}
      </a>
      , interpreted by HeatGuard.
    </p>
  );
}
