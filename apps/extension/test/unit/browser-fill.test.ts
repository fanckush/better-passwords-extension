import { beforeEach, describe, expect, it } from "vitest";
import { browserFilled } from "../../src/autofill/browser-fill.ts";

/** Marks `fields` as filled by the browser: they match :autofill, as only the browser can make them. */
function filledByBrowser(...fields: HTMLInputElement[]) {
  for (const field of fields) {
    field.matches = ((selector: string): boolean => selector === ":autofill") as typeof field.matches;
  }
}

describe("browserFilled", () => {
  let user: HTMLInputElement;
  let pass: HTMLInputElement;
  let other: HTMLInputElement;

  beforeEach(() => {
    document.body.innerHTML = `
      <form id="login"><input id="user" type="email" /><input id="pass" type="password" /></form>
      <form id="other"><input id="other-pass" type="password" /></form>`;
    user = document.querySelector("#user") as HTMLInputElement;
    pass = document.querySelector("#pass") as HTMLInputElement;
    other = document.querySelector("#other-pass") as HTMLInputElement;
  });

  it("is false where the browser filled nothing, or this happy-dom doesn't know :autofill", () => {
    expect(browserFilled(user)).toBe(false);
    expect(browserFilled(pass)).toBe(false);
  });

  it("sees a password the browser filled, from the password field or the username field next to it", () => {
    filledByBrowser(pass);
    expect(browserFilled(pass)).toBe(true);
    expect(browserFilled(user)).toBe(true);
  });

  it("ignores a username the browser filled alone: that may be one of its saved addresses", () => {
    filledByBrowser(user);
    expect(browserFilled(user)).toBe(false);
  });

  it("ignores a password the browser filled in another form", () => {
    filledByBrowser(other);
    expect(browserFilled(user)).toBe(false);
  });

  it("looks across the page for fields outside any form", () => {
    document.body.innerHTML = '<input id="user" type="text" /><input id="pass" type="password" />';
    filledByBrowser(document.querySelector("#pass") as HTMLInputElement);
    expect(browserFilled(document.querySelector("#user") as HTMLInputElement)).toBe(true);
  });

  it("falls back to the older name in a browser without :autofill", () => {
    pass.matches = ((selector: string): boolean => {
      if (selector === ":autofill") throw new SyntaxError("unknown pseudo-class");
      return selector === ":-webkit-autofill";
    }) as typeof pass.matches;
    expect(browserFilled(user)).toBe(true);
  });
});
