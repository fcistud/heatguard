import type { ReactNode } from "react";

export interface Option {
  key: string;
  label: ReactNode;
  value: number;
  /** The plan being shown. */
  plan?: boolean;
  action?: ReactNode;
}

interface Props {
  caption: string;
  /** How to write a figure. */
  write: (hours: number) => string;
  /** The hours scheduled: the full width of a bar. */
  whole: number;
  options: Option[];
}

/** The same shift under different choices: hours inside limits, out of those scheduled. */
export function Compare({ caption, write, whole, options }: Props) {
  const actions = options.some((o) => o.action);
  return (
    <table className="w-full border-collapse border-t border-ink text-[15px] leading-[21px] tabular-nums print:text-[12px] print:leading-[16px]">
      <caption className="sr-only">{caption}</caption>
      <tbody>
        {options.map((o) => (
          <tr key={o.key} className={`border-b border-rule ${o.plan ? "font-semibold" : ""}`}>
            <th scope="row" className={`py-2.5 pr-4 text-left print:py-1.5 ${o.plan ? "font-semibold" : "font-normal"}`}>
              {o.label}
              <span aria-hidden="true" className="mt-1.5 block h-2 bg-rule sm:hidden print:hidden">
                <i className={`block h-full ${o.plan ? "bg-ink" : "bg-line"}`} style={{ width: `${(100 * o.value) / whole}%` }} />
              </span>
            </th>
            <td aria-hidden="true" className="hidden w-[34%] py-2.5 pr-5 sm:table-cell print:table-cell print:py-1.5">
              <span className="block h-3 bg-[#ececea]">
                <i className={`block h-full ${o.plan ? "bg-ink" : "bg-line"}`} style={{ width: `${(100 * o.value) / whole}%` }} />
              </span>
            </td>
            <td className="whitespace-nowrap py-2.5 text-right align-bottom sm:align-middle print:py-1.5">
              {write(o.value)}
            </td>
            {actions && <td className="w-0 whitespace-nowrap py-1 pl-5 text-right font-normal">{o.action}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
