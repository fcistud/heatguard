/**
 * A crew's hours: one stretch of work and one rest in each, as in board.py. An hour begins with work, and the next one
 * when it is over, whatever came in between. The server counts them in the timetable it has just worked out. Only this
 * browser knows what the crew has done so far, and goes on from there: a new forecast or a meter reading never begins
 * an hour anew, which would cut a rest short.
 */
import type { LiveLane, LiveResponse, Stretch } from "../types";
import { isPause, joined, keepPromise, stretchAt } from "./board";
import { laneKey } from "./lane";

const HOUR = 60;
const SLOT = 30;
const DRINK_MINUTES = 2;
const DRINK_AT = [18, 38, 58];
/** Nobody is called back from a rest or a stop for less work than this. */
export const SOME_MIN = 10;

const slotOf = (minute: number) => Math.floor(minute / SLOT);

/** Work, and the rests that belong to it. */
const isRun = (s: Stretch) => !s.held && (s.signal === "work" || isPause(s));

/** For every minute of work and of the rests in it: when the hour began that it falls in. */
type Hours = (number | undefined)[];

function hoursOf({ stretches }: LiveLane): Hours {
  const hours: Hours = [];
  let from = -Infinity;
  for (const s of stretches.filter(isRun)) {
    for (let m = s.start_min; m < s.end_min; m++) {
      if (m >= from + HOUR) from = m;
      hours[m] = from;
    }
  }
  return hours;
}

const upTo = ({ stretches }: LiveLane, minute: number): Stretch[] =>
  stretches.filter((s) => s.start_min < minute).map((s) => ({ ...s, end_min: Math.min(s.end_min, minute) }));

/** What comes from a minute on, with the runs of work changed minute by minute. */
const ahead = ({ stretches }: LiveLane, from: number, change: (minute: number, was: Stretch) => Partial<Stretch>): Stretch[] =>
  stretches.filter((s) => s.end_min > from).flatMap((s) => {
    const start_min = Math.max(s.start_min, from);
    if (!isRun(s)) return [{ ...s, start_min }];
    return Array.from({ length: s.end_min - start_min }, (_, i) => {
      const m = start_min + i;
      return { ...s, ...change(m, s), start_min: m, end_min: m + 1 };
    });
  });

/**
 * The lane with its work and rests from `now` on laid out in `hours`, by the minutes of work that each half hour
 * allows. Where they are the hours it `had`, it stays as it is.
 */
function laidOut(lane: LiveLane, now: number, hours: Hours, had: Hours): LiveLane {
  const past = upTo(lane, now);
  let begun = !lane.new_arrivals || past.some((s) => s.signal === "work");
  const next = ahead(lane, now, (m, was) => {
    if (hours[m] === had[m]) {
      begun ||= was.signal === "work";
      return {};
    }
    const from = hours[m] ?? m;
    // An hour goes by its lowest limit so far.
    const least = Math.min(...lane.work_min.slice(slotOf(from), slotOf(m) + 1).map((most) => most || HOUR));
    const works = m - from < least;
    begun ||= works;
    if (works) return { signal: "work", reason: "" };
    // New arrivals can come in while the crew rests. They begin with its next hour.
    return begun ? { signal: "rest", reason: "cycle" } : { signal: "stop", reason: "later" };
  });
  return { ...lane, stretches: joined([...past, ...next]) };
}

/**
 * The drinks `given` in hours that go on as they were, and in any other hour one every 20 minutes of work in the heat.
 * Where it is cool the server gave one an hour, and so it stays.
 */
function drinksIn(lane: LiveLane, hours: Hours, now: number, given: number[], givenIn: Hours, lowered: boolean): number[] {
  const works = (m: number) => stretchAt(lane, m).signal === "work";
  const fits = (d: number) => d >= now && works(d) && works(d + DRINK_MINUTES - 1);
  const hot = (d: number) => (lane.work_min[slotOf(d)] ?? HOUR) < HOUR ||
    given.some((g) => slotOf(g) === slotOf(d) && g - (givenIn[g] ?? 0) < DRINK_AT[2]);
  const starts = new Set(hours.filter((from) => from !== undefined && (lowered || givenIn[from] !== from)) as number[]);
  const due = [...starts].flatMap((from) => DRINK_AT.filter((at) => at === DRINK_AT[2] || hot(from + at)).map((at) => from + at));
  const same = given.filter((g) => hours[g] !== undefined && hours[g] === givenIn[g]);
  return [...new Set([...due, ...same].filter(fits))].sort((a, b) => a - b);
}

