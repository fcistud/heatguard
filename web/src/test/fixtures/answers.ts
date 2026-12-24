/** Real API answers to the default form. Refresh with scripts/capture_web_fixtures.py. */
import type {
  LiveQuestion, LiveResponse, PlanQuestion, PlanResponse, ShiftQuestion, SiteCheckResponse,
} from "../../types";
import live from "./live.json";
import plan from "./plan.json";
import siteCheck from "./site_check.json";

export const planAsked = plan.question as PlanQuestion;
export const siteCheckAsked = siteCheck.question as ShiftQuestion;
export const liveAsked = live.question as LiveQuestion;
/** A fresh copy each time, so a test can change it. */
export const planAnswer = () => structuredClone(plan.answer) as unknown as PlanResponse;
export const siteCheckAnswer = () => structuredClone(siteCheck.answer) as unknown as SiteCheckResponse;
/** 17 May 2025 in Dubai: too hot for rebar from 10:00, a break from 11:00 to 15:00, and no midday ban yet. */
export const replayAnswer = () => structuredClone(live.answer) as unknown as LiveResponse;
/** The same day, as if it were on now. */
export const liveAnswer = (time: string): LiveResponse => ({
  ...replayAnswer(),
  weather: { ...replayAnswer().weather, source: "live", as_of: "2025-05-17T01:55:00+00:00" },
  now: `2025-05-17T${time}+04:00`,
  replay_days: null,
});
