// The toolbar popup, run as it is against a fake background (see support/page.ts).

import { afterEach, describe, expect, it, vi } from "vitest";
import { words } from "../support/messages.ts";
import {
  type Answer,
  appleBackground,
  appleView,
  bitwardenBackground,
  browserManager,
  button,
  closePage,
  field,
  MASTER_PASSWORD,
  openPage,
  PAIRING_CODE,
  settle,
  text,
  typeInto,
} from "../support/page.ts";

afterEach(closePage);

/** Opens one of the popup's pages from its row or tile, and waits for it to slide in. */
async function open(...ids: string[]) {
  for (const id of ids) {
    const opener = [...document.querySelectorAll<HTMLElement>(`[data-opens="${id}"]`)].at(-1);
    if (!opener) throw new Error(`nothing opens "${id}" in: ${text()}`);
    opener.click();
    await settle();
  }
}
const back = async () => {
  [...document.querySelectorAll<HTMLElement>(".page-back")].at(-1)?.click();
  await settle();
};
/** The pages over home, by their headings. */
const openPages = () => [...document.querySelectorAll("section.page h1")].map((h) => h.textContent);
const tile = (account: string) => document.querySelector<HTMLElement>(`.dock-tile[data-account="${account}"]`);

async function typeCode(code = PAIRING_CODE) {
  typeInto(field(words("verification_code_field")), code);
  await settle();
}

describe("the popup while Apple Passwords is locked", () => {
  it("asks for a code straight away, and a fresh one each time it opens", async () => {
    const { world, answer } = appleBackground();
    await openPage("popup", answer);
    expect(text()).toContain(words("menu_enter_code", { computer: "Mac" }));
    expect(world.codesShown).toBe(1);
    // closed and opened again: the last code may have been closed too
    await openPage("popup", answer);
    expect(world.codesShown).toBe(2);
    await typeCode();
    expect(text()).toContain(words("popup_open_website"));
  });
});

describe("the popup's unlock, more", () => {
  it("unlocks with the code, and Lock ends the session: the next open asks for a code again", async () => {
    const { world, answer } = appleBackground();
    const page = await openPage("popup", answer);
    await typeCode("000000");
    expect(text()).toContain(words("error_incorrect_code"));
    // a wrong code burns the challenge: a fresh one is on screen
    expect(world.codesShown).toBe(2);
    await typeCode();
    expect(text()).toContain(words("popup_open_website"));
    expect(tile("apple")?.classList.contains("off")).toBe(false);
    button(words("lock")).click();
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("lock");
    // seen going grey, then out of the way: it doesn't ask for a new code by itself
    expect(tile("apple")?.classList.contains("off")).toBe(true);
    expect(page.closed()).toBe(true);
    expect(world.codesShown).toBe(2);
    await openPage("popup", answer);
    expect(text()).toContain(words("menu_enter_code", { computer: "Mac" }));
  });

  it("offers the companion app while unlocking, leading to the extension's page about it", async () => {
    const { answer } = appleBackground();
    const page = await openPage("popup", answer);
    button(words("get_companion_app")).click();
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("open-companion-page");
  });

  it("lets problems be reported while unlocking and once unlocked", async () => {
    const { answer } = appleBackground();
    await openPage("popup", answer);
    expect(button(words("report_page"))).toBeDefined();
    await typeCode();
    expect(button(words("report_page"))).toBeDefined();
    await open("settings");
  });

  it("says how to finish setting up the companion app, and still takes the code", async () => {
    const { answer } = appleBackground({ status: { companion: "needs-setup" } });
    await openPage("popup", answer);
    expect(text()).toContain(words("menu_enter_code", { computer: "Mac" }));
    expect(text()).toContain(words("pitch_skip_step"));
    expect(button(words("finish_setting_up"))).toBeTruthy();
    await typeCode();
    await open("account:apple");
    expect(field(words("popup_enter_code")).disabled).toBe(true);
    expect(button(words("finish_setting_up"))).toBeTruthy();
  });
});

