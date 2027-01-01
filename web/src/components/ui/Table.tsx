import type { ReactNode } from "react";

interface Props {
  caption: string;
  head: ReactNode[];
  rows: { key: string; cells: ReactNode[]; strong?: boolean }[];
  /** Columns holding numbers, right-aligned so digits line up. */
  numeric?: number[];
  /** Columns a phone can do without. They still print. */
  wideOnly?: number[];
  /** The shift sheet needs more room than the others before it shows them all. */
  roomy?: boolean;
}

/** A plain table that scrolls inside itself on a phone instead of widening the page. */
export function Table({ caption, head, rows, numeric = [], wideOnly = [], roomy }: Props) {
  const lastOnPhone = head.reduce<number>((last, _, i) => (wideOnly.includes(i) ? last : i), 0);
  const align = (i: number) =>
    `${numeric.includes(i) ? "whitespace-nowrap text-right" : "text-left"} ` +
    `pr-4 last:pr-0 ${roomy ? "sheet:pr-6" : "sm:pr-6"} ` +
    `${i === lastOnPhone ? `${roomy ? "max-sheet:pr-0" : "max-sm:pr-0"} print:pr-4` : ""} ` +
    (wideOnly.includes(i) ? `hidden print:table-cell ${roomy ? "sheet:table-cell" : "sm:table-cell"}` : "");
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse text-[15px] leading-[21px] tabular-nums print:text-[12px] print:leading-[16px]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-ink">
            {head.map((h, i) => (
              <th key={i} scope="col" className={`pb-2 align-bottom text-xs font-normal text-mid print:pb-1 print:text-[11px] ${align(i)}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={`border-b border-rule print:break-inside-avoid ${r.strong ? "font-semibold" : ""}`}>
              {r.cells.map((c, i) => (
                <td key={i} className={`py-2.5 align-top print:py-1 ${align(i)}`}>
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
