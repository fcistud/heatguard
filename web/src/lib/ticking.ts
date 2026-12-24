/**
 * Calls `tick` at a steady pace, in a background tab too. There a browser slows a page's own timers down to one a
 * minute, and a stop would sound late. A worker's timer keeps its pace.
 */
export function ticking(everyMs: number, tick: () => void): () => void {
  const timer = window.setInterval(tick, everyMs);
  let worker: Worker | null = null;
  let code = "";
  try {
    code = URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 1000)"], { type: "text/javascript" }));
    worker = new Worker(code);
    worker.onmessage = () => {
      if (document.hidden) tick();
    };
  } catch {
    /* the page's own timer is all there is */
  }
  return () => {
    window.clearInterval(timer);
    worker?.terminate();
    if (code) URL.revokeObjectURL(code);
  };
}
