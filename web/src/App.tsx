import { lazy, Suspense, useCallback, useState } from "react";
import { LiveView } from "./components/live/LiveView";
import { MeterView } from "./components/meter/MeterView";
import { PlanView } from "./components/plan/PlanView";
import { SiteFormPanel } from "./components/plan/SiteFormPanel";
import { SitePicker } from "./components/plan/SitePicker";
import { SeasonView } from "./components/season/SeasonView";
import { Brand } from "./components/ui/Brand";
import { Notice } from "./components/ui/Notice";
import type { SiteForm } from "./lib/question";
import {
  forgetSite, fromLink, loadForm, newSite, savedSites, saveForm, siteName, SITES_KEY, usualBlocks,
} from "./lib/question";
import { spans } from "./lib/time";
import { useOthers } from "./lib/useOthers";
import type { View } from "./lib/view";
import { useView } from "./lib/view";

// The hour-by-hour engine view, at #engine, for us: `npm run dev` has it and the built product does not.
const EngineView = import.meta.env.DEV ? lazy(() => import("./EngineView")) : null;

/** A phone has no room for the last one. The live board and the season report link to it. */
const TABS: { view: View; label: string; wide?: boolean }[] = [
  { view: "live", label: "Live board" },
  { view: "plan", label: "Shift plan" },
  { view: "season", label: "Season report" },
  { view: "meter", label: "Meter check", wide: true },
];
const PAGE = "mx-auto max-w-[1440px] px-4 sm:px-8 lg:px-12";

export default function App() {
  const [form, setForm] = useState<SiteForm>(loadForm);
  const [sites, setSites] = useState(savedSites);
  const [editing, setEditing] = useState(false);
  /** The site that was open when a link opened another. */
  const [left, setLeft] = useState<SiteForm | null>(null);
  const change = useCallback((next: SiteForm) => {
    setForm(next);
    setSites(saveForm(next));
  }, []);
  const open = useCallback((site: SiteForm) => {
    setLeft(null);
    change(site);
  }, [change]);
  const follow = useCallback((linked: SiteForm) => {
    const [mine] = savedSites();
    const site = fromLink(linked);
    change(site);
    setLeft(mine && mine.id !== site.id && savedSites().some((s) => s.id === mine.id) ? mine : null);
  }, [change]);
  const [{ view, replay }, go] = useView(follow);
  const replayDay = useCallback((day: string | null) => go("live", day), [go]);
  /** The board whose alarm is on goes on behind the other pages, with the site and the hours it had. */
  const [watched, setWatched] = useState<SiteForm | null>(null);
  const behind = view !== "live";
  // Another window has changed a site. The live board sees for itself whether that one's board goes by it already.
  useOthers(SITES_KEY, () => {
    const saved = savedSites();
    const theirs = saved.find((s) => s.id === form.id);
    if (behind && theirs) setForm(theirs);
    setSites([theirs ?? form, ...saved.filter((s) => s.id !== form.id)]);
  });
  const toBoard = () => {
    if (watched && watched.id !== form.id) open(sites.find((s) => s.id === watched.id) ?? watched);
    go("live");
  };

  const place = siteName(form) || "Your site";
  const picker = (
    <SitePicker
      sites={sites} onOpen={open} onAdd={() => open(newSite())}
      onForget={() => {
        if (watched?.id === form.id) setWatched(null);
        const [next = newSite()] = forgetSite(form.id);
        open(next);
      }}
    />
  );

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
                className={`whitespace-nowrap border-b-[3px] pt-[3px] text-sm sm:text-[16px] ${t.wide ? "max-sm:hidden" : ""} ${
                  view === t.view ? "border-ink font-semibold" : "border-transparent hover:border-rule"
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      {left && view !== "engine" && (
        <div className={`${PAGE} pt-4 print:hidden`}>
          <Notice action={{ label: `Go back to ${siteName(left) || "your site"}`, onClick: () => open(left) }}>
            The link opened {siteName(form) || "another site"}. Both sites are kept on this device.
          </Notice>
        </div>
      )}

      {(!behind || watched) && (
        <div
          role={behind ? "region" : "main"} aria-label={behind ? "Live board" : undefined}
          className={behind ? "sticky top-0 z-40 print:hidden" : `${PAGE} pb-16`}
        >
          <LiveView
            form={behind && watched ? watched : form} onChange={behind ? setWatched : change}
            sites={picker} replay={replay} onReplay={replayDay}
            behind={behind} onOpen={toBoard} onWatch={setWatched}
          />
        </div>
      )}

      {view === "engine" && EngineView ? (
        <Suspense fallback={<p className={`${PAGE} py-10 text-mid`}>Loading…</p>}>
          <EngineView />
        </Suspense>
      ) : view === "live" ? null : view === "meter" ? (
        <main className={`${PAGE} pb-16 print:max-w-none print:p-0`}>
          <MeterView form={form} onChange={change} />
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
                <span className="block text-mid">
                  {spans(usualBlocks(form))}, {form.crewSize} people
                </span>
              </span>
              <span className="link">{editing ? "Done" : "Change"}</span>
            </button>
            <div className={`${editing ? "block border-b border-rule py-6" : "hidden"} side:block side:border-0 side:py-0`}>
              {picker}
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
