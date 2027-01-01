import type { Entry } from "../../lib/record";
import { Table } from "../ui/Table";

const LATEST = 8;

interface Props {
  entries: Entry[];
  onDownload: () => void;
  /** Opens the daily heat sheets, once there is one. */
  onSheet?: () => void;
}

/** What the board showed today and when everyone had stopped, newest first. */
export function Record({ entries, onDownload, onSheet }: Props) {
  return (
    <section>
      <h2 className="text-2xl">Today’s record</h2>
      <p className="mb-3 mt-2 max-w-[60ch]">
        Every signal this board shows, with the heat, and when everyone had stopped. It is kept in this browser for about
        two months.
      </p>
      {entries.length > 0 && (
        <Table
          caption="Signals and answers today, the latest first"
          head={["Time", "Entry", "WBGT"]}
          numeric={[2]}
          rows={entries.slice(-LATEST).reverse().map((e, i) => ({
            key: `${e.date} ${e.time} ${e.what} ${i}`,
            cells: [
              e.time, <>{e.what}{e.task && <span className="text-mid"> ({e.task})</span>}</>,
              e.wbgt_c === null ? "" : `${e.wbgt_c.toFixed(1)}\u00a0°C`,
            ],
          }))}
        />
      )}
      {entries.length > LATEST && <p className="mt-2 text-sm text-mid">The file has all {entries.length} entries.</p>}
      <div className="mt-4 flex flex-wrap gap-3">
        {onSheet && (
          <button type="button" className="btn" onClick={onSheet}>
            Daily heat sheet
          </button>
        )}
        <button type="button" className="btn" disabled={!entries.length} onClick={onDownload}>
          Download the record
        </button>
      </div>
    </section>
  );
}
