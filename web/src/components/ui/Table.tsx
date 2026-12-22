import type { ReactNode } from "react";

interface Props {
  caption: string;
  head: string[];
  rows: { key: string; cells: ReactNode[] }[];
  /** Columns holding numbers, right-aligned so digits line up. */
  numeric?: number[];
}

/** A plain table that scrolls inside itself on a phone instead of widening the page. */
export function Table({ caption, head, rows, numeric = [] }: Props) {
  const align = (i: number) => (numeric.includes(i) ? "text-right tabular-nums" : "text-left");
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-slate-200 dark:border-slate-700">
            {head.map((h, i) => (
              <th
                key={h}
                scope="col"
                className={`whitespace-nowrap py-2 pr-4 text-xs font-medium text-slate-500 last:pr-0 dark:text-slate-400 ${align(i)}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-slate-100 last:border-b-0 dark:border-slate-800">
              {r.cells.map((c, i) => (
                <td
                  key={i}
                  className={`py-2 pr-4 align-top text-slate-700 last:pr-0 dark:text-slate-200 ${align(i)}`}
                >
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
