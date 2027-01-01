/**
 * A reading from the site's own meter, without a connection. The server is what works a reading in. Until it can, this
 * holds the timetable against the same limits, and only ever makes it stricter: what else the server knows, like the
 * heat that has built up in the body, is not known here.
 */
import type { LiveLane, LiveResponse, MeterReading, Stretch } from "../types";
import { boardMinute, DAY, joined, stretchAt } from "./board";
import { hhmm } from "./time";

/** How a reading counts for less and less: site_meter.py has the same two figures. */
const FADE_MIN = 120;
const COUNTS_MIN = 360;
const SLOT = 30;
/** Qatar's law stops outdoor work above this, at any hour: calendar_ban.py. */
const QATAR_C = 32.1;

const tenth = (c: number) => Math.round(c * 10) / 10;

export interface Taken {
  /** On the board's day, by the clock at the site. */
  minute: number;
  /** The same, as the server writes it. */
  at: string;
  /** Our figure then for that kind of place. Null when there is none. */
  ours_c: number | null;
}

/** `heard` is when this device had the answer, by the same clock as the reading. */
export function takenOn(answer: LiveResponse, heard: number, { at, place }: MeterReading): Taken {
  const now = answer.now ?? `${answer.date}T00:00:00`;
  const minute = boardMinute(answer.date, now) + (Date.parse(at) - heard) / 60_000;
  const day = new Date(Date.parse(answer.date) + Math.floor(minute / DAY) * 864e5).toISOString().slice(0, 10);
  const lane = answer.lanes.find((l) => l.place === place);
  const figures = lane ? lane.wbgt_c : answer.slots.map((s) => s.wbgt_c); // the figure for the sun, when nobody works there
  return {
    minute, at: `${day}T${hhmm(((Math.floor(minute) % DAY) + DAY) % DAY)}${now.slice(19)}`,
    ours_c: figures[Math.floor(minute / SLOT)] ?? null,
  };
}

/** What a meter can show, and how far below our figure it is believed: the same as in planning.py. */
const [LEAST_C, MOST_C, FAR_BELOW_C] = [5, 50, 5];

const tooLow = (wbgt_c: number) => `${wbgt_c.toFixed(1)} °C is far below our figure`;

/** What is wrong with a reading, in words, or null. */
export function readingProblem(answer: LiveResponse, { wbgt_c }: MeterReading, { ours_c }: Taken): string | null {
  if (wbgt_c < LEAST_C || wbgt_c > MOST_C) return `A WBGT reading lies between ${LEAST_C} and ${MOST_C} °C. Check what the meter shows.`;
  // With an earlier reading in it, the figure on the board is not our own. The server still knows that one.
  return !answer.reading && ours_c !== null && wbgt_c < ours_c - FAR_BELOW_C
    ? `${tooLow(wbgt_c)} of ${ours_c.toFixed(1)} °C. Check that the meter is showing WBGT and has had 15 minutes to settle.` : null;
}

/** The server can only say so once the connection is back. */
export const refusedLater = (reading: MeterReading, error: Error | null) => error?.message.startsWith(tooLow(reading.wbgt_c)) ?? false;

