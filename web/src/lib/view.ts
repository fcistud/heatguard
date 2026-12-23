import { useCallback, useEffect, useState } from "react";
import type { SiteForm } from "./question";
import { decodeForm, encodeForm } from "./question";

export type View = "plan" | "season" | "engine";

const VIEWS: View[] = ["plan", "season", "engine"];

/** "#season?site=…" → the view, and the site someone filled in before sending the link. */
export function readHash(hash: string): { view: View; form: SiteForm | null } {
  const [name, query = ""] = hash.replace(/^#/, "").split("?");
  const site = new URLSearchParams(query).get("site");
  return {
    view: VIEWS.find((v) => v === name) ?? "plan",
    form: site ? decodeForm(site) : null,
  };
}

export function shareLink(view: View, form: SiteForm): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}#${view}?site=${encodeForm(form)}`;
}

/** The open view, kept in the address bar so the back button and bookmarks work. */
export function useView(onLink: (form: SiteForm) => void): [View, (view: View) => void] {
  const [view, setView] = useState<View>(() => readHash(window.location.hash).view);
  useEffect(() => {
    const read = () => {
      const next = readHash(window.location.hash);
      setView(next.view);
      if (next.form) {
        onLink(next.form);
        // The answers now live in the form; the long link has done its job.
        window.history.replaceState(null, "", `#${next.view}`);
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
  const go = useCallback((next: View) => {
    window.location.hash = next;
  }, []);
  return [view, go];
}
