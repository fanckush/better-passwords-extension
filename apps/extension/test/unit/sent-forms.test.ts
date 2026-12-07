// What a page tells the background as its forms are sent and go away, on pages shaped like the
// e2e site's (test/e2e/pages), each site's own script played by hand.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SentForms } from "../../src/autofill/sent-forms.ts";

const listeners: [EventTarget, string, (event: Event) => void][] = [];
let told: unknown[] = [];

/** The content script on the page now; events count as the user's unless `trusted` says otherwise. */
function contentScript(trusted = () => true) {
  return new SentForms({
    tell: (message) => told.push(message),
    listen: (target, type, listener) => {
      target.addEventListener(type, listener, { capture: true });
      listeners.push([target, type, listener]);
    },
    isTrusted: trusted,
    watchMs: 5,
  });
}

beforeEach(() => {
  told = [];
  // happy-dom lays nothing out: anything not inside [hidden] counts as shown
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const hidden = this.closest("[hidden]");
    return { width: hidden ? 0 : 200, height: hidden ? 0 : 24 } as DOMRect;
  });
});

afterEach(() => {
  for (const [target, type, listener] of listeners.splice(0)) {
    target.removeEventListener(type, listener, { capture: true });
  }
  vi.restoreAllMocks();
});

const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector(selector) as T;