describe("the popup where Windows Hello can enter Apple's code", () => {
  function withReader(outcome: "unlocks" | "can't" | "wrong code") {
    const background = appleBackground({
      more: (request) => {
        if (request.type !== "enter-shown-code") return undefined;
        if (outcome === "wrong code") throw new Error(words("error_incorrect_code"));
        if (outcome === "unlocks") background.world.state = "unlocked";
        return outcome === "unlocks";
      },
    });
    return background;
  }
  const asked = (page: Awaited<ReturnType<typeof openPage>>) =>
    page.requests.filter((r) => r.type === "enter-shown-code").length;

  it("unlocks without typing", async () => {
    const { world, answer } = withReader("unlocks");
    await openPage("popup", answer);
    await settle();
    expect(text()).toContain(words("popup_open_website"));
    expect(world.codesShown).toBe(1);
  });

  it("leaves the box to type in when it can't, and asks once", async () => {
    const { answer } = withReader("can't");
    const page = await openPage("popup", answer);
    await settle();
    await typeCode("000000");
    expect(asked(page)).toBe(1);
    await typeCode();
    expect(text()).toContain(words("popup_open_website"));
  });

  it("says when the code was wrong, and leaves the box to the user", async () => {
    const { answer } = withReader("wrong code");
    const page = await openPage("popup", answer);
    await settle();
    expect(text()).toContain(words("error_incorrect_code"));
    expect(asked(page)).toBe(1);
    await typeCode();
    expect(text()).toContain(words("popup_open_website"));
  });

  it("doesn't ask again when the popup came back to type instead", async () => {
    const background = appleBackground({
      more: (request) =>
        request.type === "popup-intent" ? { hideMyEmailConsent: false, unlock: "apple", typeInstead: true } : undefined,
    });
    const page = await openPage("popup", background.answer);
    await settle();
    expect(asked(page)).toBe(0);
    expect(field(words("verification_code_field"))).toBeTruthy();
  });
});

describe("the popup with Touch ID", () => {
  const touchId = { unlock: { kind: "pairing-code" as const, digits: 6, touchId: true } };

  function withTouchId(cancelled = false) {
    return appleBackground({
      status: { companion: "ready", userCheck: "touch-id" },
      more: (request) => {
        if (request.type === "unlock-with-touch-id") {
          if (cancelled) throw new Error("Touch ID was cancelled.");
          world.state = "unlocked";
          return { accounts: [] };
        }
        return undefined;
      },
    });
  }
  let world: ReturnType<typeof appleBackground>["world"];

  it("connects without mentioning a check once the user confirmed before", async () => {
    const background = withTouchId();
    world = background.world;
    let waiting = "";
    const page = await openPage("popup", (request) => {
      if (request.type === "unlock-with-touch-id") waiting = text();
      const reply = background.answer(request);
      if (request.type === "get-status" && background.world.state !== "unlocked") {
        const [account] = (reply as { accounts: object[] }).accounts;
        const unlock = { kind: "pairing-code", digits: 6, touchId: true, quiet: true };
        return { ...(reply as object), accounts: [{ ...account, unlock }] };
      }
      return reply;
    });
    await vi.waitFor(() => expect(page.requests.map((r) => r.type)).toContain("unlock-with-touch-id"));
    expect(waiting).toContain(words("sb_connecting"));
    expect(waiting).not.toContain(words("confirm_you_enters_code"));
    await vi.waitFor(() => expect(text()).toContain(words("popup_open_website")));
  });

  it("unlocks without typing, and its switch turns it off for next time", async () => {
    const background = withTouchId();
    world = background.world;
    const answer: typeof background.answer = (request) => {
      const reply = background.answer(request);
      if (request.type === "get-status" && world.state !== "unlocked") {
        return { ...(reply as object), accounts: [{ ...(reply as { accounts: object[] }).accounts[0], ...touchId }] };
      }
      return reply;
    };
    const page = await openPage("popup", answer);
    expect(page.requests.map((r) => r.type)).toContain("unlock-with-touch-id");
    expect(text()).toContain(words("popup_open_website"));
    await open("account:apple");
    const toggle = field(words("popup_enter_code"));
    expect(toggle.checked).toBe(true);
    toggle.click();
    await settle();
    expect(page.requests).toContainEqual(
      expect.objectContaining({ type: "set-account-settings", settings: expect.objectContaining({ touchId: false }) }),
    );
  });

  it("cancelled, leaves the code to type, and offers Touch ID again", async () => {
    const background = withTouchId(true);
    world = background.world;
    const answer: typeof background.answer = (request) => {
      const reply = background.answer(request);
      if (request.type === "get-status") {
        return { ...(reply as object), accounts: [{ ...(reply as { accounts: object[] }).accounts[0], ...touchId }] };
      }
      return reply;
    };
    await openPage("popup", answer);
    expect(text()).toContain("Touch ID was cancelled.");
    expect(button(words("popup_enter_code_for_me"))).toBeTruthy();
    await typeCode();
    expect(text()).toContain(words("popup_open_website"));
  });
});

