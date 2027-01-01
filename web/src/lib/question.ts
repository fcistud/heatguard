import type {
  Clothing, Country, LiveQuestion, MeterReading, PastReading, PlanQuestion, ShiftQuestion, TaskInput, TimeBlock,
  TodayHours,
} from "../types";
import { dateToday } from "./time";

/** What the form holds. One question drives both the plan and the season check. */
export interface SiteForm {
  /** Goes with the site in a link, so that two sites in one city never share a reading. "" until it is changed. */
  id: string;
  /** A listed place, or "" for one given by coordinates. */
  key: string;
  name: string;
  lat: string;
  lon: string;
  country: Country;
  start: number;
  end: number;
  hasBreak: boolean;
  breakStart: number;
  breakEnd: number;
  earliest: number;
  latest: number;
  splitOk: boolean;
  tasks: TaskInput[];
  crewSize: number;
  newArrivals: number;
  /** Days since their first in the heat, on the date below. -1: they start tomorrow. */
  newArrivalDay: number;
  /** When that was given, as "2026-06-21", or "" in a form from before we asked. */
  newArrivalAsOf: string;
  meterOffset: number;
  /** The site reads a heat meter every hour. The plan then needs no margin, and the board says when a reading is due. */
  hourlyMeter: boolean;
  contact: string;
  /** What one worker-hour costs the site, in local money. 0 = not given. */
  hourCost: number;
  clothing: Clothing;
  /** The languages set large on the board, by their codes. */
  languages: string[];
}

export const COUNTRIES: { code: Country; name: string }[] = [
  { code: "AE", name: "United Arab Emirates" },
  { code: "SA", name: "Saudi Arabia" },
  { code: "QA", name: "Qatar" },
  { code: "KW", name: "Kuwait" },
  { code: "OM", name: "Oman" },
  { code: "BH", name: "Bahrain" },
  { code: "SG", name: "Singapore" },
  { code: "ZZ", name: "Another country" },
];

/** A place with a point of its own has no sample weather, so the planner is asked for the point. */
export const CITIES: { key: string; name: string; country: Country; at?: { lat: number; lon: number } }[] = [
  { key: "dubai", name: "Dubai", country: "AE" },
  { key: "abu_dhabi", name: "Abu Dhabi", country: "AE" },
  { key: "riyadh", name: "Riyadh", country: "SA" },
  { key: "doha", name: "Doha", country: "QA" },
  { key: "kuwait_city", name: "Kuwait City", country: "KW" },
  { key: "muscat", name: "Muscat", country: "OM" },
  { key: "manama", name: "Manama", country: "BH" },
  { key: "singapore", name: "Singapore", country: "SG", at: { lat: 1.35, lon: 103.82 } },
];

/** Last hour of each country's midday ban, to start the form from a lawful shift. */
const BAN_ENDS: Record<Country, number | null> = {
  AE: 900, SA: 900, QA: 930, KW: 960, OM: 930, BH: 960, SG: null, ZZ: null,
};

export const hasMiddayBan = (country: Country) => BAN_ENDS[country] != null;

/** Eight hours. In the Gulf: five in the morning, three once the midday ban is over. */
export function defaultShift(country: Country) {
  const banEnds = BAN_ENDS[country];
  if (banEnds == null) {
    // Singapore's noise limits near homes are looser from 07:00 to 19:00.
    const [earliest, latest] = country === "SG" ? [420, 1140] : [360, 1200];
    return { start: 480, end: 1020, hasBreak: true, breakStart: 720, breakEnd: 780, earliest, latest };
  }
  const start = country === "QA" ? 300 : 360; // Qatar's ban starts at 10:00
  return {
    start, end: banEnds + 180, hasBreak: true, breakStart: start + 300, breakEnd: banEnds, earliest: 240, latest: 1200,
  };
}

/** What most crews on building sites there read, to start the form from. */
const LANGUAGES: Record<Country, string[]> = {
  AE: ["hi", "ur"], SA: ["ur", "bn"], QA: ["ne", "hi"], KW: ["hi", "ar"], OM: ["bn", "hi"], BH: ["hi", "bn"],
  SG: ["bn", "ta"], ZZ: ["hi", "ar"],
};
export const defaultLanguages = (country: Country) => LANGUAGES[country];

export const DEFAULT_FORM: SiteForm = {
  id: "",
  key: "dubai",
  name: "",
  lat: "",
  lon: "",
  country: "AE",
  ...defaultShift("AE"),
  splitOk: true,
  tasks: [
    { name: "Rebar and formwork", intensity: "heavy", place: "sun", hours: 3, critical: false },
    { name: "Blockwork", intensity: "moderate", place: "sun", hours: 3, critical: false },
    { name: "Snagging", intensity: "light", place: "sun", hours: 2, critical: false },
  ],
  crewSize: 50,
  newArrivals: 0,
  newArrivalDay: -1,
  newArrivalAsOf: "",
  meterOffset: 0,
  hourlyMeter: false,
  contact: "",
  hourCost: 0,
  clothing: "normal",
  languages: defaultLanguages("AE"),
};

