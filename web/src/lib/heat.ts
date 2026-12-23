/**
 * One colour scale for heat, everywhere: WBGT in °C and its colour. The website draws with the
 * same one (landing/index.html).
 */
export const HEAT_SCALE: [number, string][] = [
  [18, "#f7f1e3"], [22, "#f8e5bc"], [25, "#f9cd7c"], [27, "#f3a548"], [29, "#e67530"],
  [31, "#ce4425"], [33, "#a12026"], [35, "#6a1224"], [37, "#350917"],
];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

export function heatRgb(wbgt: number): number[] {
  let i = 0;
  while (i < HEAT_SCALE.length - 2 && wbgt > HEAT_SCALE[i + 1][0]) i++;
  const [from, a] = HEAT_SCALE[i];
  const [to, b] = HEAT_SCALE[i + 1];
  const t = Math.min(1, Math.max(0, (wbgt - from) / (to - from)));
  const end = rgb(b);
  return rgb(a).map((v, k) => Math.round(v + (end[k] - v) * t));
}

export const heatColour = (wbgt: number | null) =>
  wbgt == null ? "transparent" : `rgb(${heatRgb(wbgt).join(",")})`;

/** Half hours side by side as one background, with hard edges. */
export function heatStrip(wbgt: (number | null)[]): string {
  const at = (i: number) => `${((100 * i) / wbgt.length).toFixed(3)}%`;
  return `linear-gradient(90deg,${wbgt.map((v, i) => `${heatColour(v)} ${at(i)} ${at(i + 1)}`).join(",")})`;
}

/** The scale itself, for a key. */
export const HEAT_KEY = `linear-gradient(90deg,${HEAT_SCALE.map(
  ([c, colour]) => `${colour} ${((100 * (c - 18)) / 19).toFixed(1)}%`,
).join(",")})`;

/** Rest needed in an hour, on the same scale: none is palest, all of it darkest. */
export function restColour(workMin: number): { background: string; color: string } {
  const rest = Math.min(60, Math.max(0, 60 - workMin));
  const wbgt = 20 + (rest / 60) * 14;
  // Black or white, whichever reads better: at least 4.5 to 1 on every step of the scale.
  const [r, g, b] = heatRgb(wbgt).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return { background: heatColour(wbgt), color: 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff" };
}