describe("the popup while Apple's helper is slow to start", () => {
  /** `finish` ends the wait for it: answering, or not. */
  function slowHelper() {
    const { world, answer } = appleBackground();
    let connecting = true;
    let error = "";
    let finish = (_error?: string) => {};
    const view = () => ({
      accounts: [
        appleView(
          world.state,
          connecting || error ? { state: "offline", ...(connecting ? { connecting } : { error }) } : {},
        ),
      ],
    });
    const more: Answer = (request) => {
      if (request.type === "get-status" && (connecting || error)) return view();
      if (request.type !== "retry-connection") return answer(request);
      connecting = true;
      return new Promise((resolve) => {
        finish = (why) => {
          connecting = false;
          error = why ?? "";
          resolve(view());
        };
      });
    };
    return { answer: more, finish: (why?: string) => finish(why) };
  }
  const box = () => document.querySelector("input.code");

  it("says it's connecting, with no box for a code that isn't there, then goes on to the code", async () => {
    const { answer, finish } = slowHelper();
    await openPage("popup", answer);
    expect(text()).toContain(words("sb_connecting"));
    expect(box()).toBeNull();
    finish();
    await vi.waitFor(() => expect(box()).not.toBeNull());
    expect(text()).not.toContain(words("sb_connecting"));
    await typeCode();
    expect(text()).toContain(words("popup_open_website"));
  });

  it("offers trying again when it never answers", async () => {
    const { answer, finish } = slowHelper();
    await openPage("popup", answer);
    finish(words("error_helper_timeout"));
    await vi.waitFor(() => expect(text()).toContain(words("error_helper_timeout")));
    expect(box()).toBeNull();
    button(words("try_again")).click();
    await settle();
    expect(text()).toContain(words("sb_connecting"));
    finish();
    await vi.waitFor(() => expect(box()).not.toBeNull());
  });
});

