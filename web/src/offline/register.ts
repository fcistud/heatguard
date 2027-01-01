/** Lets a phone or tablet keep the app, so that it opens without a connection. */
export function keepOnDevice(): void {
  // Not while developing, where files change all the time, and not inside somebody else's page.
  if (!import.meta.env.PROD || window.top !== window) return;
  window.addEventListener("load", () => {
    try {
      navigator.serviceWorker?.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
    } catch {
      /* the browser won't have it: the board needs a connection to open */
    }
  });
}
