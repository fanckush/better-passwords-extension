// Plaid Link (docs/bank-connections.md#plaid). Its window is a frame from cdn.plaid.com. Its text
// comes from Plaid's server in the user's language, so the bank is the entry the user picked in its
// list, not words read from a heading: the entry's first line is the bank's name, and a line under
// it, when there is one, its website ("PayPal", "www.paypal.com"). A tile with only a logo is named
// by the logo. Once a heading of a step with a password field names that bank, its sign-in is showing.
//
// Two designs were seen in December 2026 (Link 2.0.3236): search results as listbox options (US,
// English), and buttons with a heading and the website (Germany). Both are read the same way.

import { siteQuery } from "../../accounts/search.ts";
import type { BankConnectionService, BankReport, BankWatch } from "../types.ts";

export const plaid: BankConnectionService = {
  name: "Plaid",
  origins: ["https://cdn.plaid.com"],
  // the US design's empty fields are 1 by 1, under their label, until they have focus or a value
  smallestField: 1,
  watch,
};

function watch(document: Document): BankWatch {
  let picked: BankReport | undefined;
  const pick = (target: EventTarget | null) => {
    const entry = bankEntry(document, target);
    const report = entry && reportOf(entry);
    if (report) picked = report;
  };
  const onClick = (event: Event) => pick(event.target);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") pick(event.target);
  };
  // capturing: the list may stop the event, and it's gone from the page by the time it bubbles
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
  return {
    current: () => (picked && signInShows(document, picked.name) ? picked : undefined),
    stop() {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    },
  };
}

/**
 * The bank entry an event was on: a listbox option, or a button with a logo (a tile, or an entry of
 * a bank's group). Typing Enter in the search box picks the option it points at.
 */
function bankEntry(document: Document, target: EventTarget | null): Element | undefined {
  if (!(target instanceof Element)) return undefined;
  const pointed = target.getAttribute("aria-activedescendant");
  const element = pointed ? document.getElementById(pointed) : target;
  const entry = element?.closest('[role="option"], button');
  if (!entry) return undefined;
  return entry.getAttribute("role") === "option" || entry.querySelector("img") ? entry : undefined;
}

function reportOf(entry: Element): BankReport | undefined {
  const lines = textLines(entry);
  const websiteLine = lines.find((line) => siteQuery(line) !== undefined);
  const name =
    lines.find((line) => line !== websiteLine) ||
    entry.querySelector("img[alt]")?.getAttribute("alt")?.trim() ||
    undefined;
  if (!name) return undefined;
  const website = websiteLine === undefined ? undefined : siteQuery(websiteLine);
  return website ? { name, website } : { name };
}

/** The entry's text, one string per text node, in order: no layout needed to tell the lines apart. */
function textLines(element: Element): string[] {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const lines: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  return lines;
}

/** Whether the frame shows a sign-in for `name`: a password field, under a heading naming the bank. */
function signInShows(document: Document, name: string): boolean {
  if (!document.querySelector('input[type="password"]')) return false;
  const names = [name, name.replace(/\s*\([^)]*\)\s*$/, "")].map(normal).filter(Boolean);
  return [...document.querySelectorAll('h1, h2, [role="heading"]')].some((heading) => {
    const text = normal(heading.textContent ?? "");
    return names.some((n) => text.includes(n));
  });
}

const normal = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
