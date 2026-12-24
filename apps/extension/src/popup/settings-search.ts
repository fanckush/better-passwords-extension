// The search in the settings tab (entrypoints/options/main.ts): which rows of a drawn page to show.

/** Case and accents don't count. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Hides what doesn't match `query` in a page's element (the class `filtered`), and answers whether
 * anything is left. Every word has to be in the row, its card's heading or the page's title, so
 * "bitwarden lock" finds that account's. No query shows everything.
 */
export function filterRows(page: HTMLElement, title: string, query: string): boolean {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const has = (...texts: (string | null | undefined)[]) => {
    const text = plain([title, ...texts].join(" "));
    return words.every((word) => text.includes(word));
  };
  let found = words.length === 0;
  for (const card of page.querySelectorAll<HTMLElement>(".rows")) {
    const part = card.closest(".group") ?? card;
    const heading = part.querySelector("h2")?.textContent;
    let shown = false;
    let first = true;
    for (const row of card.children) {
      // what a switch still needs goes with the switch
      if (!row.classList.contains("under-row")) {
        shown = has(heading, row.textContent);
        row.classList.toggle("first", shown && first);
        if (shown) first = false;
      }
      row.classList.toggle("filtered", !shown);
    }
    part.classList.toggle("filtered", first);
    found ||= !first;
  }
  // the two ways suggestions appear, one choice
  for (const choice of page.querySelectorAll(".mode-choice")) {
    const shown = has(choice.getAttribute("aria-label"), choice.textContent);
    choice.classList.toggle("filtered", !shown);
    found ||= shown;
  }
  return found;
}
