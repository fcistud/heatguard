/** What the live board says at any minute, worked out from the day's timetable. */
import type { LiveLane, LiveResponse, SignalReason, Stretch, TimeBlock, TodayHours } from "../types";
import type { SiteForm } from "./question";
import { hhmm } from "./time";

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

/** What a crew is at. */
export type Doing = "work" | "rest" | "break" | "stop" | "off";

/**
 * On a break nobody is working, so there is nobody to stop. It lasts until its planned end, also when the midday ban
 * begins in the middle of it: that is when the crew would go back to work.
 */
export function doing({ stretch }: Now, minute: number, { break_start_min: from, break_min: long }: TodayHours): Doing {
  const onBreak = from !== null && minute >= from && minute < from + long;
  return stretch.reason === "break" || (onBreak && stretch.signal === "stop") ? "break" : stretch.signal;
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

/** When a crew that is not at work goes to work next, if it does. */
export const workFrom = (lane: LiveLane, minute: number): number | null =>
  lane.stretches.find((s) => s.signal === "work" && s.start_min > minute)?.start_min ?? null;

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
  if (next.signal === "work") {
    const worked = lane.stretches.some((s) => s.signal === "work" && s.start_min < next.start_min);
    return { at_min: next.start_min, what: worked ? "Work again" : "Start work" };
  }
  return { at_min: next.start_min, what: next.signal === "stop" ? "Stop" : next.reason === "break" ? "Break" : "Rest" };
}

/** Minutes of work an hour in the half hour a minute falls in. */
export const paceAt = (lane: LiveLane, minute: number) => lane.work_min[Math.floor(minute / 30)] ?? null;
export const heatAt = (lane: LiveLane, minute: number) => lane.wbgt_c[Math.floor(minute / 30)] ?? null;

const EFFORT = ["light", "moderate", "heavy", "very_heavy"];
const STRICTEST = ["stop", "rest", "drink", "work", "off"];

/** Crews that do the same until the same time. They stand as one on the board. */
export interface Group {
  /** The hardest task first: its reasons speak for the others. */
  lanes: LiveLane[];
  now: Now;
  turn: Turn | null;
}

/** Every crew on site, those with the same signal together, the strictest signal on top. */
export function grouped(lanes: LiveLane[], minute: number, drinkMinutes: number): Group[] {
  const effort = (l: LiveLane) => (l.new_arrivals ? -1 : EFFORT.indexOf(l.intensity));
  const groups: Group[] = [];
  for (const lane of [...lanes].sort((a, b) => effort(b) - effort(a))) {
    const now = signalAt(lane, minute, drinkMinutes);
    const { reason } = now.stretch;
    const none = reason === "new" || (reason === "later" && !coming(lane, minute).work);
    const turn = none ? null : turnAt(lane, now, drinkMinutes);
    const same = groups.find(
      (g) => g.now.signal === now.signal && g.turn?.at_min === turn?.at_min && g.turn?.what === turn?.what,
    );
    if (same) same.lanes.push(lane);
    else groups.push({ lanes: [lane], now, turn });
  }
  return groups.sort((a, b) => STRICTEST.indexOf(a.now.signal) - STRICTEST.indexOf(b.now.signal));
}

export interface LastWork {
  /** When the last work before the stop ends. */
  finish_min: number;
  stop_min: number;
}

/**
 * For a crew in its last stretch of work before a stop. Tools go down when this stretch ends, which is often well
 * before the stop itself: the rest that belongs to it comes in between.
 */
export function lastWork(lane: LiveLane, minute: number): LastWork | null {
  const here = stretchAt(lane, minute);
  if (here.signal !== "work") return null;
  const after = lane.stretches.find(
    (s) => s.start_min >= here.end_min && !(s.signal === "rest" && s.reason !== "break"),
  );
  return after?.signal === "stop" ? { finish_min: here.end_min, stop_min: after.start_min } : null;
}

/** A rest between two stretches of work. */
export const isPause = ({ signal, reason }: Stretch) => signal === "rest" && reason === "cycle";

/**
 * A crew that has been told to rest or stop until a time is not called back before it because the forecast moved.
 * Anything stricter counts at once.
 */
