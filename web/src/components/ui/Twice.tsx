import { useEffect, useState } from "react";

const SURE_MS = 4000;

/** A button that asks once more: a sleeve on the screen must not end a shift. */
export function Twice({ label, sure, className, onYes }: {
  label: string; sure: string; className: string; onYes: () => void;
}) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setAsking(false), SURE_MS);
    return () => window.clearTimeout(timer);
  }, [asking]);
  return (
    <button
      type="button" className={className}
      onClick={() => {
        setAsking(!asking);
        if (asking) onYes();
      }}
    >
      {asking ? sure : label}
    </button>
  );
}
