import { describe, expect, it } from "vitest";
import { filterRows } from "../../src/popup/settings-search.ts";

function page() {
  const element = document.createElement("section");
  element.innerHTML = `
    <div class="account-head">Bitwarden</div>
    <div class="card rows">
      <label class="row">Touch ID unlock</label>
      <button class="link under-row">Get the app</button>
      <label class="row">Lock after Één hour</label>
    </div>
    <section class="group"><div class="card rows"><button class="row" data-opens="suggest">What to suggest</button></div></section>`;
  return element;
}
const shown = (element: HTMLElement) =>
  [...element.querySelectorAll(".rows > *")].filter((el) => !el.closest(".filtered")).map((el) => el.textContent);

describe("the settings tab's search", () => {
  it("keeps the rows with every word, in the row or the page's title, whatever the case and accents", () => {
    const element = page();
    expect(filterRows(element, "Bitwarden", "bitwarden een LOCK after")).toBe(true);
    expect(shown(element)).toEqual(["Lock after Één hour"]);
    expect(element.querySelector(".account-head")?.classList.contains("filtered")).toBe(true);
  });

  it("keeps what a switch still needs with the switch", () => {
    const element = page();
    filterRows(element, "Bitwarden", "touch");
    expect(shown(element)).toEqual(["Touch ID unlock", "Get the app"]);
  });

  it("keeps the whole page when its title matches, but no row that only opens another", () => {
    const element = page();
    expect(filterRows(element, "Bitwarden", "bitw")).toBe(true);
    expect(shown(element)).toEqual(["Touch ID unlock", "Get the app", "Lock after Één hour"]);
  });

  it("says when nothing matches, and shows everything again without a query", () => {
    const element = page();
    expect(filterRows(element, "Bitwarden", "suggest")).toBe(false);
    expect(shown(element)).toEqual([]);
    expect(filterRows(element, "Bitwarden", "  ")).toBe(true);
    expect(element.querySelectorAll(".filtered")).toHaveLength(0);
  });
});
