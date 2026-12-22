import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { PlanView } from "./components/plan/PlanView";
import { SiteFormPanel } from "./components/plan/SiteFormPanel";
import { SeasonView } from "./components/season/SeasonView";
import { Brand } from "./components/ui/Brand";
import { BUTTON } from "./components/ui/Field";
import type { SiteForm } from "./lib/question";
import { CITIES, loadForm, saveForm, usualBlocks } from "./lib/question";
import { useTheme } from "./lib/theme";
import { spans } from "./lib/time";
import type { View } from "./lib/view";
import { useView } from "./lib/view";

// The engine view brings the chart library with it; the planner does not need to wait for that.
const EngineView = lazy(() => import("./EngineView"));

const TABS: { view: View; label: string }[] = [
  { view: "plan", label: "Shift plan" },
  { view: "season", label: "Last summer" },
  { view: "engine", label: "Engine detail" },
];

/** Paper is white, whatever the screen is set to. */
function usePrintInLight(dark: boolean) {
  useEffect(() => {
    const root = document.documentElement;
    const before = () => root.classList.remove("dark");
    const after = () => root.classList.toggle("dark", dark);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, [dark]);
}

export default function App() {
  const { theme, toggle } = useTheme();
  const [form, setForm] = useState<SiteForm>(loadForm);
  const [editing, setEditing] = useState(false);
  const change = useCallback((next: SiteForm) => {
    setForm(next);
    saveForm(next);
  }, []);
  const [view, go] = useView(change);
  usePrintInLight(theme === "dark");

  const place = form.name.trim() || CITIES.find((c) => c.key === form.key)?.name || "Your site";

  return (
    <div className="min-h-screen pb-16 print:min-h-0 print:pb-0">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90 print:hidden">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-5">
          <Brand />
          <nav aria-label="Views" className="order-3 flex w-full gap-1 sm:order-none sm:w-auto">
            {TABS.map((t) => (
              <button
                key={t.view}
                type="button"
                aria-current={view === t.view ? "page" : undefined}
                onClick={() => go(t.view)}
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition ${
                  view === t.view
                    ? "bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <button type="button" onClick={toggle} className={`${BUTTON} ml-auto`}>
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
      </header>

      {view === "engine" ? (
        <Suspense fallback={<p className="py-16 text-center text-sm text-slate-500">Loading…</p>}>
          <EngineView />
        </Suspense>
      ) : (
        <main className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-5 px-4 pt-5 sm:px-5 lg:grid-cols-[21rem_minmax(0,1fr)] print:block print:p-0">
          <aside className="print:hidden">
            <button
              type="button"
              aria-expanded={editing}
              onClick={() => setEditing((e) => !e)}
              className="flex w-full items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left text-sm lg:hidden dark:border-slate-800 dark:bg-slate-900"
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold text-slate-900 dark:text-slate-50">{place}</span>
                <span className="block truncate text-slate-500 dark:text-slate-400">
                  {spans(usualBlocks(form))}, {form.crewSize} people
                </span>
              </span>
              <span className="font-medium text-slate-700 underline dark:text-slate-200">
                {editing ? "Done" : "Change"}
              </span>
            </button>
            <div
              className={`${editing ? "mt-3 block" : "hidden"} rounded-2xl border border-slate-200 bg-white p-5 lg:mt-0 lg:block dark:border-slate-800 dark:bg-slate-900`}
            >
              <SiteFormPanel form={form} onChange={change} />
            </div>
          </aside>
          <div className="min-w-0">
            {view === "season" ? (
              <SeasonView form={form} onChange={change} />
            ) : (
              <PlanView form={form} onChange={change} />
            )}
          </div>
        </main>
      )}

      <footer className="mx-auto mt-10 max-w-7xl px-4 text-xs text-slate-500 sm:px-5 dark:text-slate-400 print:mt-4 print:p-0">
        HeatGuard plans around the heat; it does not give permission to work. Local law comes first,
        and a supervisor who can see the crew decides.
      </footer>
    </div>
  );
}
