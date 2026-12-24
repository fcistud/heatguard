/** What the live board says at any minute, worked out from the day's timetable. */
import type { LiveLane, LiveResponse, SignalReason, Stretch, TimeBlock, TodayHours } from "../types";
import type { SiteForm } from "./question";

export type Signal = "work" | "drink" | "rest" | "stop" | "off";
export const SIGNALS = ["work", "drink", "rest", "stop"] as const;

export const DAY = 1440;
/** The timetable runs to 06:00 the next morning. */
const HORIZON = 1800;

export interface Now {
  signal: Signal;
  /** The stretch it falls in. A drink comes inside one. */
  stretch: Stretch;
  start_min: number;
  /** When it gives way to the next signal. */
  end_min: number;
}

export function stretchAt(lane: LiveLane, minute: number): Stretch {
  return (
    lane.stretches.find((s) => s.start_min <= minute && minute < s.end_min) ??
    { signal: "off", reason: "", start_min: HORIZON, end_min: Infinity }
  );
}

export function signalAt(lane: LiveLane, minute: number, drinkMinutes: number): Now {
  const stretch = stretchAt(lane, minute);
  const drink = lane.drinks.find((d) => d <= minute && minute < d + drinkMinutes);
  if (drink !== undefined && stretch.signal !== "off") {
    return { signal: "drink", stretch, start_min: drink, end_min: drink + drinkMinutes };
  }
  // A stop for the midday ban can run straight into one for the heat: the signal lasts until both are over.
  const end = lane.stretches.reduce(
    (at, s) => (s.start_min === at && s.signal === stretch.signal ? s.end_min : at), stretch.end_min,
  );
  return { signal: stretch.signal, stretch, start_min: stretch.start_min, end_min: end };
}

export interface Coming {
  at_min: number;
  /** "end": the shift is over. */
  reason: SignalReason | "end";
}

/** When each signal comes next, after this minute. */
export function coming(lane: LiveLane, minute: number, now?: Now): Record<(typeof SIGNALS)[number], Coming | null> {
  const later = lane.stretches.filter((s) => s.start_min > minute);
  const next = (signal: string): Coming | null => {
    // After a drink, the crew goes back to what it was doing.
    if (now?.signal === "drink" && now.stretch.signal === signal && now.end_min < now.stretch.end_min) {
      return { at_min: now.end_min, reason: now.stretch.reason };
    }
    const s = later.find((x) => x.signal === signal);
    return s ? { at_min: s.start_min, reason: s.reason } : null;
  };
  const drink = lane.drinks.find((d) => d > minute);
  const end = next("off");
  return {
    work: next("work"),
    drink: drink === undefined ? null : { at_min: drink, reason: "" },
    rest: next("rest"),
    stop: next("stop") ?? (end && { ...end, reason: "end" }),
  };
}

const later = (lane: LiveLane, minute: number) => lane.stretches.some((s) => s.start_min >= minute);

export interface Turn {
  at_min: number;
  what: string;
}

/**
 * What the countdown runs to. A crew at work wants to know when it rests, and a resting crew when it works
 * again, whatever stops and breaks come in between. Null once the shift is over.
 */
export function turnAt(lane: LiveLane, now: Now, drinkMinutes: number): Turn | null {
  const { stretch } = now;
  if (stretch.signal === "off") return later(lane, now.end_min) ? { at_min: now.end_min, what: "Shift starts" } : null;
  if (now.signal === "drink") {
    const after = signalAt(lane, now.end_min, drinkMinutes).stretch.signal;
    if (after === "work") return { at_min: now.end_min, what: "Back to work" };
    if (after === "stop") return { at_min: now.end_min, what: "Stop" };
  }
  const rest = lane.stretches.filter((s) => s.start_min >= stretch.end_min);
  const next = stretch.signal === "work" ? rest[0] : rest.find((s) => s.signal === "work" || s.signal === "off");
  if (!next || next.signal === "off") return { at_min: next?.start_min ?? stretch.end_min, what: "Shift ends" };
  if (next.signal === "work") return { at_min: next.start_min, what: "Work again" };
  return { at_min: next.start_min, what: next.signal === "stop" ? "Stop" : next.reason === "break" ? "Break" : "Rest" };
}

