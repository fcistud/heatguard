/**
 * The real time, whatever this device's clock says.
 *
 * A computer in a site office can show the right time in the wrong time zone, and is then hours out. Every answer from
 * the server says what time it is.
 */
const KEY = "heatguard-clock";
/** An answer can be a while on its way, so less than this is no fault in the clock. */
const SLACK_MS = 60_000;

function kept(): number {
  try {
    return Number(localStorage.getItem(KEY)) || 0;
  } catch {
    return 0;
  }
}

/** What has to be added to this device's clock. */
let behind = kept();

/** Takes the time from the `Date` line of an answer. */
export function setClock(server: string | null): void {
  const by = Date.parse(server ?? "") - Date.now();
  if (Number.isNaN(by)) return;
  behind = Math.abs(by) < SLACK_MS ? 0 : by;
  try {
    if (behind) localStorage.setItem(KEY, String(behind));
    else localStorage.removeItem(KEY);
  } catch {
    /* private browsing: the next answer says it again */
  }
}

/** The real time of a moment by this device's clock. */
export const real = (date = Date.now()): number => date + behind;
