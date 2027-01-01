import { useEffect, useEffectEvent, useRef } from "react";
import type { ReactNode } from "react";

const STOPS = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea, [tabindex='0']";

interface Props {
  title: string;
  /** What the button that closes it says. */
  done: string;
  onClose: () => void;
  /** Over the whole page instead of beside it. */
  wide?: boolean;
  children: ReactNode;
}

/** Something that needs the page to itself for a moment. Escape or a tap beside it closes it. */
export function Drawer({ title, done, onClose, wide, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const back = document.activeElement;
    box.current?.focus();
    document.body.style.overflow = "hidden";
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key !== "Tab" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>(STOPS)];
      const [first, last] = [all[0], all[all.length - 1]];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === box.current)) last.focus();
      else if (!e.shiftKey && at === last) first.focus();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = "";
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 bg-[#17181b66]"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        className={`h-full w-full overflow-y-auto bg-white px-5 pb-10 outline-none sm:px-6 ${wide ? "" : "max-w-[380px]"}`}
      >
        <div className="sticky top-0 z-10 -mx-5 mb-6 flex items-center justify-between gap-4 border-b border-rule bg-white px-5 py-3 sm:-mx-6 sm:px-6">
          <p className="text-lg font-semibold">{title}</p>
          <button type="button" className="btn btn-main" onClick={onClose}>
            {done}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
