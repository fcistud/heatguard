import { prettySiteKey } from "../lib/siteLabels";

export type ViewMode = "simple" | "full";

interface Props {
  demos: string[];
  selected: string;
  onSelect: (key: string) => void;
  crew: number;
  onCrew: (n: number) => void;
  view: ViewMode;
  onView: (v: ViewMode) => void;
}

export function EngineToolbar({
  demos,
  selected,
  onSelect,
  crew,
  onCrew,
  view,
  onView,
}: Props) {
  return (
    <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-5 pt-5">
      <p className="max-w-md text-sm text-slate-500">
        Hour-by-hour engine output for the demo cities, on recorded summer weather.
      </p>
      <div className="ml-auto flex flex-wrap items-center gap-4">
          {/* Simple ⟷ Full view toggle */}
          <div
            role="group"
            aria-label="View mode"
            className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-xs font-semibold"
          >
            <button
              type="button"
              aria-pressed={view === "simple"}
              onClick={() => onView("simple")}
              className={`rounded-md px-3 py-1 transition ${
                view === "simple"
                  ? "bg-heat text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              Simple
            </button>
            <button
              type="button"
              aria-pressed={view === "full"}
              onClick={() => onView("full")}
              className={`rounded-md px-3 py-1 transition ${
                view === "full"
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              Full
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-xs font-medium text-slate-500">
              Site
            </span>
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm font-semibold">
              {demos.map((d) => (
                <button
                  key={d}
                  onClick={() => onSelect(d)}
                  className={`rounded-md px-3 py-1 transition ${
                    selected === d
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {prettySiteKey(d)}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-1.5">
            <span className="text-xs font-medium text-slate-500">
              Crew size
            </span>
            <input
              type="number"
              min={1}
              max={100000}
              value={crew}
              onChange={(e) => onCrew(Math.max(1, Number(e.target.value) || 1))}
              className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
            />
          </label>
      </div>
    </div>
  );
}