/** Minutes of work an hour in the half hour a minute falls in. */
export const paceAt = (lane: LiveLane, minute: number) => lane.work_min[Math.floor(minute / 30)] ?? null;
export const heatAt = (lane: LiveLane, minute: number) => lane.wbgt_c[Math.floor(minute / 30)] ?? null;

const EFFORT = ["light", "moderate", "heavy", "very_heavy"];

/** The crew's hardest task: its signal is the one that is safe for all of them. */
export function hardest(lanes: LiveLane[]): number {
  const effort = lanes.map((l) => (l.new_arrivals ? -1 : EFFORT.indexOf(l.intensity)));
  return effort.indexOf(Math.max(...effort));
}

/**
 * A crew that has been told to rest or stop is not called back early because the forecast moved a little.
 * The new timetable takes over when the time they were given is up. Anything stricter counts at once.
 */
export function keepPromise(before: LiveLane, after: LiveLane, minute: number): LiveLane {
  const told = stretchAt(before, minute);
  if (told.signal !== "rest" && told.signal !== "stop") return after;
  const stretches = after.stretches.flatMap((s): Stretch[] => {
    if (s.signal !== "work" || s.end_min <= minute || s.start_min >= told.end_min) return [s];
    const held = { ...told, start_min: Math.max(s.start_min, told.start_min), end_min: Math.min(s.end_min, told.end_min) };
    return [
      { ...s, end_min: held.start_min }, held, { ...s, start_min: held.end_min },
    ].filter((x) => x.end_min > x.start_min);
  });
  return { ...after, stretches: joined(stretches) };
}

/** The shift was ended by hand: nothing comes after it. */
export function endAt(lane: LiveLane, minute: number): LiveLane {
  const over: Stretch = { signal: "off", reason: "", start_min: minute, end_min: HORIZON };
  return {
    ...lane,
    stretches: joined([
      ...lane.stretches.filter((s) => s.start_min < minute).map((s) => ({ ...s, end_min: Math.min(s.end_min, minute) })),
      over,
    ]),
    drinks: lane.drinks.filter((d) => d < minute),
  };
}

function joined(stretches: Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of stretches) {
    const last = out.at(-1);
    if (last && last.signal === s.signal && last.reason === s.reason) last.end_min = s.end_min;
    else out.push({ ...s });
  }
  return out;
}

const halfHourUp = (minute: number) => Math.ceil(minute / 30) * 30;

/**
 * Hours for a crew that starts this minute. With time left in the usual shift, only the start moves.
 * Otherwise they work as long as they usually do, with an hour's break after five.
 */
export function startNow(form: SiteForm, minute: number): TodayHours {
  const start = Math.floor(minute);
  const rests = form.hasBreak && form.breakEnd > form.breakStart;
  if (start < form.end - 30) {
    const ahead = rests && form.breakStart > start && form.breakEnd < form.end;
    return {
      start_min: start,
      end_min: form.end,
      break_start_min: ahead ? form.breakStart : null,
      break_min: ahead ? form.breakEnd - form.breakStart : 0,
    };
  }
  const work = form.end - form.start - (rests ? form.breakEnd - form.breakStart : 0);
  const end = Math.min(HORIZON, halfHourUp(start + work + (work > 300 ? 60 : 0)));
  const pause = halfHourUp(start + 300);
  if (work <= 300 || pause + 60 >= end) {
    // Nobody works on past five hours without a break.
    return { start_min: start, end_min: Math.min(end, pause), break_start_min: null, break_min: 0 };
  }
  return { start_min: start, end_min: end, break_start_min: pause, break_min: 60 };
}