describe("the popup around setup", () => {
  it("asks which password manager before anything is set up; Back goes a step at a time", async () => {
    const { answer } = appleBackground({ state: "needs-setup" });
    await openPage("popup", answer);
    const heading = () => document.querySelector("h1, h2")?.textContent;
    expect(text()).toContain(words("which_password_manager"));
    button(words("apple_passwords")).click();
    await settle();
    expect(heading()).toBe(words("setup_how_it_connects"));
    button(words("continue")).click();
    await settle();
    expect(heading()).toBe(words("setup_set_up"));
    button(words("back")).click();
    await settle();
    expect(heading()).toBe(words("setup_how_it_connects"));
    button(words("back")).click();
    await settle();
    expect(text()).toContain(words("which_password_manager"));
  });

  it("reopened while Apple's setup is under way, still waits, without the explanation; Back to the choice sticks", async () => {
    const { answer } = appleBackground({ state: "needs-setup" });
    await openPage("popup", answer);
    button(words("apple_passwords")).click();
    await settle();
    button(words("continue")).click();
    await settle();
    button(words("setup_rather_not_install")).click();
    await settle();
    button(words("setup_copy_terminal")).click();
    await settle();
    // the popup closes while the user is in Terminal
    await openPage("popup", answer);
    expect(text()).toContain(words("setup_waiting"));
    expect(text()).not.toContain(words("setup_how_it_connects"));
    // never a dead end: Back leads to the choice, which a reopened popup then keeps
    button(words("back")).click();
    await settle();
    expect(text()).toContain(words("which_password_manager"));
    await openPage("popup", answer);
    expect(text()).toContain(words("which_password_manager"));
  });

  it("says setup worked once, then asks for the code as usual", async () => {
    let justConnected = true;
    const { answer } = appleBackground({
      more: (request) => {
        if (request.type === "setup-seen") justConnected = false;
        return undefined;
      },
    });
    const withSetup: typeof answer = (request) => {
      const reply = answer(request);
      return request.type === "get-status"
        ? { ...(reply as object), ...(justConnected ? { justConnected } : {}) }
        : reply;
    };
    const page = await openPage("popup", withSetup);
    expect(document.querySelector("h1")?.textContent).toBe(words("setup_connected"));
    expect(page.requests.map((r) => r.type)).toContain("setup-seen");
    await openPage("popup", withSetup);
    expect(text()).toContain(words("menu_enter_code", { computer: "Mac" }));
  });
});

