import { beforeEach, describe, expect, it, vi } from "vitest";
import { pageAccounts } from "../../src/autofill/page-account.ts";

beforeEach(() => {
  // happy-dom has no layout; treat everything as visible unless marked hidden
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const hidden = this.closest("[data-hidden]");
    return { width: hidden ? 0 : 200, height: hidden ? 0 : 24 } as DOMRect;
  });
});

function accountsOn(html: string, typedBefore?: string): string[] {
  document.body.innerHTML = html;
  return pageAccounts(document.querySelector("#p") as HTMLInputElement, typedBefore);
}

const PASSWORD = `<input id="p" type="password" autocomplete="current-password">`;

describe("the accounts a page may mean for its password field", () => {
  it.each([
    ["typed next to it", `<form><input name="user" value="me@example.com">${PASSWORD}</form>`],
    // Google's password step: a hidden email field named "identifier"
    [
      "in a hidden field",
      `<form><input data-hidden type="email" name="identifier" value="me@example.com">${PASSWORD}</form>`,
    ],
    // Microsoft's: input type=hidden name=login
    ["in a hidden input", `<form><input type="hidden" name="login" value="me@example.com">${PASSWORD}</form>`],
    ["in a locked field", `<form><input readonly autocomplete="username" value="me@example.com">${PASSWORD}</form>`],
    ["shown above the form", `<main><h1>Welcome</h1><div>me@example.com</div><form>${PASSWORD}</form></main>`],
    ["shown in a sentence", `<p>Enter the password for me@example.com.</p><form>${PASSWORD}</form>`],
  ])("include the one %s", (_, html) => {
    expect(accountsOn(html)).toEqual(["me@example.com"]);
  });

  it("include the one typed on an earlier step last: the page may have moved to another", () => {
    expect(accountsOn(`<p>now@example.com</p><form>${PASSWORD}</form>`, "before@example.com")).toEqual([
      "now@example.com",
      "before@example.com",
    ]);
  });

  it("are the one shown nearest, not one in the page's footer", () => {
    const html = `<main><p>me@example.com</p><form>${PASSWORD}</form></main><footer>help@example.com</footer>`;
    expect(accountsOn(html)).toEqual(["me@example.com"]);
  });

  it("are none with several shown together, which don't say which", () => {
    expect(accountsOn(`<ul><li>a@example.com</li> <li>b@example.com</li></ul><form>${PASSWORD}</form>`)).toEqual([]);
  });

  it("are none from text too long to be the sign-in's, or hidden fields that aren't the account", () => {
    expect(accountsOn(`<article>${"word ".repeat(500)} me@example.com</article><form>${PASSWORD}</form>`)).toEqual([]);
    expect(accountsOn(`<form><input type="hidden" name="csrf" value="x1">${PASSWORD}</form>`)).toEqual([]);
  });
});