export function keepPromise(before: LiveLane, after: LiveLane, minute: number, drinkMinutes: number): LiveLane {
  const now = signalAt(before, minute, drinkMinutes);
  const told = now.stretch;
  // New arrivals who have yet to begin are not called back: their hours can move to a better time.
  if ((told.signal !== "rest" && told.signal !== "stop") || told.reason === "later") return after;
  const until = turnAt(before, now, drinkMinutes)?.at_min ?? told.end_min;
  const soon = (s: Stretch) => s.end_min > minute && s.start_min < until;
  // The rests between work are part of it: a stop that gave way to them would begin again after each.
  const eases = (s: Stretch) => s.signal === "work" || (told.signal === "stop" && isPause(s));
  if (!after.stretches.some((s) => soon(s) && eases(s))) return after;
  // Nor is a later one left standing alone: an hour begins with work. The rest that a crew is in goes on.
  const early = (s: Stretch) => soon(s) && (eases(s) || (isPause(s) && s.start_min > minute));
  const stretches = joined(after.stretches.flatMap((s): Stretch[] => {
    if (!early(s)) return [s];
    const held = {
      ...told, held: true, start_min: Math.max(s.start_min, told.start_min), end_min: Math.min(s.end_min, until),
    };
    return [
      { ...s, end_min: held.start_min }, held, { ...s, start_min: held.end_min },
    ].filter((x) => x.end_min > x.start_min);
  }));
  const lane = { ...after, stretches };
  return { ...lane, drinks: after.drinks.filter((d) => stretchAt(lane, d).signal === "work") };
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

export function joined(stretches: Stretch[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of stretches) {
    const last = out[out.length - 1];
    if (last && last.signal === s.signal && last.reason === s.reason && last.held === s.held) last.end_min = s.end_min;
    else out.push({ ...s });
  }
  return out;
}

const halfHourUp = (minute: number) => Math.ceil(minute / 30) * 30;
/** Work that begins up to this long before the usual start is the same shift, begun early. */
const EARLY_MIN = 120;

/**
 * Hours for a crew that starts this minute. In the usual shift, or shortly before it, only the start moves.
 * Otherwise they work as long as they usually do, with an hour's break after five.
 */
export function startNow(form: SiteForm, minute: number): TodayHours {
  const start = Math.floor(minute);
  const rests = form.hasBreak && form.breakEnd > form.breakStart;
  if (start >= form.start - EARLY_MIN && start < form.end - 30) {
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
  const [h, m, s] = (clock.match(/^[\d:]+/)?.[0] ?? "").split(":").map(Number);
  const days = Math.round((Date.parse(`${day}T00:00Z`) - Date.parse(`${date}T00:00Z`)) / 864e5);
  return days * DAY + h * 60 + m + (s || 0) / 60;
}

/** Nobody is outdoors: the shift is off, or it is the break or the midday ban. */
const idle = (lane: LiveLane, minute: number) => {
  const { signal, reason } = stretchAt(lane, minute);
  return signal === "off" || reason === "break" || reason === "ban";
};

/**
 * When the next meter reading is due on a site that takes one every hour: as work begins, also after the break, and an
 * hour after the last one. Null while nobody is at work.
 */
export function readingDue({ date, lanes }: LiveResponse, last: string | null, minute: number): number | null {
  if (lanes.every((l) => idle(l, minute))) return null;
  const starts = lanes.flatMap((l) => l.stretches.map((s) => s.start_min)).filter((m) => m <= minute).sort((a, b) => b - a);
  const began = starts.find((m) => lanes.every((l) => idle(l, m - 1))) ?? minute;
  return last === null ? began : Math.max(began, Math.floor(boardMinute(date, last)) + 60);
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

/** "2 h 05 min", "14 min", and "40 s" in the last minute: nothing that could be read as a time of day. */
export function countdown(minutes: number): string {
  if (!Number.isFinite(minutes)) return "";
  const seconds = Math.max(0, Math.ceil(minutes * 60));
  return seconds < 60 ? `${seconds} s` : lasting(minutes);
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

/** "10:17" */
export const clock = (minute: number) => hhmm(Math.floor(minute + 1e-6));

const degrees = (c: number | null) => (c === null ? "" : `${c.toFixed(1)}\u00a0°C`);

const DRINK = "Keep drinking, a cup every 20 minutes.";

/** Qatar's law stops outdoor work above this, at any hour: calendar_ban.py. */
export const QATAR_C = 32.1;

/** The law looks at whichever heat outdoors is the highest: in open sun, where the crew works, or on the meter. */
function overTheLaw({ date, slots, reading }: LiveResponse, lane: LiveLane, minute: number): string {
  const slot = Math.floor(minute / 30);
  const read = reading && reading.place !== "indoor" && Math.floor(boardMinute(date, reading.at) / 30) === slot;
  const [[most, where]] = ([
    [slots[slot]?.wbgt_c ?? null, "in open sun"], [heatAt(lane, minute), "where this crew works"],
    [read ? reading.wbgt_c : null, "on the meter"],
  ] as [number | null, string][]).sort(([a], [b]) => (b ?? -Infinity) - (a ?? -Infinity));
  const law = `Qatar’s law stops outdoor work above ${degrees(QATAR_C)} WBGT, at any hour.`;
  if (most === null) return law;
  return most > QATAR_C ? `${law} It is ${degrees(most)} ${where}.`
    : `${law} ${degrees(most)} ${where} is an estimate, and too close to that.`;
}

/** The board's signal in a sentence: what to do, and why. */
export function because(answer: LiveResponse, lane: LiveLane, now: Now, minute: number): string {
  const { reason, held } = now.stretch;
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
  if (held) return `It is a little cooler than when this began. Nobody is called back before the time they were given. ${DRINK}`;
  switch (reason) {
    case "cycle": return `Everyone in the shade, with water. It is ${degrees(heat)} WBGT.${again}`;
    case "break": return `Break. ${DRINK}${again}`;
    case "ban": return `${answer.legal.description} ${DRINK}`;
    case "ban_heat": return `${overTheLaw(answer, lane, minute)} ${DRINK}${again}`;
    case "heat": {
      const limit = lane.limits[lane.limits.length - 1]?.up_to_c ?? null;
      const over = limit === null || heat === null || heat > limit;
      return (over
        ? `Too hot for this task, at ${degrees(heat)} WBGT.${limit === null ? "" : ` The limit is ${degrees(limit)}.`}`
        : `${degrees(heat)} WBGT is an estimate, and too close to the limit of ${degrees(limit)} for this task.`
      ) + ` ${DRINK}${again}`;
    }
    case "strain": return `Too much heat has built up in the body since the shift began. ${DRINK}${again}`;
    case "short": return `Work would have to stop again within half an hour. ${DRINK}${again}`;
    case "later":
      if (back) return `New arrivals begin at ${hhmm(back.at_min)}. Their hours are in the coolest part of the shift. ${DRINK}`;
      return lane.new_arrival_day !== null && lane.new_arrival_day < 0
        ? "New arrivals start tomorrow. Today they stay out of the heat." : "New arrivals have no hours in the heat in this shift.";
    case "new": return `New arrivals have no more hours in the heat today. ${DRINK}`;
    case "no_weather": return "There is no weather for this hour, so there is no signal to work on.";
    default: return "";
  }
}
