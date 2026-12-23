import { lazy, Suspense, useCallback, useState } from "react";
import { LiveView } from "./components/live/LiveView";
import { PlanView } from "./components/plan/PlanView";
import { SiteFormPanel } from "./components/plan/SiteFormPanel";
import { SeasonView } from "./components/season/SeasonView";
import { Brand } from "./components/ui/Brand";
import type { SiteForm } from "./lib/question";
import { CITIES, loadForm, saveForm, usualBlocks } from "./lib/question";
import { spans } from "./lib/time";
import type { View } from "./lib/view";
import { useView } from "./lib/view";

// The hour-by-hour engine view, at #engine. It brings a chart library, so it loads on its own.
const EngineView = lazy(() => import("./EngineView"));

const TABS: { view: View; label: string }[] = [
  { view: "live", label: "Live board" },
  { view: "plan", label: "Shift plan" },
  { view: "season", label: "Season report" },
];
const PAGE = "mx-auto max-w-[1440px] px-4 sm:px-8 lg:px-12";

export default function App() {
  const [form, setForm] = useState<SiteForm>(loadForm);
  const [editing, setEditing] = useState(false);
  const change = useCallback((next: SiteForm) => {
    setForm(next);
    saveForm(next);
  }, []);
  const [{ view, replay }, go] = useView(change);
  const replayDay = useCallback((day: string | null) => go("live", day), [go]);

  const city = CITIES.find((c) => c.key === form.key)?.name;
  const place = [form.name.trim(), city].filter(Boolean).join(", ") || "Your site";

  return (
    <>
      <header className="border-b border-rule print:hidden">
        <div className={`${PAGE} flex h-[60px] items-stretch gap-5 sm:gap-10`}>
          <Brand />
          <nav aria-label="Views" className="-mb-px flex gap-4 sm:gap-8">
            {TABS.map((t) => (
              <button
                key={t.view}
                type="button"
                aria-current={view === t.view ? "page" : undefined}
                onClick={() => go(t.view)}
                className={`whitespace-nowrap border-b-[3px] pt-[3px] text-sm sm:text-[16px] ${
                  view === t.view ? "border-ink font-semibold" : "border-transparent hover:border-rule"
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      {view === "engine" ? (
        <Suspense fallback={<p className={`${PAGE} py-10 text-mid`}>Loading…</p>}>
          <EngineView />
        </Suspense>
      ) : view === "live" ? (
        <main className={`${PAGE} pb-16`}>
          <LiveView form={form} onChange={change} replay={replay} onReplay={replayDay} />
        </main>
      ) : (
        <main className={`${PAGE} side:grid side:grid-cols-[288px_minmax(0,1fr)] side:gap-10 print:block print:max-w-none print:p-0`}>
          <aside className="side:border-r side:border-rule side:py-9 side:pr-8 print:hidden">
            <button
              type="button"
              aria-expanded={editing}
              onClick={() => setEditing((e) => !e)}
              className="flex w-full items-center justify-between gap-4 border-b border-rule py-3 text-left text-sm side:hidden"
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold">{place}</span>
                <span className="block truncate text-mid">
                  {spans(usualBlocks(form))}, {form.crewSize} people
                </span>
              </span>
              <span className="link">{editing ? "Done" : "Change"}</span>
            </button>
            <div className={`${editing ? "block border-b border-rule py-6" : "hidden"} side:block side:border-0 side:py-0`}>
              <SiteFormPanel form={form} onChange={change} />
            </div>
          </aside>
          <div className="min-w-0 pb-16 pt-6 side:pt-9 print:p-0">
            {view === "season" ? (
              <SeasonView form={form} onChange={change} />
            ) : (
              <PlanView form={form} onChange={change} />
            )}
          </div>
        </main>
      )}

      <footer className="border-t border-rule print:mt-1 print:border-0">
        <p className={`${PAGE} max-w-none py-6 text-sm text-mid print:p-0 print:text-[11px] print:leading-[15px]`}>
          HeatGuard gives advice, not permission to work. Local law comes first, and a supervisor who can see the crew
          decides.
        </p>
      </footer>
    </>
  );
}
