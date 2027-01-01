import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LiveLane, LiveResponse, MeterReading } from "../../types";
import {
  boardMinute, clock as clockText, DAY, doing, endAt, grouped, heatAt, lasting, lastWork, localTime, lostToHeat, readingDue,
  signalAt, SIGNALS, startNow, stretchAt, workFrom,
} from "../../lib/board";
import type { Group } from "../../lib/board";
import { hoursNow, placeOf, readingNow, scopeOf, useMemory, usePicked } from "../../lib/boardMemory";
import { real } from "../../lib/clock";
import { exampleDay } from "../../lib/heatSheet";
import { carryOn, SOME_MIN } from "../../lib/hour";
import { boardOf, keptFor, TIMETABLES_KEY } from "../../lib/kept";
import type { SiteForm } from "../../lib/question";
import { formProblem, liveQuestion, savedSites, siteName, usualBlocks } from "../../lib/question";
import { laneKey, laneName, laneNames, REASON, SIGNAL_NAME, WHERE } from "../../lib/lane";
import { forgetReadings, learnFrom, pastReadings, READINGS_KEY } from "../../lib/readings";
import { download, toCsv } from "../../lib/record";
import { signIcon } from "../../lib/sign";
import { hhmm, longDay, spans } from "../../lib/time";
import { useAlarm } from "../../lib/useAlarm";
import type { Watched } from "../../lib/useAlarm";
import { asksNow, NOT_YET_MS, useCalls } from "../../lib/useCalls";
import { useFullScreen } from "../../lib/useFullScreen";
import { askFor, missedBy, SLOW_MS, useLive } from "../../lib/useLive";
import { useOthers } from "../../lib/useOthers";
import { useRecord } from "../../lib/useRecord";
import { useSheet } from "../../lib/useSheet";
import { useTick } from "../../lib/useTick";
import { shareLink } from "../../lib/view";
import { readingProblem, refusedLater, takenOn } from "../../lib/withReading";
import { SiteFormPanel } from "../plan/SiteFormPanel";
import { Drawer } from "../ui/Drawer";
import { Notice } from "../ui/Notice";
import { Table } from "../ui/Table";
import { Twice } from "../ui/Twice";
import { Band, Bands } from "./Band";
import { HeatBar, Limits, Meter } from "./Conditions";
import { DayLanes } from "./DayLanes";
import { HeatSheet } from "./HeatSheet";
import { Ill } from "./Ill";
import { TaskPick } from "./Names";
import { Panel } from "./Panel";
import { Record } from "./Record";
import { ReplayBar } from "./ReplayBar";
import { Strip } from "./Strip";
import { Tiles } from "./Tiles";

/** The last work before a stop is announced this long before it ends, and sounded this long before. */
const LAST_MIN = 15;
const SOON_MIN = 5;
const BLINK_MS = 4000;
/** An answer older than this no longer counts as the weather now. */
const OLD_MS = 10 * 60_000;
/** A meter reading this late goes on record as missed. */
const LATE_MIN = 15;

/** A replay's own clock. */
interface Tape {
  minute: number;
  at: number;
  /** Board minutes for every real minute. */
  speed: number;
  playing: boolean;
}

/** The crews whose signal has just changed, for those who can't hear the alarm. */
function useJustChanged(scope: string, signals: Record<string, string>, clock: number): string[] {
  const [seen, setSeen] = useState({ scope, signals, at: {} as Record<string, number> });
  const changed = seen.scope !== scope ? [] : Object.keys(signals).filter((k) => seen.signals[k] && seen.signals[k] !== signals[k]);
  const other = seen.scope !== scope || Object.keys(signals).some((k) => seen.signals[k] !== signals[k]);
  if (other) {
    setSeen({
      scope, signals,
      at: seen.scope === scope ? { ...seen.at, ...Object.fromEntries(changed.map((k) => [k, clock])) } : {},
    });
  }
  return Object.keys(seen.at).filter((k) => Math.abs(clock - seen.at[k]) < BLINK_MS);
}

/** The signals on the browser's own tab, for a supervisor with other windows open. */
function useTab(groups: Group[], replay: boolean) {
  const [first] = groups;
  const signal = first?.now.signal ?? null;
  const until = groups.length === 1 && Number.isFinite(first.now.end_min) ? ` until ${hhmm(first.now.end_min)}` : "";
  const title = [...new Set(groups.map((g) => SIGNAL_NAME[g.now.signal]))].join(", ") + until;
  useEffect(() => {
    if (!signal) return;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const before = { title: document.title, icon: icon?.href ?? "" };
    document.title = `${title}${replay ? " (replay)" : ""} | HeatGuard`;
    if (icon) icon.href = signIcon(signal);
    return () => {
      document.title = before.title;
      if (icon) icon.href = before.icon;
    };
  }, [signal, title, replay]);
}

