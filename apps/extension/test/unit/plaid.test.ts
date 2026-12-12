import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { plaid } from "../../src/bank-connections/services/plaid.ts";
import type { BankWatch } from "../../src/bank-connections/types.ts";

// Plaid's frame at each step, as recorded from its sandbox (test/fixtures/plaid/README.md)
const fixture = (name: string) => readFileSync(join(import.meta.dirname, "../fixtures/plaid", `${name}.html`), "utf8");
/** Moves the frame to another step: Plaid swaps the whole pane. */
const step = (html: string) => {
  document.body.innerHTML = html;
};
const click = (element: Element | null | undefined) => {
  if (!element) throw new Error("nothing to click");
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};
/** PayPal's sign-in, as in #65's screenshot: First Platypus Bank's, with PayPal's name. */
const payPalSignIn = () => fixture("en-sign-in").replaceAll("First Platypus Bank", "PayPal");

let watch: BankWatch | undefined;
const start = () => {
  watch = plaid.watch(document);
  return watch;
};
afterEach(() => {
  watch?.stop();
  watch = undefined;
  document.body.innerHTML = "";
});

describe("Plaid", () => {
  it("loads only on cdn.plaid.com", () => {
    expect(plaid.origins).toEqual(["https://cdn.plaid.com"]);
  });

  it("names a bank picked from search, with its website, once its sign-in shows", () => {
    const watch = start();
    step(fixture("en-search-paypal"));
    click(document.querySelector('[role="option"] p'));
    // still on the list
    expect(watch.current()).toBeUndefined();
    step(payPalSignIn());
    expect(watch.current()).toEqual({ name: "PayPal", website: "www.paypal.com" });
  });

  it("names a bank picked with Enter in the search box", () => {
    const watch = start();
    step(fixture("en-search-paypal"));
    document
      .querySelector("[data-testid=input-institution-search]")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    step(payPalSignIn());
    expect(watch.current()).toEqual({ name: "PayPal", website: "www.paypal.com" });
  });

  it("names a bank picked from its group, without a website", () => {
    const watch = start();
    step(fixture("en-group"));
    click(document.querySelector('[data-testid="button-brand-First Platypus Bank"] p'));
    step(fixture("en-sign-in"));
    expect(watch.current()).toEqual({ name: "First Platypus Bank" });
  });

  it("names a tile of the popular banks by its logo", () => {
    const watch = start();
    step(fixture("en-grid"));
    click(document.querySelector('img[alt="Citibank Online"]'));
    step(fixture("en-sign-in").replaceAll("First Platypus Bank", "Citibank Online"));
    expect(watch.current()).toEqual({ name: "Citibank Online" });
  });

  it("follows the German design, past the IBAN step", () => {
    const watch = start();
    step(fixture("de-search"));
    click(document.querySelector('[aria-label="Platypus Embedded SCA Bank"] h2'));
    step(fixture("de-iban"));
    expect(watch.current()).toBeUndefined();
    // "Weiter" isn't a bank
    click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Weiter")));
    step(fixture("de-sign-in"));
    expect(watch.current()).toEqual({ name: "Platypus Embedded SCA Bank", website: "plaid.com" });
  });

  it("drops a country tag to find the bank in its sign-in's heading", () => {
    const watch = start();
    step(fixture("de-grid"));
    click(document.querySelector('[aria-label="ING (DE)"] h2'));
    step(fixture("de-sign-in").replaceAll("Platypus Embedded SCA Bank", "ING"));
    expect(watch.current()).toEqual({ name: "ING (DE)", website: "www.ing.com" });
  });

  it("names nothing on a sign-in for another bank than the one picked", () => {
    const watch = start();
    step(fixture("en-search-paypal"));
    click(document.querySelector('[role="option"]'));
    step(fixture("en-sign-in"));
    expect(watch.current()).toBeUndefined();
  });

  it("names nothing once the frame goes back to the list", () => {
    const watch = start();
    step(fixture("en-group"));
    click(document.querySelector('[data-testid="button-brand-First Platypus Bank"]'));
    step(fixture("en-sign-in"));
    expect(watch.current()).toBeDefined();
    step(fixture("en-group"));
    expect(watch.current()).toBeUndefined();
  });

  it("names nothing before a bank is picked", () => {
    const watch = start();
    step(fixture("en-sign-in"));
    expect(watch.current()).toBeUndefined();
  });

  it("stops following picks once stopped", () => {
    const watch = start();
    watch.stop();
    step(fixture("en-group"));
    click(document.querySelector('[data-testid="button-brand-First Platypus Bank"]'));
    step(fixture("en-sign-in"));
    expect(watch.current()).toBeUndefined();
  });
});