/** The user types `value` and leaves the field. */
function type(selector: string, value: string) {
  const field = $(selector);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

const submit = (form = "form") => $(form).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const click = (selector: string) => $(selector).dispatchEvent(new MouseEvent("click", { bubbles: true }));
const enter = (selector: string) =>
  $(selector).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

/** Waits a few of the content script's checks for fields going away. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const SIGNUP = `<form id="signup">
  <label>Email <input id="email" name="email" type="email" autocomplete="email" /></label>
  <label>Password <input id="new" name="password" type="password" autocomplete="new-password" /></label>
  <label>Confirm password <input id="confirm" type="password" autocomplete="new-password" /></label>
  <p id="error" role="alert"></p>
  <button id="create" type="submit">Create account</button>
</form>`;

const SIGNIN = `<form id="signin">
  <label>Email <input id="user" name="user" type="email" autocomplete="username" /></label>
  <label>Password <input id="pass" name="pass" type="password" autocomplete="current-password" /></label>
  <button id="sign-in" type="submit">Sign in</button>
</form>`;

/** The menu filled a generated password into the field. */
function fillGenerated(page: SentForms, selector = "#new", password = "Gen-1") {
  for (const field of document.querySelectorAll<HTMLInputElement>("input[type=password]")) field.value = password;
  page.generatedFilled($(selector), password, false);
}

describe("a generated password", () => {
  it("is reported gone, with the form's email, when its dialog closes (created, or dismissed)", async () => {
    document.body.innerHTML = `<div id="dialog" role="dialog">${SIGNUP}</div>`;
    const page = contentScript();
    type("#email", "dialog@example.com");
    fillGenerated(page);
    expect(told).toEqual([{ type: "generated-username", username: "dialog@example.com" }]);
    $("#dialog").remove();
    await vi.waitFor(() =>
      expect(told).toContainEqual({ type: "generated-form-gone", username: "dialog@example.com" }),
    );
  });

  it("isn't reported while the site keeps the form (it rejected it, or the browser blocked it)", async () => {
    document.body.innerHTML = SIGNUP;
    const page = contentScript();
    type("#email", "taken@example.com");
    fillGenerated(page);
    submit();
    $("#error").textContent = "That email is already taken.";
    await settle();
    expect(told.map((m) => (m as { type: string }).type)).toEqual(["generated-username"]);
  });

  it("goes with the email of a multi-step sign-up's earlier step", async () => {
    document.body.innerHTML = `
      <div id="step1"><form><label>Email <input id="email" type="email" autocomplete="email" /></label>
        <button id="continue" type="button">Continue</button></form></div>
      <div id="step2" hidden><form><label>Password <input id="new" type="password" autocomplete="new-password" /></label>
        <button type="submit">Create account</button></form></div>`;
    const page = contentScript();
    type("#email", "steps@example.com");
    $("#step1").hidden = true;
    $("#step2").hidden = false;
    fillGenerated(page);
    $("#step2").textContent = "Welcome!";
    await vi.waitFor(() => expect(told).toContainEqual({ type: "generated-form-gone", username: "steps@example.com" }));
  });

  it("is reported gone on a page without a form, and not as a typed login", async () => {
    document.body.innerHTML = `<div id="signup">
      <label>Email <input id="email" type="email" autocomplete="email" /></label>
      <label>Password <input id="new" type="password" autocomplete="new-password" /></label>
      <div id="go" role="button" tabindex="0">Sign up</div></div>`;
    const page = contentScript();
    type("#email", "formless@example.com");
    fillGenerated(page);
    click("#go");
    $("#signup").replaceWith("Welcome!");
    await vi.waitFor(() =>
      expect(told).toContainEqual({ type: "generated-form-gone", username: "formless@example.com" }),
    );
    expect(told).not.toContainEqual(expect.objectContaining({ type: "login-sent" }));
  });

  it("tells the email as it changes, and says the form's email now when asked, before any change event", () => {
    document.body.innerHTML = SIGNUP;
    const page = contentScript();
    type("#email", "new-user@example.com");
    fillGenerated(page);
    type("#email", "fixed@example.com");
    expect(told).toContainEqual({ type: "generated-username", username: "fixed@example.com" });
    // typed, and the page moved on before the field lost focus
    $("#email").value = "renamed@example.com";
    expect(page.usernameFor("Gen-1")).toBe("renamed@example.com");
    expect(page.usernameFor("someone else's")).toBeUndefined();
  });

  it("is marked saved once the password manager has it", () => {
    document.body.innerHTML = SIGNUP;
    const page = contentScript();
    fillGenerated(page);
    page.generatedSaved("another");
    expect(page.generated?.saved).toBe(false);
    page.generatedSaved("Gen-1");
    expect(page.generated?.saved).toBe(true);
  });
});

describe("a login sent with a form", () => {
  it("is told as the form is sent, then gone with the form", async () => {
    document.body.innerHTML = SIGNIN;
    contentScript();
    type("#user", "spa@example.com");
    type("#pass", "typed-pass");
    submit();
    expect(told).toEqual([{ type: "login-sent", username: "spa@example.com", password: "typed-pass" }]);
    $("#signin").replaceWith("Welcome!");
    await vi.waitFor(() => expect(told).toContainEqual({ type: "login-form-gone" }));
  });

  it("is sent by Enter, or a click on its button, once", () => {
    document.body.innerHTML = SIGNIN;
    contentScript();
    type("#user", "a@example.com");
    type("#pass", "p");
    enter("#pass");
    click("#sign-in");
    submit();
    expect(told).toEqual([{ type: "login-sent", username: "a@example.com", password: "p" }]);
  });

  it("is dropped when the password is typed again (the site said it was wrong)", () => {
    document.body.innerHTML = SIGNIN;
    contentScript();
    type("#user", "wrong@example.com");
    type("#pass", "not-it");
    submit();
    type("#pass", "not-it-2");
    expect(told.at(-1)).toEqual({ type: "login-edited" });
  });

  it("isn't taken from a page's own script, which could make up any password", () => {
    document.body.innerHTML = SIGNIN;
    // no click or key of the user's just now
    Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true });
    try {
      contentScript(() => false);
      type("#user", "a@example.com");
      type("#pass", "chosen-by-the-page");
      click("#sign-in");
      enter("#pass");
      submit();
      expect(told).toEqual([]);
    } finally {
      delete (navigator as { userActivation?: unknown }).userActivation;
    }
  });

  it("says whether the sign-in went through: still watching, asked again, or moved on", () => {
    document.body.innerHTML = SIGNIN;
    const page = contentScript();
    type("#user", "a@example.com");
    type("#pass", "p");
    submit();
    expect(page.signInState()).toBe("watching");
    // the next page asks for the password again
    document.body.innerHTML = SIGNIN;
    expect(page.signInState()).toBe("failed");
    document.body.innerHTML = "<p>Welcome!</p>";
    expect(page.signInState()).toBe("moved-on");
  });
});

describe("a card sent with a payment form", () => {
  it("is told once per card as Pay is clicked, then gone with the form", async () => {
    document.body.innerHTML = `<form id="payment">
      <input id="number" autocomplete="cc-number" /><input id="holder" autocomplete="cc-name" />
      <input id="expiry" autocomplete="cc-exp" placeholder="MM / YY" /><input id="cvc" autocomplete="cc-csc" />
      <button id="pay" type="submit">Pay</button></form>`;
    contentScript();
    type("#number", "5555 5555 5555 4444");
    type("#expiry", "01 / 30");
    click("#pay");
    click("#pay");
    expect(told).toEqual([
      {
        type: "card-sent",
        card: { holder: "", number: "5555555555554444", expiry: { month: 1, year: 2030 }, code: "" },
      },
    ]);
    $("#payment").remove();
    await vi.waitFor(() => expect(told).toContainEqual({ type: "card-form-gone" }));
  });
});