export function withReading(answer: LiveResponse, heard: number, reading: MeterReading): LiveResponse {
  const { minute, at, ours_c } = takenOn(answer, heard, reading);
  if (ours_c === null) return answer;
  const above_c = tenth(reading.wbgt_c - ours_c);
  const here = Math.floor(minute / SLOT);
  const away = (slot: number) => (slot <= here ? 0 : slot * SLOT - minute);
  /** What the reading adds from its own half hour on, in every kind of place. Below our figure it adds nothing. */
  const adds = (slot: number) =>
    (slot < here || away(slot) >= COUNTS_MIN ? 0 : Math.max(0, above_c) * Math.exp(-away(slot) / FADE_MIN));
  /** The further from the reading, the more of the margin is back that an estimate needs. */
  const margin = (slot: number) => (answer.slots[slot]?.early_c ?? 0) * Math.min(1, away(slot) / 60);

  /** Whichever figure outdoors is the highest: an inspector can stand in the sun, or where the meter was read. */
  const stopsByLaw = (slot: number) => answer.site.country === "QA" && (
    (slot === here && reading.place !== "indoor" && reading.wbgt_c > QATAR_C)
    || (adds(slot) > 0 && (answer.slots[slot]?.wbgt_c ?? 0) + adds(slot) + margin(slot) > QATAR_C));

  const lanes = answer.lanes.map((lane): LiveLane => {
    const wbgt_c = lane.wbgt_c.map((c, slot) => (c === null ? null : tenth(c + adds(slot))));
    const allowed = (c: number) => lane.limits.find((l) => c <= l.up_to_c)?.work_min ?? 0;
    const byLaw = (slot: number) => lane.place !== "indoor" && stopsByLaw(slot);
    const most = lane.work_min.map((planned, slot) => {
      const c = wbgt_c[slot];
      if (planned === null || c === null) return planned;
      if (byLaw(slot)) return 0;
      return adds(slot) ? Math.min(planned, allowed(c + margin(slot))) : planned;
    });
    if (!most.some((m, slot) => m !== lane.work_min[slot])) return { ...lane, wbgt_c };
    const pace = steady(most, here);
    const less = (slot: number) => (pace[slot] ?? 0) < (lane.work_min[slot] ?? 0);
    const stretches = stricter(lane.stretches, pace, Math.floor(minute), (slot) => (byLaw(slot) ? "ban_heat" : "heat"));
    return {
      ...lane, wbgt_c, work_min: pace, stretches,
      stricter: lane.stricter.map((why, slot): LiveLane["stricter"][number] => {
        if (!less(slot)) return why;
        return !byLaw(slot) && allowed(wbgt_c[slot]!) > pace[slot]! ? "early" : null;
      }),
      drinks: lane.drinks.filter((d) => d < minute || stretchAt({ ...lane, stretches }, d).signal === "work"),
    };
  });
  return {
    ...answer, lanes,
    slots: answer.slots.map((s, slot) => ({ ...s, wbgt_c: s.wbgt_c === null ? null : tenth(s.wbgt_c + adds(slot)) })),
    reading: { wbgt_c: reading.wbgt_c, at, place: reading.place, ours_c, above_c, offline: true },
  };
}

/** An hour of work goes by its lowest limit, and a half hour left over belongs to the hour before it, as in planner.py. */
function steady(pace: (number | null)[], from: number): (number | null)[] {
  return pace.map((most, slot) => {
    if (!most || slot < from) return most;
    let [begun, over] = [slot, slot];
    while (pace[begun - 1]) begun--;
    while (pace[over]) over++;
    const last = Math.max(0, Math.floor((over - begun) / 2) - 1);
    const hour = Math.min(last, Math.floor((slot - begun) / 2));
    return Math.min(...pace.slice(begun + 2 * hour, hour === last ? over : begun + 2 * hour + 2).map((m) => m ?? 0));
  });
}

/** The same timetable with no more work an hour than `pace`, from a minute on. */
function stricter(
  stretches: Stretch[], pace: (number | null)[], from: number, why: (slot: number) => "heat" | "ban_heat",
): Stretch[] {
  const out: Stretch[] = [];
  const add = (s: Stretch, start_min: number, end_min: number, change: Partial<Stretch> = {}) => {
    if (end_min > start_min) out.push({ ...s, ...change, start_min, end_min });
  };
  let begun = 0; // when this run of work and the rests in it began
  let hour = -1;
  let least = 60;
  stretches.forEach((s, i) => {
    const before = stretches[i - 1];
    const isRun = (x: Stretch | undefined) => x !== undefined && (x.signal === "work" || (x.signal === "rest" && x.reason === "cycle"));
    if (!isRun(s)) {
      add(s, s.start_min, s.end_min);
      return;
    }
    if (!isRun(before)) [begun, hour] = [s.start_min, -1];
    for (let m = s.start_min; m < s.end_min; m++) {
      const allowed = pace[Math.floor(m / SLOT)] ?? 60;
      if (m >= from && allowed === 0) {
        add(s, m, m + 1, { signal: "stop", reason: why(Math.floor(m / SLOT)), held: undefined });
        [begun, hour] = [m + 1, -1]; // after a stop, work begins with a new hour
        continue;
      }
      const now = Math.floor((m - begun) / 60);
      if (now !== hour) [hour, least] = [now, 60];
      least = Math.min(least, allowed);
      if (m < from) add(s, m, m + 1);
      else if (s.signal === "work" && (m - begun) % 60 >= least) add(s, m, m + 1, { signal: "rest", reason: "cycle" });
      else add(s, m, m + 1);
    }
  });
  return joined(out);
}
