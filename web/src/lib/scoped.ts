/** Small things kept in this browser for each of the last few sites, the one that changed last at the end. */
const MOST = 8;

interface Scoped {
  scope: string;
}
/** A window has a session of its own, which outlives a reload. */
type Where = "localStorage" | "sessionStorage";

function all<T extends Scoped>(key: string, where: Where): T[] {
  try {
    const saved = JSON.parse(window[where].getItem(key) ?? "[]") as T | T[];
    // There used to be only one of some of these, for the site that was open.
    return (Array.isArray(saved) ? saved : [saved]).filter((x) => typeof x?.scope === "string");
  } catch {
    return [];
  }
}

export function loadFor<T extends Scoped>(key: string, scope: string, where: Where = "localStorage"): T | null {
  return all<T>(key, where).find((x) => x.scope === scope) ?? null;
}

export function keepFor<T extends Scoped>(key: string, one: T, where: Where = "localStorage"): void {
  try {
    const others = all<T>(key, where).filter((x) => x.scope !== one.scope);
    window[where].setItem(key, JSON.stringify([...others, one].slice(-MOST)));
  } catch {
    /* private browsing: it lasts as long as the page is open */
  }
}
