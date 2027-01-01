import { useRef, useState } from "react";
import type { DragEvent } from "react";
import { BUTTON, CONTROL } from "../ui/Field";

const SAMPLE = "Date\tTime\tWBGT\n14/07/2025\t12:00\t32.4\n14/07/2025\t13:00\t33.1";
/** A year of one-minute readings is under 20 MB. */
const MOST_BYTES = 30_000_000;

/** A file's text, also from programs that write two bytes a letter. Throws an Error that says what to do instead. */
async function textOf(file: File): Promise<string> {
  if (file.size > MOST_BYTES) throw new Error("That file is too large to be a log of readings.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    throw new Error("That is a spreadsheet file. Open it, copy the cells and paste them here, or save it as CSV.");
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  return new TextDecoder().decode(bytes);
}

interface Props {
  onRead: (text: string) => void;
  /** What was wrong with the last one. */
  problem: string | null;
}

/** Where a log is pasted, dropped or chosen from a file. */
export function LogInput({ onRead, problem }: Props) {
  const [text, setText] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const take = async (chosen: File | undefined) => {
    if (!chosen) return;
    try {
      const read = await textOf(chosen);
      setWrong(null);
      setText("");
      onRead(read);
    } catch (e) {
      setWrong(e instanceof Error ? e.message : "That file could not be read.");
    }
  };
  const drop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return; // dragged text goes in by itself
    e.preventDefault();
    void take(e.dataTransfer.files[0]);
  };
  const say = wrong ?? problem;

  return (
    <div className="max-w-[46em]">
      <label className="block">
        <span className="mb-1 block font-semibold">Your readings</span>
        <textarea
          className={`${CONTROL} !h-[196px] resize-y py-2 tabular-nums leading-[22px]`} rows={8} spellCheck={false}
          placeholder={SAMPLE} value={text} aria-describedby="log-help"
          onChange={(e) => {
            setText(e.target.value);
            setWrong(null);
          }}
          onPaste={(e) => {
            // A whole log in one go needs no button.
            const pasted = e.clipboardData.getData("text");
            if (text.trim() === "" && pasted.split(/\r\n|\n|\r/).filter((l) => l.trim()).length > 5) {
              e.preventDefault();
              setWrong(null);
              onRead(pasted);
            }
          }}
          onDrop={drop}
        />
      </label>
      <p id="log-help" className="mt-2 text-sm text-mid">
        Copy the cells from your spreadsheet, headings and all, and paste them here. Each line needs a date, a time and a
        WBGT figure. Logs with a day to a line and the hours across the top work as well.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={`${BUTTON} btn-main`} disabled={!text.trim()} onClick={() => onRead(text)}>
          Compare
        </button>
        <button type="button" className={BUTTON} onClick={() => file.current?.click()}>
          Choose a CSV file
        </button>
        <input
          ref={file} type="file" className="hidden" aria-label="Choose a CSV file" accept=".csv,.tsv,.txt,text/csv,text/plain"
          onChange={(e) => {
            void take(e.target.files?.[0]);
            e.target.value = ""; // so that the same file can be chosen again
          }}
        />
      </div>
      {say && (
        <p role="alert" className="mt-4 border border-alert px-4 py-3">
          {say}
        </p>
      )}
    </div>
  );
}