function CopyLink({ form }: { form: SiteForm }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(shareLink("live", form)).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <button type="button" className="btn" onClick={copy}>
      {copied ? "Link copied" : "Copy the link"}
    </button>
  );
}

/** Every stretch of each task with its drinks: the board in words. */
function Timetable({ lanes }: { lanes: LiveLane[] }) {
  return (
    <details className="mt-4">
      <summary className="cursor-pointer font-semibold">The day as a list</summary>
      <div className="mt-3 grid gap-x-16 gap-y-8 lg:grid-cols-2">
        {lanes.map((lane) => (
          <div key={laneKey(lane)}>
            <p className="mb-2 font-semibold">{laneName(lane)}</p>
            <Table
              caption={`Signals for ${laneName(lane)} through the day`}
              head={["Time", "Signal", "Drink at", ""]}
              rows={lane.stretches.filter((s) => s.signal !== "off").map((s) => ({
                key: String(s.start_min),
                cells: [
                  `${hhmm(s.start_min)}–${hhmm(s.end_min)}`,
                  SIGNAL_NAME[s.signal],
                  lane.drinks.filter((d) => d >= s.start_min && d < s.end_min).map(hhmm).join(", "),
                  REASON[s.reason],
                ],
              }))}
            />
          </div>
        ))}
      </div>
    </details>
  );
}

interface Props {
  form: SiteForm;
  onChange: (form: SiteForm) => void;
  /** The choice between the sites on this device. */
  sites?: ReactNode;
  /** A past day to play instead of today: its date, or "" for one the server picks. */
  replay: string | null;
  onReplay: (day: string | null) => void;
  /** Another page is open: the board is one line above it, and its alarm goes on. */
  behind?: boolean;
  /** Takes the supervisor back to this board. */
  onOpen?: () => void;
  /** The site and the hours the alarm is on for, or null. */
  onWatch?: (form: SiteForm | null) => void;
}

