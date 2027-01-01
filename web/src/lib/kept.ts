/**
 * The last timetables, kept in this browser: today's and tomorrow's. With them the board opens on a site without a
 * connection, and a question that can't be answered never takes down a board that still holds.
 */
import type { LiveQuestion, LiveResponse, TodayHours } from "../types";
import { DAY, localTime } from "./board";

export interface Kept {
  /** The site on this device. */
  scope: string;
  /** What it answers, without the readings it has learned from. */
  question: LiveQuestion;
  /** When it arrived, by this device's clock. */
  at: number;
  answer: LiveResponse;
}

const KEY = "heatguard-timetables";
/** Two days for each of the last few sites. */
const MOST = 6;

/** The site, its usual hours and its tasks. Anything else in a question only brings the same board up to date. */
export const boardOf = ({ site, usual, tasks, crew, meter_offset_c, clothing }: LiveQuestion): string =>
  JSON.stringify([{ ...site, name: "" }, usual, tasks, crew.new_arrivals > 0, meter_offset_c, clothing]);

export const sameHours = (a: TodayHours | null, b: TodayHours | null) => JSON.stringify(a) === JSON.stringify(b);

function load(): Kept[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Kept[];
    return Array.isArray(saved) ? saved.filter((k) => k?.question?.site && k.answer?.lanes && k.answer.shift) : [];
  } catch {
    return [];
  }
}

/** One timetable a day for each site: the last one counts, whatever the tasks were called before. */
export function keep(scope: string, question: LiveQuestion, answer: LiveResponse, at: number): void {
  const entry: Kept = { scope, question: { ...question, past_readings: [] }, at, answer };
  const others = load().filter((k) => k.scope !== scope || k.answer.date !== answer.date);
  try {
    localStorage.setItem(KEY, JSON.stringify([...others, entry].slice(-MOST)));
  } catch {
    /* private browsing, or no room: the board needs a connection to open */
  }
}

const nextDay = (date: string) => new Date(Date.parse(date) + 864e5).toISOString().slice(0, 10);

/** A day's timetable holds until midnight at the site, and a night shift's until the shift is over. */
export function covers({ tz, date, shift }: LiveResponse, at: number): boolean {
  const there = localTime(tz, at);
  return there.date === date || (there.date === nextDay(date) && there.minute < shift.end_min - DAY);
}

/** Nothing in it comes from a heat meter, which speaks for its own site only. */
const meterless = ({ reading, learned }: LiveResponse) => !reading && !learned;

/**
 * The kept timetable for this moment: this site's, whatever its tasks were then, or one of another site in the same
 * place with the same tasks. After midnight, last night's shift comes first.
 */
export function keptFor(scope: string, question: LiveQuestion, at: number): Kept | null {
  const board = boardOf(question);
  const now = load().filter((k) => covers(k.answer, at)).sort((a, b) => a.answer.date.localeCompare(b.answer.date));
  return now.find((k) => k.scope === scope) ??
    now.find((k) => boardOf(k.question) === board && meterless(k.answer)) ?? null;
}

/** The kept timetable of this very board for the day after the one on show. */
export function keptAfter(scope: string, question: LiveQuestion, date: string): Kept | null {
  const board = boardOf(question);
  return load().find((k) => k.scope === scope && boardOf(k.question) === board && k.answer.date === nextDay(date)) ?? null;
}
