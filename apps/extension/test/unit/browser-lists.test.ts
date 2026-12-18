import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ATTRIBUTE_ORIGINAL,
  focusWithoutBrowserLists,
  hasHiddenAddressList,
  hasHiddenPasskeyList,
  hideBrowserLists,
  isReadOnly,
  listsSavedPasswords,
  pageAutocomplete,
  readOnlyAfterTyping,
  readOnlyThisClick,
  restoreBrowserLists,
  showBrowserListsOnce,
  skipBrowserListsThisClick,
  stopShowingBrowserLists,
  watchBrowserLists,
} from "../../src/autofill/browser-lists.ts";

const PASSKEYS_ONLY = { passkeys: true, addresses: false };

function field(autocomplete?: string, type?: string): HTMLInputElement {
  const input = document.createElement("input");
  if (autocomplete !== undefined) input.setAttribute("autocomplete", autocomplete);
  if (type !== undefined) input.type = type;
  document.body.append(input);
  return input;
}

/** MutationObserver callbacks run as microtasks. */
const observed = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllEnvs();
  document.body.replaceChildren();
});

describe("hideBrowserLists: passkeys", () => {
  it("takes the webauthn token out and keeps the page's value", () => {
    const input = field("username webauthn");
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username");
    expect(input.getAttribute(ATTRIBUTE_ORIGINAL)).toBe("username webauthn");
    expect(hasHiddenPasskeyList(input)).toBe(true);
    // again: nothing changes
    hideBrowserLists(input);
    expect(input.getAttribute(ATTRIBUTE_ORIGINAL)).toBe("username webauthn");
  });

  it("matches the token in any case and position", () => {
    const input = field("WebAuthn  username");
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username");
  });

  it("leaves fields without the token alone", () => {
    const input = field("username");
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username");
    expect(hasHiddenPasskeyList(input)).toBe(false);
  });

  it("removes an attribute that had only the token, and puts it back", () => {
    const input = field("webauthn");
    hideBrowserLists(input);
    expect(input.hasAttribute("autocomplete")).toBe(false);
    restoreBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("webauthn");
    expect(hasHiddenPasskeyList(input)).toBe(false);
  });

  it("forgets the page's value once the page sets another one without the token", () => {
    const input = field("username webauthn");
    hideBrowserLists(input, PASSKEYS_ONLY);
    input.setAttribute("autocomplete", "email");
    hideBrowserLists(input, PASSKEYS_ONLY);
    expect(hasHiddenPasskeyList(input)).toBe(false);
    expect(input.getAttribute("autocomplete")).toBe("email");
  });

  it("only touches inputs and textareas", () => {
    const form = document.createElement("form");
    form.setAttribute("autocomplete", "webauthn");
    hideBrowserLists(form);
    expect(form.getAttribute("autocomplete")).toBe("webauthn");
  });
});

describe("hideBrowserLists: Firefox", () => {
  it("sets off, which hides its form history too, and gives the page's value back", () => {
    vi.stubEnv("FIREFOX", "true");
    const input = field("username webauthn");
    hideBrowserLists(input, PASSKEYS_ONLY);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(hasHiddenPasskeyList(input)).toBe(true);
    expect(hasHiddenAddressList(input)).toBe(false);
    expect(pageAutocomplete(input)).toBe("username");
    hideBrowserLists(input, PASSKEYS_ONLY);
    expect(input.getAttribute("autocomplete")).toBe("off");
    restoreBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
  });

  it("puts off back after the browser's list was shown once", () => {
    vi.stubEnv("FIREFOX", "true");
    const input = field("username webauthn");
    hideBrowserLists(input, PASSKEYS_ONLY);
    showBrowserListsOnce(input);
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
    stopShowingBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("off");
  });

  it("leaves fields without the token alone", () => {
    vi.stubEnv("FIREFOX", "true");
    const input = field("username");
    hideBrowserLists(input, PASSKEYS_ONLY);
    expect(input.getAttribute("autocomplete")).toBe("username");
  });
});