/**
 * The lane without work from `now` on that would be over again in a few minutes. Where a crew did not begin on the half
 * hour, every break and every stop can have such minutes before it. They rest instead, and a stop that no work would
 * follow goes on.
 */
function worthIt(lane: LiveLane, now: number): LiveLane {
  const idle = (s?: Stretch) => s?.signal === "rest" || s?.signal === "stop";
  const few = (s: Stretch, i: number) => s.signal === "work" && s.start_min >= now && s.end_min - s.start_min < SOME_MIN &&
    idle(lane.stretches[i - 1]) && i + 1 < lane.stretches.length;
  const gone = lane.stretches.filter(few);
  const rests = joined(lane.stretches.map((s) => (gone.includes(s) ? { ...s, signal: "rest", reason: "cycle" } : s)));
  const stretches = rests.map((s, i): Stretch => {
    const [before, next] = [rests[i - 1], rests[i + 1]];
    if (!isPause(s) || s.held || s.start_min < now || before?.signal !== "stop") return s;
    if (next?.signal === "work" && before.reason !== "later") return s;
    return { ...s, signal: "stop", reason: next?.signal === "stop" ? next.reason : before.reason };
  });
  const over = (d: number) => gone.some((s) => s.start_min <= d && d < s.end_min);
  return { ...lane, drinks: lane.drinks.filter((d) => !over(d)), stretches: joined(stretches) };
}

/** A timetable that no other came before. */
export const begun = (answer: LiveResponse, minute: number): LiveResponse =>
  ({ ...answer, lanes: answer.lanes.map((l) => worthIt(l, Math.floor(minute))) });

const crewOf = ({ lanes }: LiveResponse, { task }: LiveLane) => lanes.find((l) => l.task === task && !l.new_arrivals);

interface How {
  /** A crew that rests or has stopped keeps the time it was given. */
  promised?: boolean;
  /** `after` is this timetable with other limits in it, which nobody has laid out yet. */
  lowered?: LiveResponse;
}

/**
 * `after` in place of `before`, with the hours that the crews are in going on. Up to `minute` every lane stays as it
 * was on the board.
 */
export function carryOn(before: LiveResponse, after: LiveResponse, minute: number, how: How = {}): LiveResponse {
  const now = Math.floor(minute);
  const goOn = (lane: LiveLane, crew?: LiveLane): LiveLane => {
    // New arrivals who worked as the crew did until now have its past.
    const was = before.lanes.find((l) => laneKey(l) === laneKey(lane)) ??
      (before.new_arrivals_as_crew ? crewOf(before, lane) : undefined);
    // They rest and stop when the crew on their task does.
    const withCrew = (past: LiveLane, next: LiveLane): LiveLane => {
      const its = (m: number) => (crew && stretchAt(crew, m).signal !== "work" ? stretchAt(crew, m) : {});
      return { ...next, stretches: joined([...upTo(past, now), ...ahead(next, now, its)]) };
    };
    const lay = (one: LiveLane, hours: Hours, had: Hours) => {
      const laid = laidOut(one, now, hours, had);
      return worthIt(withCrew(laid, laid), now);
    };
    const whole = withCrew(was ?? lane, lane);
    const server = hoursOf(crewOf(how.lowered ?? after, lane) ?? lane);
    let hours = hoursOf(crew ?? whole);
    let next = lay(whole, hours, how.lowered ? [] : server);
    const kept = how.promised && was ? keepPromise(was, next, minute, after.drink_minutes) : next;
    if (kept !== next) {
      const had = hours;
      hours = hoursOf(crew ?? kept);
      next = lay(kept, hours, had);
    }
    const past = (was ?? lane).drinks.filter((d) => d < now);
    return { ...next, drinks: [...past, ...drinksIn(next, hours, now, lane.drinks, server, !!how.lowered)] };
  };
  const crews = new Map(after.lanes.filter((l) => !l.new_arrivals).map((l) => [l.task, goOn(l)]));
  return { ...after, lanes: after.lanes.map((l) => (l.new_arrivals ? goOn(l, crews.get(l.task)) : crews.get(l.task)!)) };
}
