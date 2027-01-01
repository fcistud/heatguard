import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { LiveLane, LiveResponse, MeterReading } from "../../types";
import { api, ApiError } from "../../api";
import {
  boardMinute, coming, DAY, endAt, hardest, lasting, localTime, lostToHeat, signalAt, SIGNALS, startNow, stretchAt,
} from "../../lib/board";
import type { Now } from "../../lib/board";
import { hoursNow, placeOf, readingNow, recall, remember } from "../../lib/boardMemory";
import type { BoardMemory } from "../../lib/boardMemory";
import type { SiteForm } from "../../lib/question";
import { CITIES, formProblem, liveQuestion, usualBlocks } from "../../lib/question";
import { laneKey, laneName, REASON, SIGNAL_NAME, WHERE } from "../../lib/lane";
import { ticking } from "../../lib/ticking";
import { hhmm, spans } from "../../lib/time";
import { useAlarm } from "../../lib/useAlarm";
import type { Watched } from "../../lib/useAlarm";
import { useFullScreen } from "../../lib/useFullScreen";
import { useLive } from "../../lib/useLive";
import { download, toCsv } from "../../lib/record";
import { useRecord } from "../../lib/useRecord";
import type { Shown } from "../../lib/useRecord";
import { shareLink } from "../../lib/view";
import { SiteFormPanel } from "../plan/SiteFormPanel";
import { Notice } from "../ui/Notice";
import { Table } from "../ui/Table";
import { Arrivals } from "./Arrivals";
import { HeatBar, Limits, Meter } from "./Conditions";
import { signIcon } from "../../lib/sign";
import { DayLanes } from "./DayLanes";
import { Panel } from "./Panel";
import { Record } from "./Record";
import { ReplayBar } from "./ReplayBar";
import { Tiles } from "./Tiles";

const SOON_MIN = 5;
const BLINK_MS = 4000;

/** A replay's own clock. */
interface Tape {
  minute: number;
  at: number;
  /** Board minutes for every real minute. */
  speed: number;
  playing: boolean;
}

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => ticking(everyMs, () => setNow(Date.now())), [everyMs]);
  return now;
}

/** True for a few seconds after the signal of the same crew changes, for those who can't hear the alarm. */
function useJustChanged(signal: string | null, crew: string | null, clock: number): boolean {
  const [seen, setSeen] = useState({ signal, crew, at: 0 });
  if (signal !== seen.signal || crew !== seen.crew) {
    setSeen({ signal, crew, at: crew !== null && crew === seen.crew ? clock : 0 });
  }
  return clock - seen.at < BLINK_MS;
}

/** The signal on the browser's own tab, for a supervisor with other windows open. */
function useTab(now: Now | null, replay: boolean) {
  const signal = now?.signal ?? null;
  const until = now && Number.isFinite(now.end_min) ? hhmm(now.end_min) : null;
  useEffect(() => {
    if (!signal) return;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const before = { title: document.title, icon: icon?.href ?? "" };
    document.title = `${SIGNAL_NAME[signal]}${until ? ` until ${until}` : ""}${replay ? " (replay)" : ""} | HeatGuard`;
    if (icon) icon.href = signIcon(signal);
    return () => {
      document.title = before.title;
      if (icon) icon.href = before.icon;
    };
  }, [signal, until, replay]);
}

/** The site, its hours and its tasks, in a drawer beside the board. */
function Drawer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-30 bg-[#17181b66]" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box} role="dialog" aria-modal="true" aria-label="Site, hours and tasks" tabIndex={-1}
        className="h-full w-full max-w-[380px] overflow-y-auto bg-white px-6 pb-10 outline-none"
      >
        <div className="sticky top-0 z-10 -mx-6 mb-6 flex items-center justify-between border-b border-rule bg-white px-6 py-3">
          <p className="text-lg font-semibold">Site, hours and tasks</p>
          <button type="button" className="btn btn-main" onClick={onClose}>
            Done
          </button>
        </div>
        {children}
      </div>
    </div>
  );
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

