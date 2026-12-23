import type { Signal } from "./board";

/** Play, pause, a glass of water, and the outline of a stop sign: the shape says what the colour says. */
export const SHAPES: Record<Signal, string> = {
  work: "M6 4 42 24 6 44z",
  drink: "M6 4h36l-4.6 40H10.6zM11.7 8.8l1.1 9.6h22.4l1.1-9.6z",
  rest: "M6 4h13v40H6zM29 4h13v40H29z",
  stop: "M15.7 4h16.6L44 15.7v16.6L32.3 44H15.7L4 32.3V15.7z",
  off: "M24 4a20 20 0 1 0 0 40 20 20 0 0 0 0-40zm0 5.4a14.6 14.6 0 1 1 0 29.2 14.6 14.6 0 0 1 0-29.2zM21.6 13.5h4.8v9.7l6.7 4.5-2.7 4-8.8-5.9z",
};

/** As in index.css. */
const COLOURS: Record<Signal, string> = {
  work: "#007b5f", drink: "#005eb8", rest: "#ffb81c", stop: "#c4122f", off: "#17181b",
};

/** The sign on its colour, for the browser's tab. */
export function signIcon(signal: Signal): string {
  const on = signal === "rest" ? "#17181b" : "#fff";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 68 68"><path d="M-10-10h68v68h-68z" fill="${COLOURS[signal]}"/>` +
    `<path d="${SHAPES[signal]}" fill="${on}" fill-rule="evenodd"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
