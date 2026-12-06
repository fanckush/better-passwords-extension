import { t } from "@/src/i18n.ts";
import { h } from "@/src/ui/h.ts";
import { GRIP, icon } from "@/src/ui/icons.ts";

// Putting a list's rows in another order, as in macOS lists: a row is dragged by its handle, or
// moved a step at a time with the arrow keys on it. Rows move in place (the rest of the page
// stays); `moved` hears once a row has, and the list's order is then the new one.

const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Says where a row went, for screen readers. */
let status: HTMLElement | undefined;
function announce(text: string) {
  status ??= document.body.appendChild(h("span", { class: "visually-hidden", attrs: { role: "status" } }));
  status.textContent = text;
}

/** Slides the rows from where they were (`before`) to where they are now. */
function slide(rows: HTMLElement[], before: Map<HTMLElement, number>, skip?: HTMLElement) {
  if (reduceMotion()) return;
  for (const row of rows) {
    const from = before.get(row);
    if (row === skip || from === undefined) continue;
    const by = from - row.offsetTop;
    if (by)
      row.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 180, easing: "ease-out" });
  }
}

/**
 * The handle for `row` in `list`: `name` is what the row is called ("Bitwarden me@work.com"),
 * `moved` runs after the row moved.
 */
export function reorderHandle(list: HTMLElement, row: HTMLElement, name: string, moved: () => void): HTMLButtonElement {
  const rows = () => [...list.children] as HTMLElement[];
  const tops = () => new Map(rows().map((r) => [r, r.offsetTop]));
  const said = () => {
    const all = rows();
    announce(t("setup_position", { account: name, position: all.indexOf(row) + 1, count: all.length }));
  };

  const handle = h(
    "button",
    {
      class: "grip",
      type: "button",
      ariaLabel: t("setup_move", { account: name }),
      title: t("setup_drag"),
      attrs: { "aria-keyshortcuts": "ArrowUp ArrowDown" },
    },
    icon(GRIP),
  );

  // a step at a time; the neighbour moves rather than the row, so the handle keeps its focus
  handle.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const neighbour = (e.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling) as HTMLElement | null;
    if (!neighbour) return;
    const before = tops();
    if (e.key === "ArrowUp") row.after(neighbour);
    else row.before(neighbour);
    slide(rows(), before);
    said();
    moved();
  });

  // dragged: the row follows the pointer, and trades places with a neighbour once past its middle
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    row.classList.add("dragging");
    let start = e.clientY;
    let changed = false;
    const follow = (y: number) => {
      row.style.transform = `translateY(${y - start}px)`;
    };
    const move = (event: PointerEvent) => {
      follow(event.clientY);
      const middle = row.offsetTop + (event.clientY - start) + row.offsetHeight / 2;
      const middleOf = (other: Element | null) =>
        other instanceof HTMLElement ? other.offsetTop + other.offsetHeight / 2 : undefined;
      const above = row.previousElementSibling;
      const below = row.nextElementSibling;
      const swapWith =
        middle < (middleOf(above) ?? -Infinity) ? above : middle > (middleOf(below) ?? Infinity) ? below : null;
      if (!(swapWith instanceof HTMLElement)) return;
      const before = tops();
      if (swapWith === above) row.after(swapWith);
      else row.before(swapWith);
      // the row's place in the list changed under the pointer: it stays under it
      start += row.offsetTop - (before.get(row) ?? row.offsetTop);
      follow(event.clientY);
      slide(rows(), before, row);
      changed = true;
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      const from = row.style.transform;
      row.style.transform = "";
      row.classList.remove("dragging");
      if (from && !reduceMotion())
        row.animate([{ transform: from }, { transform: "none" }], { duration: 150, easing: "ease-out" });
      if (!changed) return;
      said();
      moved();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });

  return handle;
}
