import { describe, expect, it } from "vitest";
import { cardFields, cardPart, dateOption, datePartText, expiryText } from "../../src/autofill/card-fields.ts";
import { fieldKind } from "../../src/autofill/fields.ts";
import { cardBrand } from "../../src/cards/number.ts";

function field<T extends HTMLElement = HTMLInputElement>(html: string, selector = "#f"): T {
  document.body.innerHTML = html;
  return document.querySelector(selector) as T;
}

const EXPIRY = { month: 8, year: 2029 };

describe("cardPart", () => {
  it.each([
    ["number", `<input id="f" autocomplete="cc-number">`],
    ["number", `<form><label for="f">Card number</label><input id="f"></form>`],
    ["number", `<input id="f" name="cardnumber">`],
    ["holder", `<form><input name="cardnumber"><input id="f" autocomplete="cc-name"></form>`],
    ["holder", `<form><input name="cardnumber"><input id="f" placeholder="Name on card"></form>`],
    ["expiry", `<form><input name="cardnumber"><input id="f" placeholder="MM / YY"></form>`],
    ["expiry", `<form><input name="cardnumber"><input id="f" name="expiry"></form>`],
    ["exp-month", `<form><input name="cardnumber"><input id="f" name="exp-month"></form>`],
    ["exp-year", `<form><input name="cardnumber"><input id="f" name="exp_year"></form>`],
    ["code", `<form><input name="cardnumber"><input id="f" name="cvc"></form>`],
    // a security code typed as a password
    ["code", `<form><input name="cardnumber"><input id="f" type="password" name="cvv"></form>`],
    ["code", `<form><input name="cardnumber"><label for="f">Security code</label><input id="f"></form>`],
    // outside any form, in the box with the card number
    ["code", `<div><div><input name="cardnumber"></div><div><input id="f" name="cvc"></div></div>`],
  ])("finds the %s field", (part, html) => {
    expect(cardPart(field(html))).toBe(part);
  });

  it.each([
    ["name without a card", `<form><input id="f" name="name"><input type="email"></form>`],
    ["month without a card", `<form><input id="f" name="month"></form>`],
    ["birth date beside a card", `<form><input name="cardnumber"><input id="f" name="birth-month"></form>`],
    ["sign-in's code", `<form><input id="f" autocomplete="one-time-code"></form>`],
    ["postal code beside a card", `<form><input name="cardnumber"><input id="f" name="zip"></form>`],
    [
      "username that may be a customer card's number",
      `<label for="f">Email / Servicecard number</label><input id="f" autocomplete="username webauthn">`,
    ],
    ["checkbox", `<form><input name="cardnumber"><input id="f" type="checkbox" name="save-card"></form>`],
  ])("ignores a %s", (_, html) => {
    expect(cardPart(field(html))).toBeUndefined();
  });

  it("makes them card fields, a password-typed security code included", () => {
    expect(fieldKind(field(`<form><input name="cardnumber"><input id="f" type="password" name="cvc"></form>`))).toBe(
      "card",
    );
    expect(fieldKind(field(`<form><input id="f" autocomplete="cc-csc"></form>`))).toBe("card");
  });

  it("leaves a sign-in by a customer card's number to the logins (miles-and-more.com)", () => {
    const html = `<form><label for="f">Travel ID (email address) / Servicecard number</label>
      <input id="f" name="loginStepOne" autocomplete="username"><input type="password"><button>Next</button></form>`;
    expect(fieldKind(field(html))).toBe("login");
  });

  it("knows month and year selects by their options", () => {
    const months = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
    document.body.innerHTML = `<form><input id="n" name="cardnumber">
      <select id="m"><option value="">Month</option>${months}</select>
      <select id="y"><option value="2028">2028</option><option value="2029">2029</option></select></form>`;
    const n = document.querySelector("#n") as HTMLInputElement;
    expect(cardFields(n).map(({ part }) => part)).toEqual(["number", "exp-month", "exp-year"]);
  });

  it("keeps two cards' boxes apart outside forms", () => {
    document.body.innerHTML = `<div>
      <div id="a"><input id="n1" name="cardnumber"><input id="c1" name="cvc"></div>
      <div id="b"><input id="n2" name="cardnumber"><input id="c2" name="cvc"></div></div>`;
    const ids = cardFields(document.querySelector("#n1") as HTMLInputElement).map(({ field }) => field.id);
    expect(ids).toEqual(["n1", "c1"]);
  });
});

describe("expiryText", () => {
  it.each([
    [`<input id="f" placeholder="MM / YY">`, "08 / 29"],
    [`<input id="f" placeholder="MM/YYYY">`, "08/2029"],
    [`<input id="f" placeholder="MMYY">`, "0829"],
    [`<input id="f" placeholder="MM-JJ">`, "08-29"],
    [`<input id="f" maxlength="4">`, "0829"],
    [`<input id="f" maxlength="7">`, "08/2029"],
    [`<input id="f">`, "08/29"],
  ])("writes it as %s asks", (html, text) => {
    expect(expiryText(field(html), EXPIRY)).toBe(text);
  });
});

describe("datePartText", () => {
  it("writes the month with two digits, and the year as long as the field takes it", () => {
    expect(datePartText(field(`<input id="f">`), "exp-month", EXPIRY)).toBe("08");
    expect(datePartText(field(`<input id="f" maxlength="2">`), "exp-year", EXPIRY)).toBe("29");
    expect(datePartText(field(`<input id="f" placeholder="YY">`), "exp-year", EXPIRY)).toBe("29");
    expect(datePartText(field(`<input id="f">`), "exp-year", EXPIRY)).toBe("2029");
  });
});

describe("dateOption", () => {
  it("finds the month by its number or name, and the year by four digits or two", () => {
    const named = field<HTMLSelectElement>(
      `<select id="f"><option>July</option><option value="aug">August</option></select>`,
    );
    expect(dateOption(named, "exp-month", EXPIRY)?.value).toBe("aug");
    const padded = field<HTMLSelectElement>(
      `<select id="f"><option value="07">07</option><option>08</option></select>`,
    );
    expect(dateOption(padded, "exp-month", EXPIRY)?.text).toBe("08");
    const short = field<HTMLSelectElement>(
      `<select id="f"><option value="28">28</option><option value="29">29</option></select>`,
    );
    expect(dateOption(short, "exp-year", EXPIRY)?.value).toBe("29");
  });
});

describe("cardBrand", () => {
  it.each([
    ["4111111111111111", "Visa"],
    ["5555555555554444", "Mastercard"],
    ["2223003122003222", "Mastercard"],
    ["378282246310005", "Amex"],
    ["6011111111111117", "Discover"],
    ["3530111333300000", "JCB"],
    ["1234", undefined],
  ])("knows %s as %s", (number, brand) => {
    expect(cardBrand(number)).toBe(brand);
  });
});
