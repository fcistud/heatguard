/**
 * Print one hidden block instead of the page: `.print-card`, `.print-meter` or `.print-day`. A browser names a PDF
 * after the page's title.
 */
export function printOnly(block: "card" | "meter" | "day", title = document.title): void {
  const before = document.title;
  document.title = title;
  document.body.dataset.print = block;
  window.print();
  delete document.body.dataset.print;
  document.title = before;
}
