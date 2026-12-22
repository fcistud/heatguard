/** Real API answers to the default form. Refresh with scripts/capture_web_fixtures.py. */
import type { PlanQuestion, PlanResponse, ShiftQuestion, SiteCheckResponse } from "../../types";
import plan from "./plan.json";
import siteCheck from "./site_check.json";

export const planAsked = plan.question as PlanQuestion;
export const siteCheckAsked = siteCheck.question as ShiftQuestion;
/** A fresh copy each time, so a test can change it. */
export const planAnswer = () => structuredClone(plan.answer) as unknown as PlanResponse;
export const siteCheckAnswer = () => structuredClone(siteCheck.answer) as unknown as SiteCheckResponse;
