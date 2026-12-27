// What became of the values we filled, a second later (docs/reports.md): some pages empty the fields
// again, or put others in their place, and to their user nothing was filled. Runs in the page. The
// values stay here: only the word for what happened to them goes anywhere.

import { deepQueryAll } from "../autofill/shadow.ts";
import type { AfterFill } from "./types.ts";

const SETTLED_MS = 1_000;
/** What a fill can write into: a checkbox or a button always has a value. */
const FILLABLE = `select, input:not(${["hidden", "checkbox", "radio", "submit", "button", "reset", "image", "file", "range", "color"].map((type) => `[type=${type}]`).join(", ")})`;

/**
 * Runs `fill`, and tells what became of what it filled, if it says "filled". Nothing is told when the
 * page goes on before that: signing in worked, then, as far as anyone can tell.
 */
export function watchFill<T extends string>(
  fill: () => T,
  tell: (after: AfterFill) => void,
  later: (check: () => void) => void = (check) => void setTimeout(check, SETTLED_MS),
): T {
  const inputs = () => deepQueryAll<HTMLInputElement | HTMLSelectElement>(document, FILLABLE);
  const before = new Map(inputs().map((field) => [field, field.value]));
  const result = fill();
  if (result !== "filled") return result;
  const now = inputs().filter((field) => field.value !== "");
  const changed = now.filter((field) => field.value !== before.get(field));
  // (none changed: they had those values already, as after a second try)
  const filled = (changed.length > 0 ? changed : now).map((field) => [field, field.value] as const);
  later(() => {
    // the page took them out again at once
    if (filled.length === 0) return tell("cleared");
    if (filled.some(([field]) => !field.isConnected)) return tell("gone");
    const other = filled.filter(([field, value]) => field.value !== value);
    if (other.length === 0) return tell("kept");
    tell(other.every(([field]) => field.value === "") ? "cleared" : "changed");
  });
  return result;
}
