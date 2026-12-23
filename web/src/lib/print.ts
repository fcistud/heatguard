/** Print one hidden block instead of the page: `.print-card` or `.print-meter`. */
export function printOnly(block: "card" | "meter"): void {
  document.body.dataset.print = block;
  window.print();
  delete document.body.dataset.print;
}
