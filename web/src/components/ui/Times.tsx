/** Text in which a time range never breaks over two lines. */
export function Times({ text }: { text: string }) {
  return text.split(/(\d\d:\d\d–\d\d:\d\d)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