describe("stopShowingBrowserLists", () => {
  it("takes the token out again before the user leaves the field", () => {
    const input = field("username webauthn");
    hideBrowserLists(input);
    showBrowserListsOnce(input);
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
    stopShowingBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username");
    expect(hasHiddenPasskeyList(input)).toBe(true);
  });

  it("leaves a field that isn't showing the list alone", () => {
    const input = field("username webauthn");
    stopShowingBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
  });
});

describe("showBrowserListsOnce", () => {
  it("does nothing where the list wasn't hidden", () => {
    expect(showBrowserListsOnce(field("username"))).toBe(false);
  });

  it("puts the token back until the user has been in the field once", () => {
    const input = field("username webauthn");
    hideBrowserLists(input);
    const done = vi.fn();
    expect(showBrowserListsOnce(input, done)).toBe(true);
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
    // another strip (a page mutation) while it's shown changes nothing
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");

    // the user's next click: in the field, the token stays
    input.dispatchEvent(new FocusEvent("focusin"));
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
    // they leave it: hidden again
    input.dispatchEvent(new FocusEvent("focusout"));
    expect(input.getAttribute("autocomplete")).toBe("username");
    expect(hasHiddenPasskeyList(input)).toBe(true);
    expect(done).toHaveBeenCalledOnce();
  });

  it("hides it again when a field that still has the focus loses it", () => {
    const input = field("username webauthn");
    hideBrowserLists(input);
    input.focus();
    showBrowserListsOnce(input);
    input.dispatchEvent(new FocusEvent("focusout"));
    expect(input.getAttribute("autocomplete")).toBe("username");
  });
});

describe("watchBrowserLists", () => {
  it("hides fields that are there, added later, or tagged later, and stops cleanly", async () => {
    const early = field("username webauthn");
    const { stop } = watchBrowserLists(undefined, document);
    expect(early.getAttribute("autocomplete")).toBe("username");

    const added = document.createElement("div");
    added.innerHTML = '<input id="added" autocomplete="email webauthn">';
    document.body.append(added);
    const tagged = field("username");
    tagged.setAttribute("autocomplete", "username webauthn");
    await observed();
    // an email field: its address list is hidden too
    expect(document.getElementById("added")?.getAttribute("autocomplete")).toBe("off");
    expect(tagged.getAttribute("autocomplete")).toBe("username");

    stop();
    expect(early.getAttribute("autocomplete")).toBe("username webauthn");
    expect(tagged.getAttribute("autocomplete")).toBe("username webauthn");
    // stopped: no longer hidden
    const late = field("username webauthn");
    await observed();
    expect(late.getAttribute("autocomplete")).toBe("username webauthn");
  });

  it("leaves a field alone while it shows the browser's list", async () => {
    const input = field("username webauthn");
    const { stop } = watchBrowserLists(undefined, document);
    showBrowserListsOnce(input);
    await observed();
    expect(input.getAttribute("autocomplete")).toBe("username webauthn");
    stop();
  });
});