/** Every stretch of the picked task with its drinks: the board in words. */
function Timetable({ lane }: { lane: LiveLane }) {
  const rows = lane.stretches.filter((s) => s.signal !== "off");
  return (
    <details className="mt-4">
      <summary className="cursor-pointer font-semibold">The day as a list</summary>
      <div className="mt-3 max-w-[640px]">
        <Table
          caption={`Signals for ${lane.task} through the day`}
          head={["Time", "Signal", "Drink at", ""]}
          rows={rows.map((s) => ({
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
    </details>
  );
}

interface Props {
  form: SiteForm;
  onChange: (form: SiteForm) => void;
  /** A past day to play instead of today: its date, or "" for one the server picks. */
  replay: string | null;
  onReplay: (day: string | null) => void;
}

export function LiveView({ form, onChange, replay, onReplay }: Props) {
  const [memory, setMemory] = useState<BoardMemory>(() => recall(form));
  const place = placeOf(form);
  if (memory.place !== place) setMemory(recall(form)); // another site: its own reading and hours
  const save = useCallback((change: Partial<BoardMemory>) => {
    setMemory((m) => {
      const next = { ...m, ...change };
      remember(next);
      return next;
    });
  }, []);

  const [editing, setEditing] = useState(false);
  const [task, setTask] = useState<string | null>(null);
  const [tape, setTape] = useState<Tape | null>(null);
  const [meterProblem, setMeterProblem] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [full, openFull, closeFull] = useFullScreen();
  const playing = replay !== null;
  const now = useNow(playing ? 200 : 500);

  const problem = formProblem(form);
  const today = playing ? null : hoursNow(memory, now);
  const extras = {
    today,
    reading: readingNow(memory, now),
    newArrivalsFrom: memory.arrivals?.from_min ?? null,
  };
  const live = useLive(problem ? null : liveQuestion(form, extras, replay));
  const answer = live.answer && (live.answer.now === null) === playing ? live.answer : null;

  // The clock: the server's time at the site, carried on by this device, or the tape of a replay.
  const { at } = live;
  const start = answer?.shift.start_min ?? 0;
  const end = answer?.shift.end_min ?? 0;
  const replayed = playing && answer ? answer.date : null;
  useEffect(() => {
    if (replayed) setTape({ minute: start + 8, at: Date.now(), speed: 60, playing: true });
  }, [replayed, start]);
  let minute = 0;
  if (answer?.now) minute = boardMinute(answer.date, answer.now) + Math.max(0, now - at) / 60_000;
  else if (tape) minute = Math.min(end, tape.minute + (tape.playing ? (Math.max(0, now - tape.at) / 60_000) * tape.speed : 0));
  const jump = (to: number) => setTape((t) => t && { ...t, minute: Math.min(end, Math.max(start, to)), at: Date.now() });
  const change = (next: Partial<Tape>) => setTape((t) => t && { ...t, minute, at: Date.now(), ...next });

  const ended = !playing && answer && memory.ended?.date === answer.date ? memory.ended.at_min : null;
  const lanes = answer?.lanes.map((l) => (ended === null ? l : endAt(l, ended))) ?? [];
  const found = lanes.findIndex((l) => laneKey(l) === task);
  const index = found < 0 ? hardest(lanes) : found;
  const lane = lanes[index];
  const board: LiveResponse | null = answer && { ...answer, lanes };
  const started = !playing || tape !== null; // a replay's clock starts one redraw later
  const signal = board && lane && started ? signalAt(lane, minute, board.drink_minutes) : null;
  // New arrivals have their own signal beside the crew's, unless theirs is the one on the board.
  const beside = signal ? lanes.find((l) => l.new_arrivals && l !== lane) : undefined;
  const besideNow = board && beside ? signalAt(beside, minute, board.drink_minutes) : null;

  // New arrivals have so many hours a day: a fresh forecast must not hand them out twice.
  const arrivals = playing ? undefined : lanes.find((l) => l.new_arrivals);
  const begun = arrivals?.stretches.find((s) => s.signal === "work" && s.start_min <= minute)?.start_min ?? null;
  const date = answer?.date ?? null;
  useEffect(() => {
    if (begun !== null && date && memory.arrivals?.date !== date) save({ arrivals: { date, from_min: begun } });
  }, [begun, date, memory.arrivals, save]);
  useEffect(() => {
    if (date && !playing && memory.arrivals && memory.arrivals.date !== date) save({ arrivals: null });
  }, [date, playing, memory.arrivals, save]);

  useTab(signal, playing);

  const over = !playing && signal?.signal === "off" && !lanes.some((l) => l.stretches.some(
    (s) => s.signal !== "off" && s.end_min > minute,
  ));
  const stop = lane && coming(lane, minute).stop;
  const soon = stop && stop.reason !== "end" && stop.at_min - minute <= SOON_MIN ? stop.at_min : null;
  const working = lane ? stretchAt(lane, minute).signal === "work" : false;
  const had = localTime(answer?.tz ?? "UTC", at);
  const city = CITIES.find((c) => c.key === form.key)?.name;
  const where = [form.name.trim(), city].filter(Boolean).join(", ") || answer?.site.name || "Your site";
  const shown: Shown[] = [];
  if (lane && signal) shown.push({ lane, now: signal });
  if (beside && besideNow) shown.push({ lane: beside, now: besideNow });
  const keyOf = (l: LiveLane | undefined) => (l && signal ? `${place} ${replay} ${laneKey(l)}` : "");
  const alarm = useAlarm(shown.map(({ lane: l, now: its }, i): Watched => ({
    key: keyOf(l), now: its, stopSoon: i === 0 && working && soon !== null ? String(soon) : null,
    about: `${laneName(l)}, ${where}`, aside: i > 0,
  })), now);
  const calling = alarm.calling.includes(keyOf(lane));
  const changed = useJustChanged(signal?.signal ?? null, keyOf(lane) || null, now);
  const besideChanged = useJustChanged(besideNow?.signal ?? null, keyOf(beside) || null, now);
  const record = useRecord(where, playing ? null : board, minute, shown);

  const meter = useRef<HTMLInputElement>(null);
  const pick = (i: number) => setTask(laneKey(lanes[i]));
  const measure = async (reading: MeterReading) => {
    setMeasuring(true);
    setMeterProblem(null);
    try {
      // Asked for first, so that a slip of the finger never takes the board down.
      await api.live(liveQuestion(form, { ...extras, reading }));
      save({ reading });
      if (lane) record.write(`Meter reading ${reading.wbgt_c.toFixed(1)} °C ${WHERE[reading.place]}`, lane);
    } catch (e) {
      setMeterProblem(e instanceof Error ? e.message : "That reading could not be used.");
    } finally {
      setMeasuring(false);
    }
  };

  const startToday = () => {
    if (!answer) return;
    const t = localTime(answer.tz, now);
    save({ hours: { date: t.date, tz: answer.tz, today: startNow(form, t.minute) }, ended: null });
  };

  const buttons = board && lane && signal && (
    <>
      {calling && (
        <button
          type="button" className="board-btn board-btn-answer"
          onClick={() => {
            alarm.answer(keyOf(lane));
            record.write("Everyone has stopped", lane);
          }}
        >
          Everyone has stopped
        </button>
      )}
      <button
        type="button" className={`board-btn ${alarm.on && !alarm.asleep ? "" : "board-btn-main"}`} aria-pressed={alarm.on}
        onClick={alarm.on && !alarm.asleep ? alarm.turnOff : alarm.turnOn}
      >
        {alarm.on ? (alarm.asleep ? "Alarm silent" : "Alarm on") : "Turn on the alarm"}
      </button>
      {!playing && signal.signal === "off" && (ended !== null && ended < end && minute < end ? (
        <button type="button" className="board-btn" onClick={() => save({ ended: null })}>
          Carry on with the shift
        </button>
      ) : (
        <button type="button" className="board-btn" onClick={startToday}>
          Start work now
        </button>
      ))}
      {!playing && signal.signal === "off" && (
        <button type="button" className="board-btn" onClick={() => onReplay("")}>
          Replay a hot day
        </button>
      )}
      {!playing && signal.signal !== "off" && (
        <button type="button" className="board-btn" onClick={() => save({ ended: { date: board.date, at_min: Math.floor(minute) } })}>
          End the shift
        </button>
      )}
      <button type="button" className="board-btn" onClick={full ? closeFull : openFull}>
        {full ? "Leave full screen" : "Full screen"}
      </button>
    </>
  );

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 py-4 text-sm sm:text-base">
        <h1 className="text-lg">{where}</h1>
        <p className="text-mid">
          {today ? `Today ${hhmm(today.start_min)}–${hhmm(today.end_min)}` : spans(usualBlocks(form))}
        </p>
        <button type="button" className="link" onClick={() => setEditing(true)}>
          Change site, hours or tasks
        </button>
        {today && (
          <button type="button" className="link" onClick={() => save({ hours: null, ended: null })}>
            Go back to the usual hours
          </button>
        )}
        {!playing && signal?.signal !== "off" && (
          <button type="button" className="btn sm:ml-auto" onClick={() => onReplay("")}>
            Replay a hot day
          </button>
        )}
      </div>

      {problem && <Notice tone="warn" action={{ label: "Change", onClick: () => setEditing(true) }}>{problem}</Notice>}
      {live.error && !problem && (
        <Notice tone="warn" action={{ label: "Try again", onClick: live.retry }}>
          {live.error instanceof ApiError && live.error.kind === "network"
            ? "The board cannot reach HeatGuard. Check the connection. Until it is back, go by the site’s own meter and local law."
            : live.error.message}
        </Notice>
      )}
      {!answer && !live.error && !problem && <p className="py-24 text-center text-mid">Working out the signal…</p>}

      {board && lane && signal && (
        <>
          {playing && tape && board.replay_days && (
            <ReplayBar
              date={board.date} days={board.replay_days} minute={minute} from={start} to={end}
              playing={tape.playing && minute < end} speed={tape.speed}
              onPlay={(on) => change({ playing: on, ...(on && minute >= end ? { minute: start } : {}) })}
              onSpeed={(speed) => change({ speed })} onJump={jump} onDay={onReplay} onLeave={() => onReplay(null)}
            />
          )}
          {live.missed && (
            <div className="mb-4">
              <Notice tone="warn" action={{ label: "Try again", onClick: live.retry }}>
                No connection since {had.date === board.date ? "" : "yesterday at "}{hhmm(had.minute)}. The board carries
                on with the timetable it had then
                {live.otherHours && `, ${hhmm(start)}–${hhmm(end)}: other hours need a connection`}.
              </Notice>
            </div>
          )}
          {board.weather.source === "stale" && (
            <div className="mb-4">
              <Notice tone="warn">
                The weather service is not answering, so the board stands on an older forecast. Check it against a heat
                meter on site.
              </Notice>
            </div>
          )}
          <div className={full ? "board-full" : ""}>
            <Panel
              answer={board} lane={lane} index={index}
              onPick={pick}
              now={signal} minute={minute} tomorrow={playing ? null : form.start}
              blink={changed || calling}
            >
              {buttons}
            </Panel>
            {alarm.asleep && (
              <button type="button" className="board-soon board-silent" onClick={alarm.turnOn}>
                The alarm is silent. Tap anywhere to bring it back.
              </button>
            )}
            {working && soon !== null && (
              <p role="status" className="board-soon">
                Stop at {hhmm(soon)}. Make the work safe now.
              </p>
            )}
            {beside && besideNow && (
              <Arrivals
                answer={board} lane={beside} now={besideNow} minute={minute}
                blink={besideChanged || alarm.calling.includes(keyOf(beside))}
                calling={alarm.calling.includes(keyOf(beside))}
                onAnswer={() => {
                  alarm.answer(keyOf(beside));
                  record.write("New arrivals have stopped", beside);
                }}
              />
            )}
            <Tiles
              lane={lane} now={signal} minute={minute}
              onJump={playing ? (to) => {
                jump(to);
                // On a phone the sign itself may have been scrolled out of sight.
                document.querySelector(".board")?.scrollIntoView?.({ block: "nearest" });
              } : undefined}
            />
          </div>

          <HeatBar
            answer={board} lane={lane} minute={minute}
            onMeter={playing ? undefined : () => {
              meter.current?.scrollIntoView({ block: "center" });
              meter.current?.focus({ preventScroll: true });
            }}
          />

          <DayLanes
            title={playing ? "The whole shift" : "Today’s shift"} answer={board} picked={index} onPick={pick}
            minute={minute} onJump={playing ? jump : undefined}
          />
          {over && live.tomorrow && (
            <DayLanes
              title="Tomorrow’s shift" answer={live.tomorrow} picked={index} onPick={pick} minute={minute - DAY}
            />
          )}
          {board.new_arrivals_as_crew && (
            <p className="mt-3 text-sm">It is cool enough for new arrivals to work as the crew does.</p>
          )}
          {lostToHeat(lane) >= 60 && (
            <p className="mt-4">
              It is too hot for this task for {lasting(lostToHeat(lane))} of the shift.{" "}
              <a className="link font-semibold" href="#plan">
                Find better hours in the shift plan
              </a>
            </p>
          )}
          <Timetable lane={lane} />

          <div className="mt-12 grid gap-x-16 gap-y-12 lg:grid-cols-2">
            <div className="space-y-12 max-lg:order-last">
              <Limits lane={lane} minute={minute} />
              {!playing && (
                <Record
                  entries={record.today}
                  onDownload={() => download(`heatguard-record-${board.date}.csv`, toCsv(record.all))}
                />
              )}
            </div>
            <div className="space-y-12">
              {!playing && (
                <Meter
                  key={board.reading?.at ?? ""} field={meter} busy={measuring} problem={meterProblem}
                  used={board.reading !== null} onReading={measure} onForget={() => save({ reading: null })}
                />
              )}
              <section>
                <h2 className="text-2xl">Alarm</h2>
                <p className="mt-2 max-w-[60ch]">
                  Every change of signal has its own sound, and the board blinks. A stop repeats until someone taps
                  “Everyone has stopped”, and there is a warning five minutes before it. Keep this page open, the screen
                  on and the volume up. After a reload, the first tap brings the alarm back. On a noisy site, connect a
                  loudspeaker.
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  {SIGNALS.map((s) => (
                    <button key={s} type="button" className="btn" onClick={() => alarm.test(s)}>
                      Hear “{SIGNAL_NAME[s]}”
                    </button>
                  ))}
                </div>
              </section>
              {!playing && (
                <section>
                  <h2 className="text-2xl">On other phones and screens</h2>
                  <p className="mt-2 max-w-[60ch]">
                    Send the link to each foreman, or open it on a tablet or a television on site. It carries this site,
                    its hours and its tasks. Enter a meter reading on each.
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
              , interpreted by HeatGuard.{board.nearby && ` ${board.nearby.attribution}.`}
            </p>
            <p className="text-sm text-mid">
              The Arabic, Hindi, Urdu, Bengali and Nepali words are drafts. Have a fluent speaker check them before the
              crew relies on them.
            </p>
          </div>
        </>
      )}

      {editing && (
        <Drawer onClose={() => setEditing(false)}>
          <SiteFormPanel form={form} onChange={onChange} />
        </Drawer>
      )}
    </>
  );
}

