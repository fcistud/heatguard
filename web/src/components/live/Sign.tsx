import { SHAPES } from "../../lib/sign";
import type { Signal } from "../../lib/board";

export function Sign({ signal, className = "" }: { signal: Signal; className?: string }) {
  return (
    <svg viewBox="4 4 40 40" className={className} aria-hidden="true">
      <path d={SHAPES[signal]} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