describe("hideBrowserLists: addresses", () => {
  it("turns autocomplete off on an email field and gives the page's value back", () => {
    const input = field(undefined, "email");
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(hasHiddenAddressList(input)).toBe(true);
    expect(hasHiddenPasskeyList(input)).toBe(false);
    restoreBrowserLists(input);
    expect(input.hasAttribute("autocomplete")).toBe(false);
    expect(hasHiddenAddressList(input)).toBe(false);
  });

  it("knows an email field by its autocomplete too", () => {
    const input = field("username email");
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute(ATTRIBUTE_ORIGINAL)).toBe("username email");
  });

  it("leaves other fields, the page's own off, and a setting that's off alone", () => {
    for (const input of [field("username"), field("off", "email"), field("name")]) {
      hideBrowserLists(input);
      expect(hasHiddenAddressList(input)).toBe(false);
    }
    const email = field("email");
    hideBrowserLists(email, PASSKEYS_ONLY);
    expect(email.getAttribute("autocomplete")).toBe("email");
  });

  it("hides both lists on an email field with the token, and keeps the menu's view of the field", () => {
    const input = field("username email webauthn");
    hideBrowserLists(input);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(hasHiddenPasskeyList(input)).toBe(true);
    expect(hasHiddenAddressList(input)).toBe(true);
    // our field detection reads the page's value, as it did before (without the token)
    expect(pageAutocomplete(input)).toBe("username email");
    expect(pageAutocomplete(field("current-password"))).toBe("current-password");
  });

  it("shows the list once, then hides it again when the user leaves the field", () => {
    const input = field("email");
    hideBrowserLists(input);
    expect(showBrowserListsOnce(input)).toBe(true);
    expect(input.getAttribute("autocomplete")).toBe("email");
    input.dispatchEvent(new FocusEvent("focusin"));
    input.dispatchEvent(new FocusEvent("focusout"));
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(hasHiddenAddressList(input)).toBe(true);
  });

  it("hides a field the page turns into an email field later", async () => {
    const input = field("username", "text");
    const { stop } = watchBrowserLists(undefined, document);
    expect(input.getAttribute("autocomplete")).toBe("username");
    input.type = "email";
    await observed();
    expect(input.getAttribute("autocomplete")).toBe("off");
    stop();
    expect(input.getAttribute("autocomplete")).toBe("username");
  });

  it("gives the address lists back when that setting is off, keeping passkeys hidden", () => {
    const email = field("email");
    const both = field("username email webauthn");
    const { set, stop } = watchBrowserLists(undefined, document);
    set(PASSKEYS_ONLY);
    expect(email.getAttribute("autocomplete")).toBe("email");
    expect(hasHiddenAddressList(email)).toBe(false);
    expect(both.getAttribute("autocomplete")).toBe("username email");
    expect(hasHiddenPasskeyList(both)).toBe(true);
    stop();
    expect(both.getAttribute("autocomplete")).toBe("username email webauthn");
  });
});

describe("focusWithoutBrowserLists", () => {
  it("in Firefox, focuses the field while it's read-only, and gives it back writable", () => {
    vi.stubEnv("FIREFOX", "true");
    const input = field("username webauthn");
    const during: boolean[] = [];
    input.addEventListener("focus", () => during.push(input.readOnly, isReadOnly(input)));
    focusWithoutBrowserLists(input);
    expect(document.activeElement).toBe(input);
    expect(during).toEqual([true, false]);
    expect(input.readOnly).toBe(false);
  });

  it("leaves a field the page made read-only as it is", () => {
    vi.stubEnv("FIREFOX", "true");
    const input = field("username");
    input.readOnly = true;
    focusWithoutBrowserLists(input);
    expect(document.activeElement).toBe(input);
    expect(input.readOnly).toBe(true);
  });

  it("just focuses outside Firefox", () => {
    const input = field("username webauthn");
    let readOnly: boolean | undefined;
    input.addEventListener("focus", () => (readOnly = input.readOnly));
    focusWithoutBrowserLists(input);
    expect(document.activeElement).toBe(input);
    expect(readOnly).toBe(false);
  });
});

describe("listsSavedPasswords: where the browser, turned off, would still list what it saved", () => {
  it("is in username and password fields, new passwords too, but not in codes or cards", () => {
    expect(listsSavedPasswords(field("username"), "login")).toBe(true);
    expect(listsSavedPasswords(field("new-password", "password"), "new-password")).toBe(true);
    // a password field we don't offer anything in
    expect(listsSavedPasswords(field(undefined, "password"), undefined)).toBe(true);
    expect(listsSavedPasswords(field("one-time-code"), "one-time-code")).toBe(false);
    expect(listsSavedPasswords(field("cc-number"), "card")).toBe(false);
    expect(listsSavedPasswords(field(), undefined)).toBe(false);
  });

  it("leaves the browser's passkeys and addresses alone where a click is to show them", () => {
    const passkey = field("username webauthn");
    expect(listsSavedPasswords(passkey, "login")).toBe(false);
    hideBrowserLists(passkey);
    expect(listsSavedPasswords(passkey, "login")).toBe(true);
    const email = field(undefined, "email");
    expect(listsSavedPasswords(email, "email")).toBe(false);
    hideBrowserLists(email);
    expect(listsSavedPasswords(email, "email")).toBe(true);
  });

  it("is nowhere in Firefox, which stops listing them itself", () => {
    vi.stubEnv("FIREFOX", "true");
    expect(listsSavedPasswords(field("username"), "login")).toBe(false);
    vi.unstubAllEnvs();
  });
});

