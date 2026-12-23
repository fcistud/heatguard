import type {
  LeverId, MeterCheck, PlanDay, PlanResponse, PlanSlot, PlanStatus, ShiftLimits, TaskHours, TimeBlock,
} from "../types";
import type { SiteForm } from "./question";
import { usualBlocks } from "./question";
import { hhmm, spans } from "./time";

export interface Stretch extends TimeBlock {
  slot: PlanSlot;
  hottest: number;
}

/** Neighbouring half hours with the same instruction, as one line of a timetable. */
export function stretches(slots: PlanSlot[]): Stretch[] {
  const out: Stretch[] = [];
  for (const s of slots) {
    const last = out[out.length - 1];
    const same =
      last &&
      last.end_min === s.start_min &&
      last.slot.task === s.task &&
      last.slot.work_min === s.work_min &&
      last.slot.new_arrival_min === s.new_arrival_min;
    if (same) {
      last.end_min += 30;
      last.hottest = Math.max(last.hottest, s.wbgt_c);
    } else {
      out.push({ start_min: s.start_min, end_min: s.start_min + 30, slot: s, hottest: s.wbgt_c });
    }
  }
  return out;
}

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

/** What to do, in one line. */
export function headline(plan: PlanResponse, form: SiteForm): string {
  const statuses = plan.days.map((d) => d.status);
  if (!statuses.length || statuses.every((s) => s === "no_data")) return "No weather for these days.";
  if (statuses.every((s) => s === "too_hot" || s === "no_data")) return "No worthwhile shift fits.";
  if (statuses.every((s) => s === "as_usual" || s === "no_data")) return "Keep your usual hours.";
  if (sameBlocks(plan.pattern, usualBlocks(form))) return "Keep your usual hours, with these rests.";
  return `Work ${spans(plan.pattern)}.`;
}

/** Tasks that would get noticeably less time than they do today. */
export function squeezed(tasks: TaskHours[], atLeast: number): TaskHours[] {
  return tasks.filter((t) => t.usual_h - t.plan_h >= atLeast);
}

export const STATUS_TEXT: Record<PlanStatus, string> = {
  as_usual: "Usual shift works",
  moved: "Moved shift",
  cycles_only: "Usual hours, more rest",
  too_hot: "Too hot to be worthwhile",
  no_data: "No weather",
};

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

/** What the site would have to agree to, in words. */
export function leverText(id: LeverId, limits: ShiftLimits): string {
  switch (id) {
    case "start_earlier":
      return `Start as early as ${hhmm(limits.earliest_min)}`;
    case "split_shift":
      return `Allow a split day that ends by ${hhmm(limits.latest_min)}`;
    case "night_work":
      return `Allow night work until ${hhmm(limits.latest_min)}`;
    case "shade_tasks":
      return "Put shade over the tasks now in the sun";
  }
}

export function applyLever(form: SiteForm, id: LeverId, limits: ShiftLimits): SiteForm {
  if (id === "shade_tasks") {
    return { ...form, tasks: form.tasks.map((t) => (t.place === "sun" ? { ...t, place: "shade" } : t)) };
  }
  return { ...form, earliest: limits.earliest_min, latest: limits.latest_min, splitOk: limits.split_ok };
}