export function LiveView({ form: typed, onChange, sites, replay, onReplay, behind = false, onOpen, onWatch }: Props) {
  // Half a place, or a task without a name, changes nothing until it is whole. Another place shows no signal at all.
  const problem = formProblem(typed);
  const [good, setGood] = useState(problem ? null : typed);
  if (!problem && good !== typed) setGood(typed);
  const form = problem && good && placeOf(good) === placeOf(typed) ? good : typed;
  const whole = !problem || form !== typed;

  const scope = scopeOf(form);
  const [memory, save] = useMemory(scope);
  const [only, setTask] = usePicked(replay === null ? scope : `${scope} replay`);
  const [taught, setTaught] = useState(() => ({ scope, past: pastReadings(scope) }));
  if (taught.scope !== scope) setTaught({ scope, past: pastReadings(scope) });
  useOthers(READINGS_KEY, () => setTaught({ scope, past: pastReadings(scope) }));
  const [editing, setEditing] = useState<SiteForm | null>(null);
  const [tape, setTape] = useState<Tape | null>(null);
  const [refusal, setRefusal] = useState<{ scope: string; why: string } | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [full, openFull, closeFull] = useFullScreen();
  // What was open over the board is closed when another page is opened.
  const [was, setWas] = useState(behind);
  if (was !== behind) {
    setWas(behind);
    setEditing(null);
    setSheetOpen(false);
  }
  useEffect(() => {
    if (behind) closeFull();
  }, [behind, closeFull]);
  const playing = replay !== null;
  const now = useTick(playing ? 200 : 500);
  const clock = now.date;

  const today = playing ? null : hoursNow(memory, real(clock));
  const extras = {
    today,
    reading: readingNow(memory, real(clock)),
    newArrivalsFrom: memory.arrivals?.from_min ?? null,
    past: taught.past,
  };
  const live = useLive(scope, whole ? liveQuestion(form, extras, replay) : null, now);
  // Another window has changed this site's hours or tasks, and its board already goes by them.
  useOthers(TIMETABLES_KEY, () => {
    const theirs = savedSites().find((s) => s.id === form.id && placeOf(s) === placeOf(form));
    if (playing || !theirs) return;
    const [mine, next] = [form, theirs].map((f) => boardOf(liveQuestion(f, extras)));
    const kept = keptFor(scope, liveQuestion(theirs, extras), real());
    if (next !== mine && kept?.scope === scope && boardOf(kept.question) === next) onChange(theirs);
  });
  const answer = whole && live.answer && (live.answer.now === null) === playing ? live.answer : null;

  // The clock: the server's time at the site, carried on by this device, or the tape of a replay.
  const start = answer?.shift.start_min ?? 0;
  const end = answer?.shift.end_min ?? 0;
  const replayed = playing && answer ? answer.date : null;
  useEffect(() => {
    if (replayed) setTape({ minute: start + 8, at: Date.now(), speed: 60, playing: true });
  }, [replayed, start]);
  const { age } = live;
  let minute = 0;
  if (answer?.now) minute = boardMinute(answer.date, answer.now) + age / 60_000;
  else if (tape) minute = Math.min(end, tape.minute + (tape.playing ? (Math.max(0, clock - tape.at) / 60_000) * tape.speed : 0));
  const jump = (to: number) => setTape((t) => t && { ...t, minute: Math.min(end, Math.max(start, to)), at: Date.now() });
  const change = (next: Partial<Tape>) => setTape((t) => t && { ...t, minute, at: Date.now(), ...next });

  const ended = !playing && answer && memory.ended?.date === answer.date ? memory.ended.at_min : null;
  const all = useMemo(
    () => answer?.lanes.map((l) => (ended === null ? l : endAt(l, ended))) ?? [], [answer, ended],
  );
  const drinkMinutes = answer?.drink_minutes ?? 2;
  const started = answer !== null && (!playing || tape !== null); // a replay's clock starts one redraw later
  const picked = all.find((l) => laneKey(l) === only);
  const task = picked ? only : null;
  // New arrivals stop sooner than the crew, so a screen with one task shows them too.
  const shown = picked ? all.filter((l) => l === picked || (l.new_arrivals && l.task === picked.task)) : all;
  const groups = started ? grouped(shown, minute, drinkMinutes) : [];
  // A screen that shows one task still says so when another has to stop.
  const elsewhere = started && picked && groups.some((g) => g.now.signal !== "stop")
    ? all.filter((l) => !shown.includes(l) && signalAt(l, minute, drinkMinutes).signal === "stop") : [];
  const crewAt = (lane: LiveLane, shift: LiveResponse["shift"]) => {
    const its = signalAt(lane, minute, drinkMinutes);
    const worked = lane.stretches.some((s) => s.signal === "work" && s.start_min < its.stretch.start_min);
    return { lane, key: laneKey(lane), now: its, doing: doing(its, minute, shift), worked, back: workFrom(lane, minute) };
  };
  const everyone = started && answer ? all.map((lane) => crewAt(lane, answer.shift)) : [];
  const crews = everyone.filter((c) => shown.includes(c.lane));
  const board: LiveResponse | null = answer && { ...answer, lanes: all };
  const off = groups.length > 0 && groups.every((g) => g.now.signal === "off");
  const [lead] = groups;
  const heats = shown.map((l) => heatAt(l, minute)).filter((c) => c !== null);
  const hottest = heats.length ? Math.max(...heats) : null;

  // New arrivals have so many hours a day: a fresh forecast must not hand them out twice.
  const arrivals = playing ? undefined : all.find((l) => l.new_arrivals);
  const begun = arrivals?.stretches.find((s) => s.signal === "work" && s.start_min <= minute)?.start_min ?? null;
  const date = answer?.date ?? null;
  useEffect(() => {
    if (begun !== null && date && memory.arrivals?.date !== date) save({ arrivals: { date, from_min: begun } });
  }, [begun, date, memory.arrivals, save]);
  useEffect(() => {
    if (date && !playing && memory.arrivals && memory.arrivals.date !== date) save({ arrivals: null });
  }, [date, playing, memory.arrivals, save]);

  useTab(behind ? [] : groups, playing);

  const over = !playing && off && !all.some((l) => l.stretches.some((s) => s.signal !== "off" && s.end_min > minute));
  const where = siteName(form) || answer?.site.name || "Your site";

  const last = crews.flatMap((c) => {
    const it = lastWork(c.lane, minute);
    return it && it.finish_min - minute <= LAST_MIN ? [{ ...c, ...it }] : [];
  });
  const lasts = [...new Set(last.map((l) => `${l.finish_min} ${l.stop_min}`))].map((time) =>
    last.filter((l) => `${l.finish_min} ${l.stop_min}` === time));

  const showing = `${scope} ${replay} ${date} ${task}`;
  // Every stop is kept, whatever this screen shows, and a screen asks for its own.
  const stops = useCalls(started ? `${scope} ${replay} ${date}` : null, everyone, minute, !playing, clock);
  const calls = stops.calls.filter((c) => crews.some((x) => x.key === c.crew));
  const alarm = useAlarm(showing, crews.map(({ lane, ...crew }): Watched => {
    const soon = last.find((l) => l.key === crew.key && l.finish_min - minute <= SOON_MIN);
    return { ...crew, name: laneName(lane), soon: soon ? String(soon.stop_min) : null, newcomers: lane.new_arrivals };
  }), calls, clock, where);
  const watched = alarm.on && !playing && whole ? form : null;
  useEffect(() => onWatch?.(watched), [onWatch, watched]);
  const changed = useJustChanged(showing, Object.fromEntries(crews.map((c) => [c.key, c.now.signal])), clock);
  const calling = calls.filter((c) => asksNow(c, clock)).map((c) => c.crew);
  const blinks = (g: Group) => g.lanes.some((l) => changed.includes(laneKey(l)) || calling.includes(laneKey(l)));
  const due = board && !playing && form.hourlyMeter ? readingDue(board, memory.read_at, minute) : null;
  const unread = due === null || minute < due + LATE_MIN ? null : due + 60 * Math.floor((minute - due - LATE_MIN) / 60);
  const record = useRecord({
    scope, site: where, board: playing ? null : board, minute, clock, crews: playing ? [] : crews, calls, unread,
  });
  const sheet = useSheet({ scope, site: where, board: playing ? null : board, lanes: all, minute, calls: stops.calls });

  const words = (board?.words ?? []).filter((w) => form.languages.includes(w.code))
    .sort((a, b) => form.languages.indexOf(a.code) - form.languages.indexOf(b.code));

  const sign = useRef<HTMLDivElement>(null);
  const meter = useRef<HTMLInputElement>(null);
  const toSign = () => sign.current?.scrollIntoView?.({ block: "nearest" });
  const toMeter = () => {
    closeFull();
    window.setTimeout(() => {
      meter.current?.scrollIntoView?.({ block: "center" });
      meter.current?.focus({ preventScroll: true });
    });
  };
  const measure = async (reading: MeterReading) => {
    if (!answer) return;
    const taken = takenOn(answer, real(live.at.date), reading);
    const wrong = readingProblem(answer, reading, taken);
    setRefusal(wrong === null ? null : { scope, why: wrong });
    if (wrong) return;
    setMeasuring(true);
    const asked = liveQuestion(form, { ...extras, reading });
    const accept = (read_at: string | null, waits: boolean) => {
      save({ reading, read_at, waits });
      record.write(`Meter reading ${reading.wbgt_c.toFixed(1)} °C ${WHERE[reading.place]}`);
      toSign();
    };
    try {
      // Asked for first, so that a slip of the finger never changes the board.
      const heard = await askFor(asked, SLOW_MS);
      const next = heard.answer;
      const stopped = all.filter((l) => stretchAt(l, minute).signal === "stop" && stretchAt(l, minute).reason !== "new");
      const freed = carryOn(answer, next, minute).lanes.filter((l) =>
        (stretchAt(l, minute).signal === "work" || stretchAt(l, minute).reason === "cycle") &&
        stopped.some((s) => laneKey(s) === laneKey(l)));
      if (freed.length && !window.confirm(
        `At ${reading.wbgt_c.toFixed(1)} °C WBGT the board would end the stop for ${laneNames(freed, all)}. Is the reading right?`,
      )) return;
      live.take(asked, heard);
      setTaught({ scope, past: learnFrom(scope, next) });
      accept(next.reading?.at ?? null, false);
    } catch (e) {
      const missed = missedBy(e);
      // Without an answer this browser works the reading in by itself, as far as it makes the board stricter.
      if (missed !== "question" && live.goOn(asked, missed)) accept(taken.at, true);
      else setRefusal({ scope, why: e instanceof Error ? e.message : "That reading could not be used." });
    } finally {
      setMeasuring(false);
    }
  };
  // A reading that waited for a connection is learned from as soon as the server, and not another window, has worked it in.
  const arrived = memory.waits && !live.missed && !live.answer?.reading?.offline &&
    live.question?.reading?.at === memory.reading?.at ? live.answer : null;
  useEffect(() => {
    if (!arrived?.reading) return;
    setTaught({ scope, past: learnFrom(scope, arrived) });
    save({ waits: false, read_at: arrived.reading.at });
  }, [scope, arrived, save]);
  const meterProblem = refusal?.scope === scope ? refusal.why : null;
  const refused = memory.waits && memory.reading && refusedLater(memory.reading, live.error) ? live.error!.message : null;
  if (refused && refused !== meterProblem) setRefusal({ scope, why: refused });
  useEffect(() => {
    if (refused) save({ reading: null, read_at: null, waits: false });
  }, [refused, save]);

  const startToday = () => {
    if (!answer) return;
    const t = localTime(answer.tz, real(clock));
    save({ hours: { date: t.date, tz: answer.tz, today: startNow(form, t.minute) }, ended: null });
  };
  // Opening another site in the form changes nothing about either of them.
  if (editing && editing.id !== typed.id) setEditing(typed);
  const leaveForm = () => {
    if (editing !== typed && !off) record.write("Site, hours or tasks changed");
    setEditing(null);
  };
  /** Crews that could go back to work now, and for more than a few minutes, if nobody had been promised more time. */
  const eased = !answer || !live.eased ? [] : carryOn(answer, live.eased, minute).lanes.filter((l) => {
    const { signal, end_min } = stretchAt(l, minute);
    return signal === "work" && end_min - minute >= SOME_MIN &&
      shown.some((s) => laneKey(s) === laneKey(l) && stretchAt(s, minute).held);
  });

  const ill = !off && (
    <button type="button" className="board-btn" onClick={() => save({ ill: clock })}>
      Someone is ill
    </button>
  );
  const turnOn = (
    <button
      type="button" className="board-btn board-btn-main"
      onClick={() => {
        void alarm.turnOn();
        if (!off) record.write("Alarm turned on");
      }}
    >
      Turn on the alarm
    </button>
  );
  // While a stop waits for its answer, nothing else is in the way.
  const buttons = calling.length ? <>{ill}{!alarm.on && turnOn}</> : (
    <>
      {ill}
      {alarm.on && !alarm.asleep ? (
        <Twice
          key="alarm" label="Alarm on" sure="Turn the alarm off?" className="board-btn"
          onYes={() => {
            alarm.turnOff();
            if (!off) record.write("Alarm turned off");
          }}
        />
      ) : turnOn}
      {!playing && off && (ended !== null && ended < end && minute < end ? (
        <button
          type="button" className="board-btn"
          onClick={() => {
            save({ ended: null });
            record.write("The shift goes on");
          }}
        >
          Carry on with the shift
        </button>
      ) : (
        <button type="button" className="board-btn" onClick={startToday}>
          Start work now
        </button>
      ))}
      {!playing && !off && board && (
        <Twice
          key="end" label="End the shift" sure="End it for everyone?" className="board-btn"
          onYes={() => {
            save({ ended: { date: board.date, at_min: Math.floor(minute) } });
            record.write("Shift ended by hand");
          }}
        />
      )}
      <button type="button" className="board-btn" onClick={full ? closeFull : openFull}>
        {full ? "Leave full screen" : "Full screen"}
      </button>
    </>
  );

  /** What the board stands on while there is no fresh answer. */
  const meanwhile = () => {
    if (live.other === "tasks") return "The board still has the tasks and hours it had then. Any change has to wait.";
    if (live.other === "hours") return `The board still has the hours it had then, ${hhmm(start)}–${hhmm(end)}. New hours have to wait.`;
    const { reading } = answer!;
    if (reading && !memory.reading) return `The board still goes by your reading at ${reading.at.slice(11, 16)}. Removing it has to wait.`;
    if (!reading?.offline) return "The board goes by the forecast it had then. Check the heat with a meter.";
    return reading.above_c > 0
      ? `The board goes by the forecast it had then, made stricter by your reading at ${reading.at.slice(11, 16)}.`
      : `The board goes by the forecast it had then. Your reading at ${reading.at.slice(11, 16)} is lower and has to wait.`;
  };
  const had = localTime(answer?.tz ?? "UTC", real(live.at.date));
  const old = !playing && answer !== null && age > OLD_MS;
  const answers = groups.filter((g) => g.lanes.some((l) => calls.some((c) => c.crew === laneKey(l))));
  const quiet = alarm.asleep && <Strip onTap={() => void alarm.turnOn()}>The alarm is silent. Tap anywhere to bring it back.</Strip>;
  const said = (
    <p className="sr-only" role="status" aria-live="assertive">
      {groups.map((g) => `${laneNames(g.lanes, all)}: ${SIGNAL_NAME[g.now.signal]}`).join(". ")}
    </p>
  );
  const questions = board && answers.length > 0 && (
    <div className="answers" role="group" aria-label="Has everyone stopped?">
      {answers.map((g) => {
        const keys = g.lanes.map(laneKey);
        const who = all.length > 1 ? laneNames(g.lanes, all) : "";
        const later = keys.some((k) => calling.includes(k)) ? null
          : calls.find((c) => keys.includes(c.crew))?.later ?? null;
        const at = (ms: number) => hhmm(Math.floor(minute + (ms - clock) / 60_000));
        return (
          <div key={keys.join()}>
            <p>
              {who && `${who}: `}
              {later === null
                ? "has everyone stopped?"
                : `not everyone had stopped at ${at(later)}. The alarm asks again at ${at(later + NOT_YET_MS)}.`}
            </p>
            <button
              type="button"
              onClick={() => {
                alarm.hush();
                stops.answer(keys, minute);
                if (!playing) sheet.answer(board.date, keys, minute);
                record.write("Everyone has stopped", laneNames(g.lanes, all));
              }}
            >
              Everyone has stopped
            </button>
            {later === null && (
              <button
                type="button" className="answers-no"
                onClick={() => {
                  alarm.hush();
                  stops.notYet(keys, clock);
                  record.write("Not everyone has stopped", laneNames(g.lanes, all));
                }}
              >
                Not yet
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  if (behind) {
    const signals = [...new Set(groups.map((g) => g.now.signal))].map((signal) => {
      const same = groups.filter((g) => g.now.signal === signal);
      const lanes = same.flatMap((g) => g.lanes);
      return {
        signal, blink: same.some(blinks),
        what: [
          lanes.length < all.length && laneNames(lanes, all),
          same.length === 1 && Number.isFinite(lead.now.end_min) && `until ${hhmm(same[0].now.end_min)}`,
        ].filter(Boolean).join(", "),
      };
    });
    return (
      <>
        {said}
        <button type="button" className="behind" onClick={onOpen}>
          <span className="behind-where">{where}</span>
          {signals.map(({ signal, what, blink }) => (
            <span key={signal} className={`signal signal-${signal}`} data-blink={blink || undefined}>
              <b>{SIGNAL_NAME[signal]}</b> {what}
            </span>
          ))}
          <span className="behind-open">{groups.length ? "" : "No signal. "}Open the live board</span>
        </button>
        {quiet}
        {questions}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 py-4 text-sm sm:text-base">
        <h1 className="text-lg">{where}</h1>
        <p className="text-mid">
          {today ? `Today ${hhmm(today.start_min)}–${hhmm(today.end_min)}` : spans(usualBlocks(form))}
        </p>
        <button type="button" className="link" onClick={() => setEditing(typed)}>
          Change site, hours or tasks
        </button>
        {today && (
          <button type="button" className="link" onClick={() => save({ hours: null, ended: null })}>
            Go back to the usual hours
          </button>
        )}
        {!playing && !alarm.on && (
          <button type="button" className="btn sm:ml-auto" onClick={() => onReplay("")}>
            Replay a hot day
          </button>
        )}
        {playing && !board && (
          <button type="button" className="btn sm:ml-auto" onClick={() => onReplay(null)}>
            Back to today
          </button>
        )}
      </div>

      {problem && <Notice tone="warn" action={{ label: "Change", onClick: () => setEditing(typed) }}>{problem}</Notice>}
      {live.error && !problem && (
        <Notice tone="warn" action={{ label: "Try again", onClick: live.retry }}>
          {live.error.message}{" "}
          {answer ? "The board goes on as it was."
            : !playing && "Until the board is back, go by the site’s own meter and local law."}
        </Notice>
      )}
      {!answer && !live.error && whole && <p className="py-24 text-center text-mid">Working out the signal…</p>}

      {board && lead && (
        <>
          {playing && tape && board.replay_days && (
            <ReplayBar
              date={board.date} days={board.replay_days} minute={minute} from={start} to={end}
              playing={tape.playing && minute < end} speed={tape.speed}
              onPlay={(on) => change({ playing: on, ...(on && minute >= end ? { minute: start } : {}) })}
              onSpeed={(speed) => change({ speed })} onJump={jump} onDay={onReplay}
            />
          )}
          <div ref={sign} className={`whole ${full ? "board-full" : ""}`}>
            {playing && (
              <Strip action={{ label: "Back to today", onClick: () => onReplay(null) }}>
                Replay of {longDay(board.date).replace(/^\w+ /, "")} {board.date.slice(0, 4)}. This is not today.
              </Strip>
            )}
            {board.weather.source === "sample" && (
              <Strip>Sample weather, for trying the board. Do not run a shift on it.</Strip>
            )}
            {!playing && (live.missed || old) && (
              <Strip action={{ label: "Try again", onClick: live.retry }}>
                {live.missed === "connection" ? "No connection since" : "Not updated since"}{" "}
                {had.date === localTime(board.tz, real(clock)).date ? "" : "yesterday at "}{hhmm(had.minute)}. {meanwhile()}
              </Strip>
            )}
            {board.weather.source === "stale" && !live.missed && (
              <Strip>The weather service is not answering, so this is an older forecast. Check the heat with a meter.</Strip>
            )}
            {quiet}
            {alarm.dims && !playing && !off && (
              <Strip>
                This screen may turn itself off, and the alarm with it. Plug it in, turn off battery saver, and set the screen
                never to sleep.
              </Strip>
            )}
            {said}

            {groups.length === 1 ? (
              <Panel
                answer={board} lanes={all} group={lead} words={words} task={task} onTask={setTask} minute={minute}
                tomorrow={playing ? null : form.start} blink={blinks(lead)} full={full}
              >
                {buttons}
              </Panel>
            ) : (
              <>
                <div className="bar">
                  <TaskPick lanes={all} task={task} onTask={setTask}>{picked ? laneName(picked) : "All tasks"}</TaskPick>
                  <p className="bar-where">
                    <span>{where}, </span>
                    {hottest === null ? "no weather" : `${hottest.toFixed(1)}\u00a0°C WBGT`}
                  </p>
                  <p className="board-clock">
                    <span className="sr-only">Time at the site </span>
                    {clockText(minute)}
                  </p>
                </div>
                <Bands count={groups.length} full={full}>
                  {groups.map((g) => (
                    <Band
                      key={g.lanes.map(laneKey).join()} answer={board} lanes={all} group={g} words={words} minute={minute}
                      blink={blinks(g)}
                    />
                  ))}
                </Bands>
              </>
            )}

            {eased.length > 0 && (
              <Strip
                action={{
                  label: "Start again now",
                  onClick: () => {
                    live.release(eased.map(laneKey), minute);
                    record.write("Called back early", laneNames(eased, all));
                  },
                }}
              >
                {shown.length > 1 && `${laneNames(eased, all)}: `}the heat has eased enough to work. Nobody is called back
                early unless you say so.
              </Strip>
            )}
            {lasts.map((group) => (
              <Strip key={group[0].key}>
                {shown.length > 1 && `${laneNames(group.map((l) => l.lane), all)}: `}
                {group[0].finish_min === group[0].stop_min
                  ? `stop at ${hhmm(group[0].stop_min)}. Make the work safe now.`
                  : `last work before the stop at ${hhmm(group[0].stop_min)}. Finish by ${hhmm(group[0].finish_min)} and leave it safe.`}
              </Strip>
            ))}
            {picked && elsewhere.length > 0 && (
              <Strip action={{ label: "Show all tasks", onClick: () => setTask(null) }}>
                {elsewhere.map(laneName).join(", ")}: stop. This screen shows {laneName(picked)} only.
              </Strip>
            )}
            {due !== null && minute >= due && (
              <Strip action={{ label: "Enter it", onClick: toMeter }}>
                Meter reading due since {hhmm(due)}. Until it is in, go by the site’s own heat rule.
              </Strip>
            )}
            {questions}
            {groups.length === 1 ? (
              <Tiles
                lanes={shown} minute={minute} drinkMinutes={drinkMinutes}
                onJump={playing ? (to) => {
                  jump(to);
                  toSign(); // on a phone the sign itself may have been scrolled out of sight
                } : undefined}
              />
            ) : (
              <>
                <div className="bar bar-foot board-buttons">{buttons}</div>
                {!full && (
                  <Tiles lanes={shown} minute={minute} drinkMinutes={drinkMinutes} onJump={playing ? jump : undefined} />
                )}
              </>
            )}
          </div>

          <HeatBar
            answer={board} lanes={shown} minute={minute}
            onMeter={playing ? undefined : toMeter}
          />

          <DayLanes
            title={playing ? "The whole shift" : "Today’s shift"} answer={board} task={task} onTask={setTask}
            minute={minute} onJump={playing ? jump : undefined}
          />
          {over && live.tomorrow && (
            <DayLanes
              title="Tomorrow’s shift" answer={live.tomorrow} task={task} onTask={setTask} minute={minute - DAY}
            />
          )}
          {board.new_arrivals_as_crew && (
            <p className="mt-3 text-sm">It is cool enough for new arrivals to work as the crew does.</p>
          )}
          {shown.some((l) => lostToHeat(l) >= 60) && (
            <p className="mt-4">
              It is too hot for {shown.filter((l) => lostToHeat(l) >= 60).map((l) => `${laneName(l)} for ${lasting(lostToHeat(l))}`).join(", and for ")}{" "}
              of the shift.{" "}
              <a className="link font-semibold" href="#plan">
                Find better hours in the shift plan
              </a>
            </p>
          )}
          <Timetable lanes={shown} />

          <div className="mt-12 grid gap-x-16 gap-y-12 lg:grid-cols-2">
            <div className="min-w-0 space-y-12 max-lg:order-last">
              <Limits lanes={shown} minute={minute} />
              {playing ? (
                <section>
                  <h2 className="text-2xl">Daily heat sheet</h2>
                  <p className="mt-2 max-w-[60ch]">
                    One page a day for the site’s safety file: the heat hour by hour, the work allowed, every stop and when
                    everyone had stopped.
                  </p>
                  <button type="button" className="btn mt-4" onClick={() => setSheetOpen(true)}>
                    See the sheet for this day
                  </button>
                </section>
              ) : (
                <Record
                  entries={record.today}
                  onDownload={() => download(`heatguard-record-${board.date}.csv`, toCsv(record.all))}
                  onSheet={sheet.days.length ? () => setSheetOpen(true) : undefined}
                />
              )}
            </div>
            <div className="min-w-0 space-y-12">
              {!playing && (
                <Meter
                  key={board.reading?.at ?? ""} field={meter} busy={measuring} problem={meterProblem}
                  used={board.reading !== null} onReading={measure} kept={taught.past.length}
                  onForget={() => {
                    save({ reading: null, read_at: null, waits: false });
                    record.write("Meter reading removed");
                  }}
                  onForgetAll={() => {
                    forgetReadings(scope);
                    setTaught({ scope, past: [] });
                  }}
                  hourly={form.hourlyMeter} onHourly={(hourlyMeter) => onChange({ ...form, hourlyMeter })}
                />
              )}
              <section>
                <h2 className="text-2xl">Alarm</h2>
                <p className="mt-2 max-w-[60ch]">
                  Every change of signal has its own sound, and its part of the board blinks. The last work before a stop has
                  a warning. A stop sounds until someone answers it or it is over. If not everyone has stopped, it asks again
                  after five minutes. Keep this page open, the screen on and the volume up. After a reload, the first tap brings
                  the alarm back.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  {SIGNALS.map((s) => (
                    <button key={s} type="button" className="btn" onClick={() => alarm.test(s)}>
                      Hear “{SIGNAL_NAME[s]}”
                    </button>
                  ))}
                </div>
                {!playing && <SoundCheck onTest={() => alarm.test("stop", "stop", "stop")} onResult={record.write} />}
              </section>
              {!playing && (
                <section>
                  <h2 className="text-2xl">On other phones and screens</h2>
                  <p className="mt-2 max-w-[60ch]">
                    Send the link to each foreman, or open it on a screen on site. It carries this site, its hours and its
                    tasks. Meter readings, answers and a shift ended by hand stay on the screen they were entered on, so enter
                    them on the others too.
                  </p>
                  <p className="mt-2 max-w-[60ch]">
                    Put a screen in the shade, facing away from the sun. With three tasks on a full screen, the word can be read
                    from about 7 metres on a tablet and 24 on a 43-inch screen. With one task it is about twice as far. On a
                    noisy site, connect a loudspeaker with its own power.
                  </p>
                  <div className="mt-4">
                    <CopyLink form={form} />
                  </div>
                </section>
              )}
            </div>
          </div>

          <div className="mt-12 space-y-2 border-t border-rule pt-5 [&>p]:max-w-[90ch]">
            <p className="text-sm text-mid">
              <a className="link" href="https://open-meteo.com/" target="_blank" rel="noreferrer">
                {board.weather.attribution}
              </a>
              , interpreted by HeatGuard.{board.nearby && ` ${board.nearby.attribution}.`} Heat{" "}
              {lead && heatAt(lead.lanes[0], minute) === null ? "figures are" : "and signals are"} advice: a supervisor who can
              see the crew decides.
            </p>
            {words.some((w) => !w.reviewed) && (
              <p className="text-sm text-mid">
                The words in other languages are drafts. Have a fluent speaker check them before the crew relies on them.
              </p>
            )}
          </div>
        </>
      )}

      {editing && (
        <Drawer title="Site, hours and tasks" done="Done" onClose={leaveForm}>
          {sites}
          <SiteFormPanel form={typed} onChange={onChange} />
        </Drawer>
      )}
      {sheetOpen && board && (playing || sheet.days.length > 0) && (
        <HeatSheet
          days={playing ? [exampleDay(board, where)] : sheet.days} about={sheet.about} entries={record.ours}
          past={taught.past} today={board.date} minute={minute} example={playing}
          onPeople={sheet.setPeople} onAbout={sheet.setAbout} onClose={() => setSheetOpen(false)}
        />
      )}
      {memory.ill !== null && (
        <Ill
          form={form} where={where} answer={answer} since={Math.max(0, clock - memory.ill) / 60_000}
          onStep={(what) => record.write(what)}
          onClose={() => save({ ill: null })}
        />
      )}
    </>
  );
}

/** Whether a stop is heard at the furthest place somebody works. Worth doing before the first shift. */
function SoundCheck({ onTest, onResult }: { onTest: () => void; onResult: (what: string) => void }) {
  const [step, setStep] = useState<"" | "asked" | "yes" | "no">("");
  const say = useCallback((heard: boolean) => {
    setStep(heard ? "yes" : "no");
    onResult(heard ? "Alarm test: heard at the furthest place" : "Alarm test: not heard at the furthest place");
  }, [onResult]);
  return (
    <div className="mt-5 border-t border-rule pt-4">
      <p className="max-w-[60ch]">
        Before the first shift, send someone to the furthest place where the crew works, with the machines running.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button" className="btn"
          onClick={() => {
            onTest();
            setStep("asked");
          }}
        >
          Sound a stop for 20 seconds
        </button>
        {step === "asked" && (
          <>
            <span>Was it heard there?</span>
            <button type="button" className="btn" onClick={() => say(true)}>Yes</button>
            <button type="button" className="btn" onClick={() => say(false)}>No</button>
          </>
        )}
        {step === "yes" && <span>On record: heard at the furthest place.</span>}
        {step === "no" && <span>On record. Add a loudspeaker, or a second screen near them, and test again.</span>}
      </div>
    </div>
  );
}
