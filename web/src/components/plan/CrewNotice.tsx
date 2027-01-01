import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { createPortal } from "react-dom";
import type { CardLanguage, CrewNotice as Notice, PlanDay, WeatherProvenance } from "../../types";
import { notReady } from "../../lib/plan";
import { printOnly } from "../../lib/print";
import type { Signal } from "../../lib/board";
import { Sign } from "../live/Sign";
import { BUTTON, CONTROL } from "../ui/Field";

const STORAGE_KEY = "heatguard-card-language";

function saved(languages: CardLanguage[]): string {
  try {
    const code = localStorage.getItem(STORAGE_KEY);
    return languages.some((l) => l.code === code) ? (code as string) : "en";
  } catch {
    return "en";
  }
}

/** The text to send has a hyphen between times, which every phone shows. Paper gets the proper dash. */
const dash = (text: string) => text.replace(/(\d\d:\d\d)-(\d\d:\d\d)/g, "$1–$2");

/** A phone number that breaks over two lines is easy to misread. */
const onOneLine = (text: string) => text.replace(/\+?\d[\d ]{5,}\d/g, (number) => number.replaceAll(" ", "\u00a0"));

/** Split so that a line breaks between sentences, not inside one. A full stop is । in Hindi and ۔ in Urdu. */
const sentences = (text: string) => (text.match(/[^.।۔]+[.।۔]*/g) ?? [text]).map((s) => s.trim());

const SHEET_PX = (272 * 96) / 25.4; // the printable height of A4, as in index.css

/** The largest type that keeps the day on one sheet, measured on the copy that goes to the printer. */
function useFit(notice: Notice): [RefObject<HTMLDivElement | null>, number] {
  const paper = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  useLayoutEffect(() => {
    let current = true;
    const measure = () => {
      const page = paper.current?.querySelector<HTMLElement>(".notice-page");
      if (!current || !page) return;
      let size = 1.2;
      for (; size > 0.5; size -= 0.02) {
        page.style.setProperty("--fit", String(size));
        if (page.offsetHeight <= SHEET_PX + 1) break;
      }
      setFit(size);
    };
    measure();
    void document.fonts?.ready.then(measure); // other scripts bring their own font, a moment later
    return () => {
      current = false;
    };
  }, [notice]);
  return [paper, fit];
}

/** An hour, in the live board's signs and colours, for anyone who can't read the words beside it. */
function Hour({ of }: { of: [Signal, number][] }) {
  return (
    <td className="notice-hour" aria-hidden="true">
      <span>
        {of.filter(([, minutes]) => minutes > 0).map(([signal, minutes]) => (
          <i key={signal} className={`signal-${signal}`} style={{ width: `${(100 * minutes) / 60}%` }}>
            <Sign signal={signal} />
          </i>
        ))}
      </span>
    </td>
  );
}

/**
 * The notice itself, on a page of A4 proportions. Every size is a share of the page's width, so
 * the screen shows what the printer prints.
 */
function Page({ notice: n, language, fit, mark }: {
  notice: Notice; language: CardLanguage; fit: number; mark: string | null;
}) {
  return (
    <div className="notice" lang={language.code} dir={language.rtl ? "rtl" : "ltr"}>
      <div className="notice-page" style={{ "--fit": fit } as CSSProperties}>
        {mark && <p className="notice-mark" lang="en" dir="ltr">{mark}</p>}
        <div className="notice-top">
          <p className="notice-title">{n.title}</p>
          <p>
            {n.site}
            <br />
            <bdi>{n.date}</bdi>
          </p>
        </div>
        {n.too_hot ? (
          <p className="notice-stop">
            <Sign signal="stop" />
            <span>{n.too_hot}</span>
          </p>
        ) : (
          <div className="notice-work">
            <p>{n.work}</p>
            {n.times.map((t) => (
              <p key={t} className={`notice-time ${n.times.length > 1 ? "notice-time-two" : ""}`}>
                <bdi>{dash(t)}</bdi>
              </p>
            ))}
          </div>
        )}
        {n.ban && (
          <p className="notice-ban">
            <Sign signal="stop" />
            <span>
              {sentences(dash(n.ban)).map((s) => (
                <Fragment key={s}>
                  <span className="inline-block">{s}</span>{" "}
                </Fragment>
              ))}
            </span>
          </p>
        )}
        {n.rows.length > 0 && (
          <table>
            <tbody>
              {n.rows.map((r) => (
                <tr key={r.times}>
                  <th scope="row">
                    <bdi>{dash(r.times)}</bdi>
                  </th>
                  <td>
                    {r.task && <b>{r.task}</b>}
                    <span>{r.how}</span>
                  </td>
                  <Hour of={[["work", r.work_min], ["rest", 60 - r.work_min]]} />
                </tr>
              ))}
              {n.water && (
                <tr>
                  <td colSpan={2}>{n.water}</td>
                  <Hour of={[["drink", 60]]} />
                </tr>
              )}
            </tbody>
          </table>
        )}
        <div className="notice-text">
          {n.water && !n.rows.length && <p>{n.water}</p>}
          {n.new_workers && <p>{dash(n.new_workers)}</p>}
          <p>{n.signs}</p>
        </div>
        <p className="notice-emergency">{onOneLine(n.emergency)}</p>
      </div>
    </div>
  );
}

/** The day's plan as a notice for the crew: pin it up, or send the same words. */
export function CrewNotice({ day, languages, weather }: {
  day: PlanDay; languages: CardLanguage[]; weather: WeatherProvenance;
}) {
  const [code, setCode] = useState(() => saved(languages));
  const [copied, setCopied] = useState(false);
  const language = languages.find((l) => l.code === code) ?? languages[0];
  const notice = day.notices[language.code];
  const mark = notReady(weather, !language.reviewed);
  const message = mark ? `[${mark}]\n\n${notice.text}` : notice.text;
  const [paper, fit] = useFit(notice);

  const choose = (next: string) => {
    setCode(next);
    setCopied(false);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* not remembered, still usable */
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Notice language"
          className={`${CONTROL} !w-auto`}
          value={language.code}
          onChange={(e) => choose(e.target.value)}
        >
          {languages.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
              {l.reviewed ? "" : " (draft)"}
            </option>
          ))}
        </select>
        <button type="button" className={`${BUTTON} btn-main`} onClick={() => printOnly("card")}>
          Print
        </button>
        <a
          className={BUTTON}
          href={`https://wa.me/?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noreferrer"
        >
          Send by WhatsApp
        </a>
        <button type="button" className={BUTTON} onClick={copy}>
          {copied ? "Copied" : "Copy text"}
        </button>
      </div>
      {!language.reviewed && (
        <p className="mt-3 border border-alert px-3 py-2 text-sm">
          Draft translation. Have a fluent speaker check it before a crew relies on it.
        </p>
      )}
      <div className="mt-4 border border-line">
        <Page notice={notice} language={language} fit={fit} mark={mark} />
      </div>
      {createPortal(
        <div ref={paper} className="print-card" aria-hidden="true">
          <Page notice={notice} language={language} fit={fit} mark={mark} />
        </div>,
        document.body,
      )}
    </div>
  );
}