describe("readOnlyThisClick", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps any field read-only until just after the click, which our detection ignores", () => {
    vi.useFakeTimers();
    const input = field("username");
    readOnlyThisClick(input);
    expect(input.readOnly).toBe(true);
    expect(isReadOnly(input)).toBe(false);
    input.click();
    vi.runAllTimers();
    expect(input.readOnly).toBe(false);
  });

  it("leaves a field the page made read-only as it is", () => {
    vi.useFakeTimers();
    const input = field("username");
    input.readOnly = true;
    readOnlyThisClick(input);
    input.click();
    vi.runAllTimers();
    expect(isReadOnly(input)).toBe(true);
  });
});

describe("readOnlyAfterTyping", () => {
  it("is writable again before the next key does anything, whatever the page does with it", () => {
    const input = field("username");
    input.addEventListener("keydown", (event) => event.stopPropagation());
    readOnlyAfterTyping(input);
    expect(input.readOnly).toBe(true);
    // ours, not the page's: the field is still one to fill
    expect(isReadOnly(input)).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(input.readOnly).toBe(false);
  });

  it("is writable again soon without another key, and a field the page made read-only stays so", () => {
    vi.useFakeTimers();
    const input = field("username");
    readOnlyAfterTyping(input);
    vi.runAllTimers();
    expect(input.readOnly).toBe(false);
    input.readOnly = true;
    readOnlyAfterTyping(input);
    vi.runAllTimers();
    expect(input.readOnly).toBe(true);
    vi.useRealTimers();
  });
});

describe("skipBrowserListsThisClick", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing until the browser has shown its address list on the field", () => {
    const input = field("email");
    hideBrowserLists(input);
    skipBrowserListsThisClick(input);
    expect(input.readOnly).toBe(false);
  });

  it("makes the field read-only until just after the click, which our detection ignores", () => {
    vi.useFakeTimers();
    const input = field("email");
    hideBrowserLists(input);
    showBrowserListsOnce(input);
    input.dispatchEvent(new FocusEvent("focusin"));
    input.dispatchEvent(new FocusEvent("focusout"));

    skipBrowserListsThisClick(input);
    expect(input.readOnly).toBe(true);
    expect(isReadOnly(input)).toBe(false);
    input.click();
    expect(input.readOnly).toBe(true);
    vi.runAllTimers();
    expect(input.readOnly).toBe(false);
    expect(isReadOnly(input)).toBe(false);
  });

  it("makes it writable again when a press ends without a click", () => {
    vi.useFakeTimers();
    const input = field("email");
    hideBrowserLists(input);
    showBrowserListsOnce(input);
    skipBrowserListsThisClick(input);
    expect(input.readOnly).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(input.readOnly).toBe(false);
  });

  it("in Firefox, also once its passkey list was shown on the field", () => {
    vi.stubEnv("FIREFOX", "true");
    const input = field("username webauthn");
    hideBrowserLists(input, PASSKEYS_ONLY);
    skipBrowserListsThisClick(input);
    expect(input.readOnly).toBe(false);
    showBrowserListsOnce(input);
    input.dispatchEvent(new FocusEvent("focusin"));
    input.dispatchEvent(new FocusEvent("focusout"));
    skipBrowserListsThisClick(input);
    expect(input.readOnly).toBe(true);
  });

  it("not for the passkey list outside Firefox", () => {
    const input = field("username webauthn");
    hideBrowserLists(input, PASSKEYS_ONLY);
    showBrowserListsOnce(input);
    input.dispatchEvent(new FocusEvent("focusin"));
    input.dispatchEvent(new FocusEvent("focusout"));
    skipBrowserListsThisClick(input);
    expect(input.readOnly).toBe(false);
  });

  it("leaves a field the page made read-only alone", () => {
    const input = field("email");
    hideBrowserLists(input);
    showBrowserListsOnce(input);
    input.readOnly = true;
    skipBrowserListsThisClick(input);
    expect(isReadOnly(input)).toBe(true);
  });
});
