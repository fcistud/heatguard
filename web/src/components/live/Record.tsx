import type { Entry } from "../../lib/record";
import { Table } from "../ui/Table";

const LATEST = 8;

/** What the board showed today and when everyone had stopped, newest first. */
export function Record({ entries, onDownload }: { entries: Entry[]; onDownload: () => void }) {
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
      <button type="button" className="btn mt-4" disabled={!entries.length} onClick={onDownload}>
        Download the record
      </button>
    </section>
  );
}
