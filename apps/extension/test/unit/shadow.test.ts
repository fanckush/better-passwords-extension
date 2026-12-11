import { beforeEach, describe, expect, it, vi } from "vitest";
import { watchBrowserLists } from "../../src/autofill/browser-lists.ts";
import { fieldKind } from "../../src/autofill/fields.ts";
import {
  deepActiveElement,
  deepContains,
  deepQueryAll,
  deepTarget,
  formOf,
  isFocused,
} from "../../src/autofill/shadow.ts";
import { sentLogin, submittedScope } from "../../src/autofill/submission.ts";
import { fillCredentials, usernameNear } from "../../src/fill.ts";

// Fields inside web components (see shadow.ts): mdui's `<mdui-text-field>` on identity.chrome.dev,
// Reddit's `<faceplate-text-input>`. Their input lives in the component's shadow root.

beforeEach(() => {
  document.body.innerHTML = "";
  // happy-dom has no layout; everything is shown
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 200, height: 24 } as DOMRect);
});

/** Puts `html` into a new open (or closed) shadow root of `host`. */
function component(host: Element, html: string, mode: ShadowRootMode = "open"): ShadowRoot {
  const root = host.attachShadow({ mode });
  root.innerHTML = html;
  return root;
}

/** A page of `html`, with each `[data-shadow]` element given its attribute's HTML as its shadow root. */
function page(html: string) {
  document.body.innerHTML = html;
  for (const host of document.querySelectorAll("[data-shadow]"))
    component(host, host.getAttribute("data-shadow") ?? "");
}

const inner = (hostSelector: string) =>
  document.querySelector(hostSelector)?.shadowRoot?.querySelector("input") as HTMLInputElement;

// identity.chrome.dev/passkey-form-autofill: the username in a component, a hidden password beside it
const MDUI = `<form action="/auth/username">
  <x-text-field id="username" name="username" data-shadow='<input type="text" autocomplete="username webauthn">'></x-text-field>
  <input type="password" name="password" hidden>
  <x-button type="submit" data-shadow="<button><slot></slot></button>">Continue</x-button>
</form>`;

// Reddit's: the component's own attributes say what its field is; the field has none
const REDDIT = `<form>
  <x-input id="login-username" name="username" label="Email or username" data-shadow='<input type="text">'></x-input>
  <x-input id="login-password" name="password" label="Password" data-shadow='<input type="password">'></x-input>
  <button type="submit">Log In</button>
</form>`;

describe("shadow helpers", () => {
  it("find a component's field: its form, in order, and focus", () => {
    page(MDUI);
    const field = inner("#username");
    expect(formOf(field)).toBe(document.querySelector("form"));
    expect(deepQueryAll(document, "input")).toEqual([field, document.querySelector("input[type=password]")]);
    expect(deepContains(document.querySelector("form") as Element, field)).toBe(true);
    field.focus();
    expect(deepActiveElement()).toBe(field);
    expect(isFocused(field)).toBe(true);
  });

  it("see the field an event came from, not the component the page sees", () => {
    page(MDUI);
    const field = inner("#username");
    let seen: EventTarget | null = null;
    document.addEventListener("focusin", (event) => (seen = deepTarget(event)), { once: true });
    field.focus();
    expect(seen).toBe(field);
  });

  it("leave a closed shadow root closed", () => {
    document.body.innerHTML = "<form><x-closed></x-closed></form>";
    component(document.querySelector("x-closed") as Element, "<input>", "closed");
    expect(deepQueryAll(document, "input")).toEqual([]);
  });
});

describe("a component's field", () => {
  it("is a sign-in's username, as the page marks it", () => {
    page(MDUI);
    expect(fieldKind(inner("#username"))).toBe("login");
  });

  it("goes by the component's name when it has none of its own", () => {
    page(REDDIT);
    expect(fieldKind(inner("#login-username"))).toBe("login");
    expect(fieldKind(inner("#login-password"))).toBe("login");
  });

  it("pairs with the other fields of the form around its component", () => {
    page(`<form>
      <x-input data-shadow='<input type="email" autocomplete="email">'></x-input>
      <x-input data-shadow='<input type="password" autocomplete="new-password">'></x-input>
      <x-input class="confirm" data-shadow='<input type="password">'></x-input>
    </form>`);
    // a password and its confirmation: a sign-up's
    expect(fieldKind(inner(".confirm"))).toBe("new-password");
  });

  it("gets the login, with an input event the page hears outside the component", () => {
    page(REDDIT);
    const heard: EventTarget[] = [];
    document.addEventListener("input", (event) => heard.push(deepTarget(event) as EventTarget));
    // as the popup injects it: on its own
    const injected = new Function(`return (${fillCredentials.toString()})`)() as typeof fillCredentials;
    expect(injected(window.location.origin, "jane", "hunter2", inner("#login-username"))).toBe("filled");
    expect(inner("#login-username").value).toBe("jane");
    expect(inner("#login-password").value).toBe("hunter2");
    expect(heard).toEqual([inner("#login-username"), inner("#login-password")]);
  });

  it("is sent with its form: by a click on a component's button, and read for saving", () => {
    page(REDDIT.replace('<button type="submit">Log In</button>', MDUI.match(/<x-button.*<\/x-button>/)?.[0] ?? ""));
    inner("#login-username").value = "jane";
    inner("#login-password").value = "hunter2";
    const button = document.querySelector("x-button")?.shadowRoot?.querySelector("button") as HTMLButtonElement;
    const form = document.querySelector("form");
    expect(submittedScope(button)).toBe(form);
    // a click on the button's text lands on the component itself
    expect(submittedScope(document.querySelector("x-button"))).toBe(form);
    expect(sentLogin(form as HTMLFormElement)).toEqual({
      field: inner("#login-password"),
      username: "jane",
      password: "hunter2",
    });
    expect(usernameNear(inner("#login-password"))).toBe("jane");
  });
});

describe("watchBrowserLists in components", () => {
  const observed = () => new Promise((resolve) => setTimeout(resolve));

  it("hides the passkey list on a component's field, there or drawn later", async () => {
    page(MDUI);
    const { stop } = watchBrowserLists({ passkeys: true, addresses: false }, document);
    expect(inner("#username").getAttribute("autocomplete")).toBe("username");
    // drawn into a shadow root already watched
    const root = document.querySelector("#username")?.shadowRoot as ShadowRoot;
    root.innerHTML = '<input id="redrawn" autocomplete="username webauthn">';
    await observed();
    expect(root.querySelector("#redrawn")?.getAttribute("autocomplete")).toBe("username");
    stop();
    expect(root.querySelector("#redrawn")?.getAttribute("autocomplete")).toBe("username webauthn");
  });

  it("finds a component given its shadow root after the page was looked at, once the user gets to it", () => {
    document.body.innerHTML = "<x-text-field></x-text-field>";
    const { stop } = watchBrowserLists({ passkeys: true, addresses: false }, document);
    // as a component's script defines it: nothing the page's observer sees
    const root = component(
      document.querySelector("x-text-field") as Element,
      '<input autocomplete="username webauthn">',
    );
    const field = root.querySelector("input") as HTMLInputElement;
    field.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    expect(field.getAttribute("autocomplete")).toBe("username");
    stop();
  });
});
