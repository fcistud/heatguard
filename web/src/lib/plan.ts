import type {
  LeverId, MeterCheck, PlanDay, PlanResponse, ShiftLimits, TaskHours, TimeBlock, WeatherProvenance,
} from "../types";
import type { SiteForm } from "./question";
import { usualBlocks } from "./question";
import { hhmm, spans } from "./time";

export function cycle(workMin: number): string {
  if (workMin <= 0) return "Rest in shade";
  if (workMin >= 60) return "Normal breaks";
  return `${workMin} min work, ${60 - workMin} min rest`;
}

/** "30 min work an hour up to 30.0, 15 min up to 31.5, then stop" */
export function whenHotter({ less }: MeterCheck): string {
  const steps = less.map((s, i) => `${s.work_min} min${i ? "" : " work an hour"} up to ${s.up_to_c.toFixed(1)}`);
  return steps.length ? `${steps.join(", ")}, then stop` : "stop";
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Per person per day, averaged over the days that have weather. */
export function averages(days: PlanDay[]) {
  const good = days.filter((d) => d.status !== "no_data");
  const mean = (pick: (d: PlanDay) => number) =>
    good.length ? round1(good.reduce((sum, d) => sum + pick(d), 0) / good.length) : 0;
  return {
    days: good.length,
    scheduled: mean((d) => d.usual.scheduled_h),
    usual: mean((d) => d.usual.inside_h),
    reordered: mean((d) => d.usual.reordered_h),
    plan: mean((d) => d.inside_h),
    over: mean((d) => d.usual.over_h),
    banned: mean((d) => d.usual.banned_h),
  };
}

export function sameBlocks(a: TimeBlock[], b: TimeBlock[]): boolean {
  return a.length === b.length && a.every((x, i) => x.start_min === b[i].start_min && x.end_min === b[i].end_min);
}

/** What has to stand on a sheet or a message that is not ready for a crew. */
export function notReady({ source }: WeatherProvenance, draft = false): string | null {
  const marks = [
    source === "sample" && "Sample forecast, for trying the planner. Not for use on site.",
    source === "archive" && "Recorded weather from a past day. Not for use on site.",
    draft && "Draft translation. A fluent speaker has not checked it yet.",
  ].filter(Boolean);
  return marks.length ? marks.join(" ") : null;
}

/** What to do, in one line. */
export function headline(plan: PlanResponse, form: SiteForm): string {
  const statuses = plan.days.map((d) => d.status);
  if (!statuses.length || statuses.every((s) => s === "no_data")) return "No weather for these days";
  if (statuses.every((s) => s === "too_hot" || s === "no_data")) return "No worthwhile shift fits";
  if (statuses.every((s) => s === "as_usual" || s === "no_data")) return "Keep your usual hours";
  if (sameBlocks(plan.pattern, usualBlocks(form))) return "Keep your usual hours, with more rest";
  return `Work ${spans(plan.pattern)}`;
}

/** Tasks that would get noticeably less time than they do today. */
export function squeezed(tasks: TaskHours[], atLeast: number): TaskHours[] {
  return tasks.filter((t) => t.usual_h - t.plan_h >= atLeast);
}

/** Open on the next shift that has not started yet. */
export function firstOpenDay(plan: PlanResponse): number {
  const now = plan.local_time;
  if (!now) return 0;
  const i = plan.days.findIndex(
    (d) => d.date > now.slice(0, 10) ||
      (d.date === now.slice(0, 10) && d.blocks.length > 0 && hhmm(d.blocks[0].start_min) > now.slice(11)),
  );
  return i < 0 ? Math.max(0, plan.days.length - 1) : i;
}

/** What the site would have to agree to: "This plan with …" */
export function leverText(id: LeverId, limits: ShiftLimits): string {
  switch (id) {
    case "start_earlier":
      return `a start at ${hhmm(limits.earliest_min)}`;
    case "split_shift":
      return `the day split, ending by ${hhmm(limits.latest_min)}`;
    case "night_work":
      return `night work until ${hhmm(limits.latest_min)}`;
    case "shade_tasks":
      return "shade over the tasks now in the sun";
    case "meter_on_site":
      return "a heat meter on site, read every hour";
  }
}

export function applyLever(form: SiteForm, id: LeverId, limits: ShiftLimits): SiteForm {
  if (id === "shade_tasks") {
    return { ...form, tasks: form.tasks.map((t) => (t.place === "sun" ? { ...t, place: "shade" } : t)) };
  }
  if (id === "meter_on_site") return { ...form, hourlyMeter: true };
  return { ...form, earliest: limits.earliest_min, latest: limits.latest_min, splitOk: limits.split_ok };
}