/** A plan's hours for one day, as the board takes them. */
export function hoursOf(blocks: TimeBlock[]): TodayHours {
  const [first, second] = blocks;
  return {
    start_min: first.start_min,
    end_min: (second ?? first).end_min,
    break_start_min: second ? first.end_min : null,
    break_min: second ? second.start_min - first.end_min : 0,
  };
}

/** The minute on the board's day, from the time at the site: past 1440 after midnight on a night shift. */
export function boardMinute(date: string, now: string): number {
  const [day, clock] = now.split("T");
  const [h, m, s] = clock.slice(0, 8).split(":").map(Number);
  const days = Math.round((Date.parse(`${day}T00:00Z`) - Date.parse(`${date}T00:00Z`)) / 864e5);
  return days * DAY + h * 60 + m + (s || 0) / 60;
}

/** The date and the minute of the day in a time zone. */
export function localTime(tz: string, at: number): { date: string; minute: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** "27:14" within the hour, "2 h 05 min" beyond it. */
export function countdown(minutes: number): string {
  if (!Number.isFinite(minutes)) return "";
  const seconds = Math.max(0, Math.ceil(minutes * 60));
  const pad = (n: number) => String(n).padStart(2, "0");
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  const whole = Math.ceil(seconds / 60);
  return `${Math.floor(whole / 60)} h ${pad(whole % 60)} min`;
}

/** "21 min", "2 h", "2 h 05 min" */
export function lasting(minutes: number): string {
  const m = Math.max(1, Math.ceil(minutes));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m / 60} h`;
}

/** Minutes of the shift that are too hot for a task. The break and the midday ban are not the weather's doing. */
export const lostToHeat = (lane: LiveLane) =>
  lane.stretches.reduce((sum, s) => sum + (s.reason === "heat" || s.reason === "strain" ? s.end_min - s.start_min : 0), 0);

/** "10:17:46" */
export function clock(minute: number): string {
  const seconds = Math.floor(minute * 60 + 1e-6);
  return [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

const degrees = (c: number | null) => (c === null ? "" : `${c.toFixed(1)}\u00a0°C`);

/** The board's signal in a sentence: what to do, and why. */
export function because(answer: LiveResponse, lane: LiveLane, now: Now, minute: number): string {
  const { reason } = now.stretch;
  const heat = heatAt(lane, minute);
  const pace = paceAt(lane, minute);
  const back = coming(lane, minute).work;
  const again = back ? "" : " No more work for this task today.";
  if (now.signal === "drink") {
    const cups = lane.drink_ml > 250 ? `${lane.drink_ml} ml, more than a cup` : `${lane.drink_ml} ml, a full cup`;
    return `About ${cups}, whether thirsty or not.`;
  }
  if (now.signal === "work") {
    return pace !== null && pace < 60
      ? `${pace} minutes of work, then ${60 - pace} of rest, each hour at ${degrees(heat)} WBGT.`
      : `No rest breaks needed for the heat at ${degrees(heat)} WBGT. Keep water within reach.`;
  }
  switch (reason) {
    case "cycle": return `Everyone in the shade. It is ${degrees(heat)} WBGT.${again}`;
    case "break": return `Break.${again}`;
    case "ban": return answer.legal.description;
    case "ban_heat": return `The law stops outdoor work above this heat. It is ${degrees(heat)} WBGT.${again}`;
    case "heat": {
      const last = lane.limits.at(-1);
      const limit = last && heat !== null && heat > last.up_to_c ? ` The limit is ${degrees(last.up_to_c)}.` : "";
      return `Too hot for this task, at ${degrees(heat)} WBGT.${limit}${again}`;
    }
    case "strain": return `Too much heat has built up in the body since the shift began.${again}`;
    case "new": return "New arrivals have done their hours in the heat for today.";
    case "no_weather": return "There is no weather for this hour, so there is no signal to work on.";
    default: return "";
  }
}