/** "Tower 4, Dubai", or "" for a point on the map without a name. */
export const siteName = (form: SiteForm) =>
  [form.name.trim(), CITIES.find((c) => c.key === form.key)?.name].filter(Boolean).join(", ");

export function countryOf(form: SiteForm): Country {
  return CITIES.find((c) => c.key === form.key)?.country ?? form.country;
}

/** The usual weekly day off, 0 for Sunday. Nobody gets used to the heat on it. */
const DAY_OFF: Record<Country, number> = { AE: 0, SA: 5, QA: 5, KW: 5, OM: 5, BH: 5, SG: 0, ZZ: 0 };
const LAST_NEW_DAY = 13;

/** The new arrivals' day today: the one that was given, and one more for every working day since. */
export function arrivalDay(form: SiteForm, today = dateToday()): number {
  let day = form.newArrivalDay;
  const off = DAY_OFF[countryOf(form)];
  const until = Date.parse(today);
  for (let at = Date.parse(form.newArrivalAsOf) + 864e5; at <= until && day < LAST_NEW_DAY; at += 864e5) {
    if (day < 0 || new Date(at).getUTCDay() !== off) day++; // "tomorrow" has come, day off or not
  }
  return day;
}

/** Blocks of the usual shift, with the break taken out. */
export function usualBlocks(form: SiteForm): TimeBlock[] {
  const inside = form.hasBreak && form.breakStart > form.start && form.breakEnd < form.end;
  return inside
    ? [
        { start_min: form.start, end_min: form.breakStart },
        { start_min: form.breakEnd, end_min: form.end },
      ]
    : [{ start_min: form.start, end_min: form.end }];
}

/** A stretch too long for a Gulf plan, so the shift changes whatever the weather: `strict_breaks` in planner.py. */
export function breaksTooLittle(form: SiteForm): boolean {
  const [first, second = first] = usualBlocks(form);
  const long = (b: TimeBlock) => b.end_min - b.start_min;
  const worked = second === first ? long(first) : long(first) + long(second);
  const longest = second.start_min - first.end_min < 60
    ? second.end_min - first.start_min
    : Math.max(long(first), long(second));
  return hasMiddayBan(countryOf(form)) && longest > Math.max(300, Math.ceil(worked / 60) * 30);
}

/** What is wrong with the site's place, in words, or null. */
export function placeProblem(form: SiteForm): string | null {
  if (form.key) return null;
  const lat = Number(form.lat);
  const lon = Number(form.lon);
  if (!form.lat.trim() || !form.lon.trim() || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return "Enter the site’s latitude and longitude, or pick a listed city.";
  }
  return Math.abs(lat) > 90 || Math.abs(lon) > 180 ? "Those coordinates are not on the map." : null;
}

/** The first thing to fix, in words, or null when the form can be sent. */
export function formProblem(form: SiteForm): string | null {
  const where = placeProblem(form);
  if (where) return where;
  if (form.end <= form.start) return "The shift must end after it starts.";
  if (form.hasBreak && form.breakEnd <= form.breakStart) return "The break must end after it starts.";
  if (form.hasBreak && form.breakEnd - form.breakStart > 480) return "The break can last up to eight hours.";
  const worked = usualBlocks(form).reduce((sum, b) => sum + b.end_min - b.start_min, 0) / 60;
  if (worked < 2 || worked > 12) return "A shift needs between 2 and 12 working hours.";
  if (form.latest - form.earliest < 120) {
    return "Leave at least two hours between the earliest start and the latest finish.";
  }
  if (!form.tasks.length) return "Add at least one task.";
  if (form.tasks.some((t) => !t.name.trim())) return "Give every task a name.";
  const names = form.tasks.map((t) => t.name.trim().toLowerCase());
  const again = form.tasks.find((_, i) => names.indexOf(names[i]) < i);
  if (again) return `Two tasks are called “${again.name.trim()}”. Give each one a name of its own.`;
  if (form.tasks.some((t) => !(t.hours > 0 && t.hours <= 12))) {
    return "Each task needs more than 0 and at most 12 hours.";
  }
  if (form.newArrivals > form.crewSize) return "New arrivals cannot outnumber the crew.";
  return null;
}

/** The site as the server wants it. */
export function siteQuestion(form: SiteForm): ShiftQuestion["site"] {
  const name = form.name.trim();
  const listed = CITIES.find((c) => c.key === form.key);
  if (listed?.at) return { name: name || listed.name, ...listed.at, country: listed.country };
  if (form.key) return { key: form.key, name };
  return { name, lat: Number(form.lat), lon: Number(form.lon), country: form.country };
}

export function shiftQuestion(form: SiteForm): ShiftQuestion {
  const hasBreak = form.hasBreak && form.breakEnd > form.breakStart;
  return {
    site: siteQuestion(form),
    usual: {
      start_min: form.start,
      end_min: form.end,
      break_start_min: hasBreak ? form.breakStart : null,
      break_min: hasBreak ? form.breakEnd - form.breakStart : 0,
    },
    limits: { earliest_min: form.earliest, latest_min: form.latest, split_ok: form.splitOk },
    tasks: form.tasks.map((t) => ({ ...t, name: t.name.trim() })),
    crew: {
      size: form.crewSize,
      new_arrivals: form.newArrivals,
      new_arrival_day: arrivalDay(form),
    },
    meter_offset_c: form.meterOffset,
    clothing: form.clothing,
  };
}