describe("the popup with Bitwarden next to Apple Passwords", () => {
  const unlockRow = (name: string) =>
    [...document.querySelectorAll<HTMLElement>(".unlock-row")].find((row) => row.textContent?.includes(name));
  const masterPassword = () => document.querySelector<HTMLInputElement>("input.password");

  async function typePassword(password = MASTER_PASSWORD) {
    const input = masterPassword();
    if (!input) throw new Error(`no master password in: ${text()}`);
    input.value = password;
    input.form?.requestSubmit();
    await settle();
  }

  it("lists both while locked, and the one being unlocked stays open as the popup reopens", async () => {
    const { answer } = bitwardenBackground();
    await openPage("popup", answer);
    expect(unlockRow("Apple Passwords")).toBeTruthy();
    expect(masterPassword()).toBeNull();
    unlockRow("Bitwarden")?.click();
    await settle();
    expect(masterPassword()).toBeTruthy();
    // the popup closes while the user looks the password up: back where they were
    await openPage("popup", answer);
    expect(masterPassword()).toBeTruthy();
    await typePassword("not it");
    expect(text()).toContain(words("error_wrong_master_password"));
    await typePassword();
    expect(masterPassword()).toBeNull();
    expect(tile("bitwarden-1")?.classList.contains("off")).toBe(false);
    expect(tile("apple")?.classList.contains("off")).toBe(true);
  });

  it("a locked account's tile opens its unlock over the logins, and closes it again", async () => {
    const { answer } = bitwardenBackground({ apple: "unlocked" });
    await openPage("popup", answer);
    expect(masterPassword()).toBeNull();
    tile("bitwarden-1")?.click();
    await settle();
    expect(masterPassword()).toBeTruthy();
    tile("bitwarden-1")?.click();
    await settle();
    expect(masterPassword()).toBeNull();
    // Back does the same
    tile("bitwarden-1")?.click();
    await settle();
    await back();
    expect(masterPassword()).toBeNull();
    // unlocked, its tile opens its page
    tile("bitwarden-1")?.click();
    await settle();
    await typePassword();
    tile("bitwarden-1")?.click();
    await settle();
    expect(openPages()).toEqual(["Bitwarden"]);
    expect(button(words("open_account", { account: "Bitwarden" }))).toBeTruthy();
  });

  it("locks one account from its page, and unlocks it from there again", async () => {
    const { world, answer } = bitwardenBackground({ apple: "unlocked", bitwarden: "unlocked" });
    const page = await openPage("popup", answer);
    await open("account:bitwarden-1");
    const act = () => document.querySelector<HTMLElement>(".account-head button");
    expect(act()?.textContent).toBe(words("lock"));
    act()?.click();
    await settle();
    expect(page.requests).toContainEqual({ type: "lock", account: "bitwarden-1" });
    expect(world.apple).toBe("unlocked");
    expect(page.closed()).toBe(false);
    expect(act()?.textContent).toBe(words("unlock"));
    act()?.click();
    await settle();
    expect(openPages()).toEqual([]);
    expect(masterPassword()).toBeTruthy();
  });

  it("locked elsewhere under an open page: nothing is asked for until home is back", async () => {
    const { world, answer } = appleBackground({ state: "unlocked" });
    const page = await openPage("popup", answer);
    await open("settings");
    world.state = "locked";
    page.tell({ type: "accounts-changed", unlocked: true });
    await settle();
    expect(openPages()).toEqual([words("popup_settings")]);
    expect(world.codesShown).toBe(0);
    expect(document.querySelector("section.page .value")?.textContent).toBe(words("locked"));
    await back();
    expect(world.codesShown).toBe(1);
    expect(text()).toContain(words("menu_enter_code", { computer: "Mac" }));
  });

  it("locked while open, shows the password and waits to be asked before Touch ID", async () => {
    const { world, answer } = bitwardenBackground({
      apple: "needs-setup",
      bitwarden: "unlocked",
      touchId: true,
      keys: "ready",
    });
    const page = await openPage("popup", answer);
    world.bitwarden = "locked";
    page.tell({ type: "accounts-changed", unlocked: true });
    await settle();
    expect(masterPassword()).toBeTruthy();
    expect(page.requests.map((r) => r.type)).not.toContain("unlock-with-touch-id");
    button(words("unlock_with_touch_id")).click();
    await settle();
    expect(page.requests).toContainEqual(
      expect.objectContaining({ type: "unlock-with-touch-id", account: "bitwarden-1" }),
    );
    expect(masterPassword()).toBeNull();
  });

  it("the fingerprint, with the app ready, turns Touch ID on with this unlock; next time Touch ID unlocks", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", keys: "ready" });
    const page = await openPage("popup", answer);
    button(words("unlock_with_touch_id")).click();
    await settle();
    expect(text()).toContain(words("popup_touch_id_password_once"));
    await typePassword();
    expect(page.requests).toContainEqual(
      expect.objectContaining({ type: "unlock-with-password", turnOnTouchId: true }),
    );
    world.bitwarden = "locked";
    const again = await openPage("popup", answer);
    expect(again.requests).toContainEqual(
      expect.objectContaining({ type: "unlock-with-touch-id", account: "bitwarden-1" }),
    );
  });

  it("the button, without the app, says what it needs, folds away, and goes once told not to", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup" });
    const page = await openPage("popup", answer);
    const offer = () => document.querySelector<HTMLElement>(".touch-id-offer");
    button(words("unlock_without_master")).click();
    await settle();
    expect(offer()?.hidden).toBe(false);
    expect(offer()?.textContent).toContain(words("popup_touch_id_needs_app"));
    button(words("get_companion_app"));
    button(words("unlock_without_master")).click();
    expect(offer()?.hidden).toBe(true);
    button(words("unlock_without_master")).click();
    button(words("dont_show_again_button")).click();
    await settle();
    expect(page.requests).toContainEqual({ type: "set-settings", settings: { companionTouchIdHint: false } });
    expect(world.settings.companionTouchIdHint).toBe(false);
    await openPage("popup", answer);
    expect(masterPassword()).toBeTruthy();
    expect(() => button(words("unlock_without_master"))).toThrow();
  });

  it("on a Mac without Touch ID, never mentions it: its password unlocks, once allowed", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", keys: "ready", check: "password" });
    const page = await openPage("popup", answer);
    button(words("unlock_with_mac_password")).click();
    await settle();
    expect(text()).toContain(words("mac_password_warning"));
    // folded away again, it isn't allowed
    button(words("unlock_with_mac_password")).click();
    button(words("unlock_with_mac_password")).click();
    await settle();
    await typePassword();
    expect(page.requests).toContainEqual(
      expect.objectContaining({ type: "unlock-with-password", turnOnTouchId: true, macPassword: true }),
    );
    await open("account:bitwarden-1");
    expect(field(words("popup_mac_password_unlock")).checked).toBe(true);
    expect(text()).not.toContain("Touch ID");
    field(words("popup_mac_password_unlock")).click();
    await settle();
    expect(world.touchId).toBe(false);
  });

  it("the button folded away again turns nothing on", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", keys: "ready", check: "password" });
    await openPage("popup", answer);
    button(words("unlock_with_mac_password")).click();
    button(words("unlock_with_mac_password")).click();
    await typePassword();
    expect(world.bitwarden).toBe("unlocked");
    expect(world.touchId).toBe(false);
  });

  it("Touch ID turns on only while unlocked, and off again, from its switch", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", keys: "ready" });
    await openPage("popup", answer);
    await open("settings", "account:bitwarden-1");
    expect(text()).toContain(words("popup_touch_id_unlock_first"));
    expect(field(words("popup_touch_id_unlock")).disabled).toBe(true);
    world.bitwarden = "unlocked";
    await openPage("popup", answer);
    await open("account:bitwarden-1");
    field(words("popup_touch_id_unlock")).click();
    await settle();
    expect(world.touchId).toBe(true);
    field(words("popup_touch_id_unlock")).click();
    await settle();
    expect(world.touchId).toBe(false);
  });

  it("Touch ID cancelled as it's turned on stays off, saying so", async () => {
    const { answer } = bitwardenBackground({
      apple: "unlocked",
      bitwarden: "unlocked",
      keys: "ready",
      cancelTouchId: true,
    });
    await openPage("popup", answer);
    await open("account:bitwarden-1");
    const toggle = field(words("popup_touch_id_unlock"));
    expect(toggle.disabled).toBe(false);
    toggle.click();
    await settle();
    expect(text()).toContain("Touch ID was cancelled.");
    // said on the page it happened on
    expect(document.querySelector("section.page .error")?.textContent).toBe("Touch ID was cancelled.");
    expect(field(words("popup_touch_id_unlock")).checked).toBe(false);
  });
});

