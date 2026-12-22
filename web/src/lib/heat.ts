/** WBGT bands for the heat ramp, coolest first. Bands, not limits: limits depend on the work. */
const FLOORS = [-Infinity, 24, 26, 28, 30, 32, 34];

export const HEAT_STEPS = FLOORS.map((floor, step) => ({
  step,
  label:
    step === 0
      ? "under 24 °C"
      : step === FLOORS.length - 1
        ? "34 °C and over"
        : `${floor} to ${FLOORS[step + 1]} °C`,
}));

export function heatStep(wbgt: number): number {
  return FLOORS.reduce((best, floor, i) => (wbgt >= floor ? i : best), 0);
}

/** Rest needed in an hour on the same seven-step ramp: none is palest, all of it darkest. */
export function restStep(workMin: number): number {
  const rest = Math.min(60, Math.max(0, 60 - workMin));
  return Math.min(6, Math.ceil(rest / 10));
}
