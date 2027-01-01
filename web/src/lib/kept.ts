/**
 * The last timetables, kept in this browser: today's and tomorrow's. With them the board opens on a site without a
 * connection, and a question that can't be answered never takes down a board that still holds.
 */
import type { LiveQuestion, LiveResponse, TodayHours } from "../types";
import { DAY, localTime } from "./board";

export interface Kept {
  /** The site, its usual hours and its tasks. Anything else in a question only brings the same board up to date. */
  board: string;
  /** Hours changed for the day, if they were. */
  today: TodayHours | null;
  /** When it arrived, by this device's clock. */
  at: number;
  answer: LiveResponse;
}

const KEY = "heatguard-timetables";
/** Two days for each of the last few sites. */
const MOST = 6;

export const boardOf = ({ site, usual, tasks, crew, meter_offset_c, clothing }: LiveQuestion): string =>
  JSON.stringify([{ ...site, name: "" }, usual, tasks, crew.new_arrivals > 0, meter_offset_c, clothing]);

export const sameHours = (a: TodayHours | null, b: TodayHours | null) => JSON.stringify(a) === JSON.stringify(b);

function load(): Kept[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Kept[];
    return Array.isArray(saved) ? saved.filter((k) => k?.answer?.lanes && k.answer.shift) : [];
  } catch {
    return [];
  }
}

export function keep(question: LiveQuestion, answer: LiveResponse, at: number): void {
  const entry: Kept = { board: boardOf(question), today: question.today, at, answer };
  const others = load().filter((k) => k.board !== entry.board || k.answer.date !== answer.date);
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

/** The kept timetable of this board for this moment. After midnight, last night's shift comes first. */
export function keptFor(question: LiveQuestion, at: number): Kept | null {
  const board = boardOf(question);
  return load()
    .filter((k) => k.board === board && covers(k.answer, at))
    .sort((a, b) => a.answer.date.localeCompare(b.answer.date))[0] ?? null;
}

/** The kept timetable of this board for the day after the one on show. */
export function keptAfter(question: LiveQuestion, date: string): Kept | null {
  const board = boardOf(question);
  return load().find((k) => k.board === board && k.answer.date === nextDay(date)) ?? null;
}