/** `past`: what the site's meter has shown, for the coming days. A replay stands on recorded weather. */
export function planQuestion(form: SiteForm, replay: boolean, past: PastReading[] = []): PlanQuestion {
  return {
    ...shiftQuestion(form), replay, meter_on_site: form.hourlyMeter, emergency_contact: form.contact.trim(),
    past_readings: replay ? [] : past,
  };
}

export interface LiveExtras {
  today?: TodayHours | null;
  reading?: MeterReading | null;
  newArrivalsFrom?: number | null;
  past?: PastReading[];
}

/** For the live board: today, or with `replayOn` a day of last summer ("" lets the server choose it). */
export function liveQuestion(form: SiteForm, extras: LiveExtras = {}, replayOn: string | null = null): LiveQuestion {
  const live = replayOn === null;
  return {
    ...shiftQuestion(form),
    today: extras.today ?? null,
    reading: (live && extras.reading) || null,
    past_readings: (live && extras.past) || [],
    new_arrivals_from: (live ? extras.newArrivalsFrom : null) ?? null,
    days_ahead: 0,
    replay: !live,
    replay_on: replayOn || null,
  };
}

export const SITES_KEY = "heatguard-sites";
/** From when a browser kept one site only. */
const OLD_KEY = "heatguard-site";
const MOST_SITES = 12;

/** A form from storage or a link, or null when any answer has the wrong shape. */
function asForm(saved: Partial<SiteForm> | null): SiteForm | null {
  try {
    if (!saved || typeof saved !== "object") return null;
    const merged = { ...DEFAULT_FORM, ...saved };
    const keys = Object.keys(DEFAULT_FORM) as (keyof SiteForm)[];
    const form = Object.fromEntries(keys.map((k) => [k, merged[k]])) as unknown as SiteForm;
    const [task] = DEFAULT_FORM.tasks;
    // Links and saved forms from before "put this first" have no such answer.
    if (Array.isArray(form.tasks)) form.tasks = form.tasks.map((t) => ({ ...t, critical: t?.critical ?? false }));
    const ok =
      keys.every((k) => typeof form[k] === typeof DEFAULT_FORM[k]) &&
      Array.isArray(form.tasks) &&
      Array.isArray(form.languages) &&
      ["normal", "double"].includes(form.clothing) &&
      form.tasks.every((t) =>
        (Object.keys(task) as (keyof TaskInput)[]).every((k) => typeof t?.[k] === typeof task[k]),
      );
    return ok ? form : null;
  } catch {
    return null; // a task that is no task
  }
}

/** A short name for a site that no other site is likely to have. */
const newId = () => Math.random().toString(36).slice(2, 10);
export const newSite = (): SiteForm => ({ ...DEFAULT_FORM, id: newId() });

/** Nobody has changed anything on it. */
const untouched = (form: SiteForm) => JSON.stringify({ ...form, id: "" }) === JSON.stringify(DEFAULT_FORM);

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function store(sites: SiteForm[]): SiteForm[] {
  try {
    localStorage.setItem(SITES_KEY, JSON.stringify(sites));
  } catch {
    /* private browsing: the form still works, it is just not remembered */
  }
  return sites;
}

/** Every site filled in on this device, the open one first. Anything unreadable is left out. */
export function savedSites(): SiteForm[] {
  const sites = read(SITES_KEY);
  const forms = (Array.isArray(sites) ? sites : [read(OLD_KEY)]).map((s) => asForm(s as Partial<SiteForm> | null));
  return forms.filter((f) => f !== null).map((f) => (f.id ? f : { ...f, id: newId() }));
}

/** The open site, or a new one. It has its id from the start, so that what the board learns stays with it. */
export function loadForm(): SiteForm {
  const [form = newSite(), ...others] = savedSites();
  store([form, ...others]);
  return form;
}

/** Opens a site on this device. Another window may have added one, so the list is read again first. */
export function saveForm(form: SiteForm): SiteForm[] {
  const others = savedSites().filter((s) => s.id !== form.id && !untouched(s));
  return store([form, ...others].slice(0, MOST_SITES));
}

export const forgetSite = (id: string): SiteForm[] => store(savedSites().filter((s) => s.id !== id));

/** A site from a link. The link carries no phone number, so one entered here stays. */
export function fromLink(linked: SiteForm): SiteForm {
  const mine = savedSites().find((s) => s.id === linked.id);
  return { ...linked, id: linked.id || newId(), contact: mine?.contact ?? "" };
}

/** The form as link text. The part after # is never sent to a server. */
export function encodeForm(form: SiteForm): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ ...form, contact: "" }));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function decodeForm(text: string): SiteForm | null {
  try {
    const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return asForm(JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0)))) as Partial<SiteForm> | null);
  } catch {
    return null;
  }
}
