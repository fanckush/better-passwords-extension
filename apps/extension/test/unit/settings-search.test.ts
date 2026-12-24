import { describe, expect, it } from "vitest";
import { filterRows } from "../../src/popup/settings-search.ts";

function page() {
  const element = document.createElement("section");
  element.innerHTML = `
    <div class="mode-choice" aria-label="Suggestions">Automatic Minimal</div>
    <section class="group"><h2>Bitwarden</h2><div class="card rows">
      <label class="row">Touch ID unlock</label>
      <button class="link under-row">Get the app</button>
      <label class="row">Lock after Één hour</label>
    </div></section>
    <section class="group"><h2>Apple</h2><div class="card rows"><button class="row">Open Apple</button></div></section>`;
  return element;
}
const shown = (element: HTMLElement) =>
  [...element.querySelectorAll(".rows > *")].filter((el) => !el.closest(".filtered")).map((el) => el.textContent);

describe("the settings tab's search", () => {
  it("keeps the rows with every word, in the row, its heading or the page's title, whatever the case and accents", () => {
    const element = page();
    expect(filterRows(element, "Security", "security bitwarden een LOCK after")).toBe(true);
    expect(shown(element)).toEqual(["Lock after Één hour"]);
    expect(element.querySelector(".mode-choice")?.classList.contains("filtered")).toBe(true);
  });

  it("keeps what a switch still needs with the switch", () => {
    const element = page();
    filterRows(element, "Security", "touch");
    expect(shown(element)).toEqual(["Touch ID unlock", "Get the app"]);
  });

  it("finds the choice of how suggestions appear", () => {
    const element = page();
    expect(filterRows(element, "Autofill", "minimal")).toBe(true);
    expect(shown(element)).toEqual([]);
    expect(element.querySelector(".mode-choice")?.classList.contains("filtered")).toBe(false);
  });

  it("says when nothing matches, and shows everything again without a query", () => {
    const element = page();
    expect(filterRows(element, "Security", "zzz")).toBe(false);
    expect(shown(element)).toEqual([]);
    expect(filterRows(element, "Security", "  ")).toBe(true);
    expect(element.querySelectorAll(".filtered")).toHaveLength(0);
  });
});
