import { useCallback, useEffect, useState } from "react";
import type { SiteForm } from "./question";
import { decodeForm, encodeForm } from "./question";

export type View = "live" | "plan" | "season" | "meter" | "engine";

const VIEWS: View[] = ["live", "plan", "season", "meter", ...(import.meta.env.DEV ? ["engine" as const] : [])];
/** In a link to the live board: replay a hot day, whichever shows the most. */
export const HOT_DAY = "hot";

export interface Place {
  view: View;
  /** The live board plays this past day: a date, or "" for one the server picks. Null: today. */
  replay: string | null;
}

/** "#season?site=…" → the view, and the site someone filled in before sending the link. */
export function readHash(hash: string): Place & { form: SiteForm | null } {
  const [name, query = ""] = hash.replace(/^#/, "").split("?");
  const asked = new URLSearchParams(query);
  const site = asked.get("site");
  const day = asked.get("day");
  return {
    view: VIEWS.find((v) => v === name) ?? "live",
    replay: day === HOT_DAY ? "" : /^\d{4}-\d\d-\d\d$/.test(day ?? "") ? day : null,
    form: site ? decodeForm(site) : null,
  };
}

const hashFor = ({ view, replay }: Place) => `#${view}${replay === null ? "" : `?day=${replay || HOT_DAY}`}`;

export function shareLink(view: View, form: SiteForm): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#${view}?site=${encodeForm(form)}`;
}

/** The open view, kept in the address bar so the back button and bookmarks work. */
export function useView(onLink: (form: SiteForm) => void): [Place, (view: View, replay?: string | null) => void] {
  const [place, setPlace] = useState<Place>(() => readHash(window.location.hash));
  const { view } = place;
  useEffect(() => {
    const read = () => {
      const { form, ...next } = readHash(window.location.hash);
      setPlace(next);
      if (form) {
        onLink(form);
        // The answers now live in the form; the long link has done its job.
        window.history.replaceState(null, "", hashFor(next));
      }
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [onLink]);
  // Each view starts at its top, not where the last one was scrolled to.
  useEffect(() => {
    window.scrollTo(0, 0); // in braces: some browsers return a promise here, which React would call
  }, [view]);
  const go = useCallback((next: View, replay: string | null = null) => {
    window.location.hash = hashFor({ view: next, replay });
  }, []);
  return [place, go];
}