describe("the popup's settings", () => {
  it("minimal mode hides the browser-list options meanwhile, and is saved", async () => {
    const { world, answer } = appleBackground({ state: "unlocked" });
    await openPage("popup", answer);
    await open("settings", "browser");
    expect(field(words("popup_passkeys_addresses")).checked).toBe(true);
    await back();
    const minimal = [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((radio) =>
      radio.closest("label")?.textContent?.includes(words("mode_minimal")),
    );
    if (!minimal) throw new Error(`no minimal mode in: ${text()}`);
    minimal.click();
    await settle();
    expect(world.settings.minimalMode).toBe(true);
    await open("browser");
    expect(() => field(words("popup_passkeys_addresses"))).toThrow();
    expect(field(words("bp_turn_off_manager"))).toBeTruthy();
  });

  it("one switch hides both of the browser's lists, half on while an older choice has them differ", async () => {
    const { world, answer } = appleBackground({ state: "unlocked", settings: { hideAddressList: false } });
    await openPage("popup", answer);
    await open("settings", "browser");
    const lists = field(words("popup_passkeys_addresses"));
    expect(lists.indeterminate).toBe(true);
    lists.click();
    await settle();
    expect(world.settings).toMatchObject({ hidePasskeyList: true, hideAddressList: true });
    lists.click();
    await settle();
    expect(world.settings).toMatchObject({ hidePasskeyList: false, hideAddressList: false });
  });

  it("a page goes back to the one under it, and home follows what changed", async () => {
    const { answer } = appleBackground({ state: "unlocked" });
    const page = await openPage("popup", answer);
    await open("settings", "suggest");
    expect(openPages()).toEqual([words("popup_settings"), words("popup_what_to_suggest")]);
    const asked = () => page.requests.filter((r) => r.type === "list-logins").length;
    const before = asked();
    field(words("popup_codes")).click();
    await settle();
    expect(asked()).toBe(before);
    await back();
    expect(openPages()).toEqual([words("popup_settings")]);
    await back();
    expect(openPages()).toEqual([]);
    expect(asked()).toBe(before + 1);
  });

  it("turns the browser's own password manager off and on, unless the user says no to the browser", async () => {
    const { answer } = appleBackground({ state: "unlocked" });
    await openPage("popup", answer);
    await open("settings", "browser");
    const toggle = () => field(words("bp_turn_off_manager"));
    browserManager.allow = false;
    toggle().click();
    await settle();
    expect(toggle().checked).toBe(false);
    browserManager.allow = true;
    toggle().click();
    await settle();
    expect(browserManager.on).toBe(false);
    // opened again, it shows what the browser says
    await openPage("popup", answer);
    await open("settings", "browser");
    expect(toggle().checked).toBe(true);
    toggle().click();
    await settle();
    expect(browserManager).toMatchObject({ on: true, permission: false });
  });
});

describe("the popup's site", () => {
  const listed = (request: { type: string }) =>
    request.type === "list-logins" ? { hostname: "example.com", logins: [] } : undefined;

  it("is the active tab's", async () => {
    const { answer } = appleBackground({ state: "unlocked", more: listed });
    const page = await openPage("popup", answer);
    expect(document.querySelector("h1")?.textContent).toBe("example.com");
    expect(page.requests.map((r) => r.type)).toContain("list-logins");
  });

  it("is none while the active tab's page is hidden behind another the browser shows (Ardia's WebKit)", async () => {
    const { answer } = appleBackground({ state: "unlocked", more: listed });
    const page = await openPage("popup", answer, { tabVisibility: "hidden" });
    expect(document.querySelector("h1")?.textContent).not.toBe("example.com");
    expect(text()).toContain(words("popup_open_website"));
    expect(page.requests.map((r) => r.type)).not.toContain("list-logins");
  });
});

describe("the popup's search", () => {
  const searchbox = () => document.querySelector<HTMLInputElement>("input.search") as HTMLInputElement;
  const search = async (query: string) => {
    typeInto(searchbox(), query);
    await settle();
  };
  const bank = { ref: "apple:bank", account: "apple", username: "12345678", site: "my-bank.test" };

  it("finds logins of other sites to copy, and offers Apple's own app for part of a name", async () => {
    const { answer } = appleBackground({
      state: "unlocked",
      more: (request) => {
        if (request.type === "list-logins") return { logins: [] };
        if (request.type === "search-logins") return { logins: request.query === "my-bank.test" ? [bank] : [] };
        if (request.type === "open-passwords-app") return null;
        return undefined;
      },
    });
    // the popup's own tab: not a site, so results are to copy, not fill
    const page = await openPage("popup", answer, { tabUrl: "chrome-extension://test-extension/popup.html" });
    await search("my-bank.test");
    expect(text()).toContain(words("popup_other_sites"));
    const row = document.querySelector(".found-item") as HTMLElement;
    expect(row.textContent).toContain("my-bank.test");
    expect(row.querySelector<HTMLButtonElement>("button.login")?.disabled).toBe(true);
    expect(
      row.querySelector(`[aria-label="${words("copy_password")}"], [title="${words("copy_password")}"]`),
    ).toBeTruthy();
    expect(text()).not.toContain(words("open_passwords_app"));

    await search("my-bank");
    expect(text()).toContain(words("popup_no_matching"));
    button(words("open_passwords_app")).click();
    await settle();
    expect(page.requests).toContainEqual({ type: "open-passwords-app", account: "apple", plain: true });

    // cleared: the page's logins again
    await search("");
    expect(document.querySelector<HTMLElement>(".results")?.hidden).toBe(true);
    expect(text()).toContain(words("popup_open_website"));
  });
});

describe("a bank's sign-in in a service's window on the page (docs/bank-connections.md)", () => {
  const login = { ref: "apple:paypal", account: "apple", username: "me@paypal.test", site: "paypal.com" };
  const view = { service: "Plaid", bank: "PayPal", website: "www.paypal.com", frameId: 5 };
  const background = (logins: (typeof login)[], result = "filled") =>
    appleBackground({
      state: "unlocked",
      more: (request) => {
        if (request.type === "list-logins") return { hostname: "app.useorigin.com", logins: [] };
        if (request.type === "bank-connections") return [{ ...view, logins }];
        if (request.type === "fill-bank-connection") return { result };
        return undefined;
      },
    });
  const heading = words("popup_bank_in_service", { bank: "PayPal", service: "Plaid" });

  it("lists the bank's logins above the page's own, and fills the service's frame", async () => {
    const page = await openPage("popup", background([login]).answer);
    const headings = [...document.querySelectorAll(".site-logins h3")].map((h) => h.textContent);
    expect(headings.slice(0, 2)).toEqual([heading, words("popup_this_site")]);
    const row = document.querySelector<HTMLButtonElement>(".bank button.login");
    expect(row?.textContent).toContain("me@paypal.test");
    expect(row?.textContent).toContain("paypal.com");
    row?.click();
    await settle();
    const asked = page.requests.find((r) => r.type === "fill-bank-connection");
    expect(asked).toMatchObject({ frameId: 5, ref: "apple:paypal" });
  });

  it("says so when the window moved on before the fill", async () => {
    await openPage("popup", background([login], "origin-mismatch").answer);
    document.querySelector<HTMLButtonElement>(".bank button.login")?.click();
    await settle();
    expect(text()).toContain(words("page_changed"));
  });

  it("says when no login is saved for the bank", async () => {
    await openPage("popup", background([]).answer);
    expect(text()).toContain(heading);
    expect(text()).toContain(words("popup_no_bank_login", { bank: "PayPal" }));
  });

  it("isn't there on any other page", async () => {
    const { answer } = appleBackground({ state: "unlocked" });
    await openPage("popup", answer);
    expect(document.querySelector(".bank")).toBeNull();
  });
});

describe("the popup's Hide My Email setting", () => {
  const popupWith = (hideMyEmail: boolean, signedOut: () => boolean) =>
    appleBackground({
      state: "unlocked",
      settings: { hideMyEmail },
      more: (request) =>
        request.type === "icloud-signed-out" ? signedOut() : request.type === "open-icloud" ? null : undefined,
    }).answer;
  const link = () =>
    [...document.querySelectorAll<HTMLElement>("button.under-row")].filter(
      (element) => !element.hidden && element.textContent === words("popup_icloud_sign_in"),
    );

  it("offers to sign in to iCloud while it's on and the browser is signed out", async () => {
    const page = await openPage(
      "popup",
      popupWith(true, () => true),
    );
    await open("settings", "suggest");
    expect(link().map((element) => element.textContent)).toEqual([words("popup_icloud_sign_in")]);
    link()[0]?.click();
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("open-icloud");
  });

  it("offers nothing while signed in, and doesn't even ask iCloud while it's off", async () => {
    await openPage(
      "popup",
      popupWith(true, () => false),
    );
    await open("settings", "suggest");
    expect(link()).toEqual([]);
    const off = await openPage(
      "popup",
      popupWith(false, () => true),
    );
    await open("settings", "suggest");
    expect(link()).toEqual([]);
    expect(off.requests.map((r) => r.type)).not.toContain("icloud-signed-out");
  });
});
