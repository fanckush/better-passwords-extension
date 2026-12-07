import { describe, expect, it } from "vitest";
import { holdsCard, parseExpiry, readCard, sentCardNumber } from "../../src/autofill/sent-card.ts";
import { submittedScope } from "../../src/autofill/submission.ts";
import { isCardNumber } from "../../src/cards/number.ts";

// happy-dom lays nothing out: every element measures 0×0, so isGone would say all are gone
function visible() {
  for (const el of document.querySelectorAll("input, select")) {
    el.getBoundingClientRect = () => ({ width: 100, height: 20 }) as DOMRect;
  }
}

function page(html: string) {
  document.body.innerHTML = html;
  visible();
  const number = sentCardNumber(document.body);
  return number && readCard(number);
}

describe("readCard", () => {
  it("reads a card typed into a payment form", () => {
    expect(
      page(`<form>
        <input autocomplete="cc-number" value="4111 1111 1111 1111">
        <input autocomplete="cc-name" value=" Ada Lovelace ">
        <input autocomplete="cc-exp" placeholder="MM / YY" value="08 / 29">
        <input autocomplete="cc-csc" value="123"></form>`),
    ).toEqual({ holder: "Ada Lovelace", number: "4111111111111111", expiry: { month: 8, year: 2029 }, code: "123" });
  });

  it("reads the expiry from month and year selects, and names in two parts", () => {
    document.body.innerHTML = `<div><input name="cardnumber" value="5555-5555-5555-4444">
      <input autocomplete="cc-given-name" value="Ada"><input autocomplete="cc-family-name" value="Lovelace">
      <select id="m" autocomplete="cc-exp-month"><option value="">Month</option><option>July</option><option>August</option></select>
      <select id="y" autocomplete="cc-exp-year"><option value="">Year</option><option value="2029">2029</option></select>
      <input name="cvv" type="password" value="4321"></div>`;
    // as picked (happy-dom doesn't take `selected` from markup)
    (document.querySelector("#m") as HTMLSelectElement).selectedIndex = 2;
    (document.querySelector("#y") as HTMLSelectElement).selectedIndex = 1;
    visible();
    const number = sentCardNumber(document.body);
    expect(number && readCard(number)).toEqual({
      holder: "Ada Lovelace",
      number: "5555555555554444",
      expiry: { month: 8, year: 2029 },
      code: "4321",
    });
  });

  it("leaves out what wasn't typed, or makes no date", () => {
    expect(
      page(`<form><input autocomplete="cc-number" value="4111111111111111">
        <input autocomplete="cc-exp" value="13/29"><input autocomplete="cc-csc" value="12"></form>`),
    ).toEqual({ holder: "", number: "4111111111111111", code: "" });
  });

  it("takes no number that can't be a card's", () => {
    expect(page(`<form><input autocomplete="cc-number" value="4111111111111112"></form>`)).toBeUndefined();
    expect(page(`<form><input autocomplete="cc-number" value="1234"></form>`)).toBeUndefined();
  });
});

describe("parseExpiry", () => {
  it.each([
    ["08/29", { month: 8, year: 2029 }],
    ["8 / 2029", { month: 8, year: 2029 }],
    ["0829", { month: 8, year: 2029 }],
    ["08-29", { month: 8, year: 2029 }],
    ["082029", { month: 8, year: 2029 }],
    ["00/29", undefined],
    ["8", undefined],
  ])("reads %s", (text, expiry) => {
    expect(parseExpiry(text)).toEqual(expiry);
  });
});

describe("the Pay button outside any form", () => {
  it("sends the box with the card number around it", () => {
    document.body.innerHTML = `<div id="pay"><div><input name="cardnumber" value="4111111111111111"></div>
      <button id="b">Pay</button></div>`;
    visible();
    expect(submittedScope(document.querySelector("#b"), undefined, holdsCard)).toBe(document.querySelector("#pay"));
  });
});

describe("isCardNumber", () => {
  it("checks the length and the Luhn digit", () => {
    expect(isCardNumber("4111111111111111")).toBe(true);
    expect(isCardNumber("378282246310005")).toBe(true);
    expect(isCardNumber("4111111111111112")).toBe(false);
    expect(isCardNumber("41111111111")).toBe(false);
  });
});
