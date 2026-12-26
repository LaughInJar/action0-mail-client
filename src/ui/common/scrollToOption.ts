/**
 * Keeps the highlighted option of a combobox's list in view while the
 * arrow keys move it: the focus stays in the text field, so the browser
 * doesn't scroll by itself. Options are found by DOM id.
 */
export function scrollToOption(id: string): void {
  document.getElementById(id)?.scrollIntoView({ block: "nearest" });
}
