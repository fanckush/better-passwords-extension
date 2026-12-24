// The search in the settings tab (entrypoints/options/main.ts): which rows of a drawn page to show.

/** Case and accents don't count. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Hides what doesn't match `query` in a page's element (the class `filtered`), and answers whether
 * anything is left. Every word has to be in the row or in the page's title, so "bitwarden lock" finds
 * that account's. A title that matches by itself keeps the whole page. No query shows everything.
 */
export function filterRows(page: HTMLElement, title: string, query: string): boolean {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((word) => plain(text).includes(word));
  const whole = has(title);
  let found = whole;
  for (const card of page.querySelectorAll<HTMLElement>(".rows")) {
    let shown = false;
    let first = true;
    for (const row of card.children) {
      // what a switch still needs goes with the switch
      if (!row.classList.contains("under-row")) {
        // a row that only opens another page: that page is searched itself
        const opens = words.length > 0 && (row as HTMLElement).dataset.opens !== undefined;
        shown = !opens && (whole || has(`${title} ${row.textContent}`));
        row.classList.toggle("first", shown && first);
        if (shown) first = false;
      }
      row.classList.toggle("filtered", !shown);
    }
    const empty = first;
    (card.closest(".group") ?? card).classList.toggle("filtered", empty);
    found ||= !empty;
  }
  // an account's head, the line about reporting a problem
  for (const other of page.querySelectorAll(":scope > :is(.account-head, .report)")) {
    other.classList.toggle("filtered", !whole);
  }
  return found;
}
