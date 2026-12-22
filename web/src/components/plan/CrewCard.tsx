import { useState } from "react";
import { createPortal } from "react-dom";
import type { CardLanguage, PlanDay } from "../../types";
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

/** The day's plan as a message for the crew: read it out, print it, or send it. */
export function CrewCard({ day, languages }: { day: PlanDay; languages: CardLanguage[] }) {
  const [code, setCode] = useState(() => saved(languages));
  const [copied, setCopied] = useState(false);
  const language = languages.find((l) => l.code === code) ?? languages[0];
  const text = day.cards[language.code] ?? "";
  const dir = language.rtl ? "rtl" : "ltr";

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
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const print = () => {
    document.body.dataset.print = "card";
    window.print();
    delete document.body.dataset.print;
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Card language"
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
        <button type="button" className={BUTTON} onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className={BUTTON} onClick={print}>
          Print
        </button>
        <a
          className={BUTTON}
          href={`https://wa.me/?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noreferrer"
        >
          Send with WhatsApp
        </a>
      </div>
      {!language.reviewed && (
        <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-heat-orange/40 dark:bg-orange-950/40 dark:text-amber-100">
          Draft translation. Have a fluent speaker check it before a crew relies on it.
        </p>
      )}
      <p
        dir={dir}
        lang={language.code}
        className="mt-3 max-w-xl whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-4 text-[15px] leading-relaxed text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-50"
      >
        {text}
      </p>
      {createPortal(
        <div className="print-card" dir={dir} lang={language.code} aria-hidden="true">
          {text}
        </div>,
        document.body,
      )}
    </div>
  );
}
