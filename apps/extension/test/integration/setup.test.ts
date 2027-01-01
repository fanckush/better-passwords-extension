// The setup page, run as it is against a fake background (see support/page.ts).

import { afterEach, describe, expect, it } from "vitest";
import { words } from "../support/messages.ts";
import {
  appleBackground,
  appleView,
  bitwardenBackground,
  browserManager,
  button,
  closePage,
  field,
  MASTER_PASSWORD,
  openPage,
  settle,
  text,
  typeInto,
} from "../support/page.ts";

afterEach(closePage);

const heading = () => document.querySelector("h1")?.textContent;
const picker = () => text().includes(words("which_password_manager"));

async function click(name: string) {
  button(name).click();
  await settle();
}

async function signIn(email = "alice@example.com", password = MASTER_PASSWORD) {
  typeInto(field(words("bw_email")), email);
  typeInto(field(words("master_password")), password);
  field(words("master_password")).form?.requestSubmit();
  await settle();
}

describe("the setup page's welcome", () => {
  it("goes back to choosing a password manager the same way from each", async () => {
    const { answer } = bitwardenBackground({ apple: "needs-setup", bitwarden: "none" });
    await openPage("setup", answer);
    for (const name of [words("apple_passwords"), "Bitwarden"]) {
      expect(picker()).toBe(true);
      await click(name);
      expect(picker()).toBe(false);
      await click(words("back"));
    }
    expect(picker()).toBe(true);
  });

  it("goes back from a two-step code to the sign-in form, as filled in, then to the choice", async () => {
    const { answer } = bitwardenBackground({ apple: "needs-setup", bitwarden: "none", twoStep: true });
    await openPage("setup", answer);
    await click("Bitwarden");
    await signIn();
    expect(field(words("verification_code_field"))).toBeTruthy();
    await click(words("back"));
    expect(field(words("bw_email")).value).toBe("alice@example.com");
    await click(words("back"));
    expect(picker()).toBe(true);
  });

  it("follows Apple's setup along until unlocked, then asks how suggestions appear", async () => {
    const { world, answer } = appleBackground({ state: "needs-setup" });
    const page = await openPage("setup", answer);
    expect(heading()).toBe(words("welcome"));
    // the setup script ran meanwhile
    world.state = "locked";
    await settle();
    expect(heading()).toBe(words("setup_connected"));
    // nothing starts by itself: the code is asked for in the popup, by the button
    expect(page.requests.map((r) => r.type)).not.toContain("open-unlock");
    await click(words("setup_unlock_now"));
    expect(page.requests).toContainEqual({ type: "open-unlock", account: "apple", only: true });
    world.state = "unlocked";
    await settle();
    expect(heading()).toBe(words("setup_modes_title"));
    expect(text()).toContain("Apple Passwords is ready.");
    const minimal = [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((radio) =>
      radio.closest("label")?.textContent?.includes(words("mode_minimal")),
    );
    minimal?.click();
    await settle();
    expect(world.settings.minimalMode).toBe(true);
    await click(words("continue"));
    // then the browser's own password manager, which can stay as it is
    expect(heading()).toBe(words("bp_title"));
    await click(words("not_now"));
    expect(browserManager.on).toBe(true);
    expect(heading()).toBe(words("setup_password_managers"));
    expect(text()).toContain(words("setup_ready_click_icon", { account: words("apple_passwords") }));
  });
});

describe("the setup page while Apple's helper is slow to start", () => {
  it("waits, saying so, and then shows how it went", async () => {
    let answered = false;
    let finish = () => {};
    const { answer } = appleBackground();
    await openPage("setup", (request) => {
      const reply = () => ({
        accounts: [appleView(answered ? "locked" : "offline", answered ? {} : { connecting: true })],
      });
      if (request.type === "get-status") return reply();
      if (request.type !== "retry-connection") return answer(request);
      return new Promise((resolve) => {
        finish = () => {
          answered = true;
          resolve(reply());
        };
      });
    });
    expect(text()).toContain(words("sb_connecting"));
    expect(text()).not.toContain(words("setup_connected"));
    finish();
    await settle();
    expect(heading()).toBe(words("setup_connected"));
  });
});

describe("turning off the browser's own password manager", () => {
  /** Sets Apple Passwords up, up to the step after how suggestions appear. */
  async function setUpApple() {
    const { answer } = appleBackground({ state: "locked", touchId: true });
    const page = await openPage("setup", answer);
    await click(words("unlock_with_touch_id"));
    await click(words("continue"));
    return page;
  }

  it("is offered in the first setup, and carries on to the list once it's off", async () => {
    await setUpApple();
    await click(words("bp_turn_off"));
    expect(browserManager.on).toBe(false);
    expect(heading()).toBe(words("bp_off"));
    await click(words("continue"));
    expect(heading()).toBe(words("setup_password_managers"));
  });

  it("isn't offered when it's off already", async () => {
    Object.assign(browserManager, { on: false, permission: true });
    await setUpApple();
    expect(heading()).toBe(words("setup_password_managers"));
  });

  it("can be tried again after saying no to the browser's question", async () => {
    browserManager.allow = false;
    await setUpApple();
    await click(words("bp_turn_off"));
    expect(heading()).toBe(words("bp_title"));
    browserManager.allow = true;
    await click(words("bp_turn_off"));
    expect(heading()).toBe(words("bp_off"));
  });

  it("says so when the browser won't let us, and carries on", async () => {
    browserManager.locked = true;
    await setUpApple();
    await click(words("bp_turn_off"));
    expect(text()).toContain(words("bp_refused"));
    await click(words("continue"));
    expect(heading()).toBe(words("setup_password_managers"));
  });

  it("opened from the inline menu, is all there is: Done closes the tab", async () => {
    const { answer } = appleBackground({ state: "unlocked" });
    const page = await openPage("setup", answer, { search: "#browser-passwords" });
    await click(words("bp_turn_off"));
    expect(page.closed()).toBe(false);
    await click(words("done"));
    expect(page.closed()).toBe(true);
  });
});

describe("Apple's setup with the companion app's Touch ID", () => {
  it("unlocks after Touch ID, with nothing to type", async () => {
    const { answer } = appleBackground({ state: "locked", touchId: true });
    await openPage("setup", answer);
    await click(words("unlock_with_touch_id"));
    expect(heading()).toBe(words("setup_modes_title"));
  });

  it("cancelled, turns the button to typing the code", async () => {
    const { answer } = appleBackground({ state: "locked", touchId: true, cancelTouchId: true });
    const page = await openPage("setup", answer);
    await click(words("unlock_with_touch_id"));
    expect(heading()).toBe(words("setup_connected"));
    expect(text()).toContain("Touch ID was cancelled.");
    await click(words("setup_type_code"));
    expect(page.requests).toContainEqual(expect.objectContaining({ type: "open-unlock", only: true }));
  });
});

describe("signing in to Bitwarden on the setup page", () => {
  it("without the Mac app, promises neither Touch ID nor picks for them; Back goes to the choice", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", bitwarden: "none" });
    await openPage("setup", answer, { search: "#bitwarden" });
    await signIn();
    expect(heading()).toBe(words("bw_unlock_title"));
    // whether this Mac has Touch ID isn't known yet
    expect(text()).not.toContain(words("recommended"));
    expect(field(words("bw_unlock_either")).checked).toBe(false);
    field(words("bw_unlock_either")).click();
    await click(words("continue"));
    // no app yet: why it's needed, and where to get it
    expect(heading()).toBe(words("bw_get_app"));
    expect(button(words("download_mac_app")).getAttribute("href")).toMatch(/download\/mac/);
    await click(words("back"));
    expect(heading()).toBe(words("bw_unlock_title"));
    await click(words("continue"));
    await click(words("bw_use_password_instead"));
    expect(heading()).toBe(words("setup_modes_title"));
    expect(world.touchId).toBe(false);
  });

  it("turns Touch ID on right there with the app ready", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", bitwarden: "none", keys: "ready" });
    await openPage("setup", answer, { search: "#bitwarden" });
    await signIn();
    await click(words("continue"));
    expect(world.touchId).toBe(true);
    expect(heading()).toBe(words("setup_modes_title"));
  });

  it("on a Mac without Touch ID, offers the Mac's password with what it means, not picked", async () => {
    const { world, answer } = bitwardenBackground({
      apple: "needs-setup",
      bitwarden: "none",
      keys: "ready",
      check: "password",
    });
    await openPage("setup", answer, { search: "#bitwarden" });
    await signIn();
    expect(text()).not.toContain("Touch ID");
    expect(text()).toContain(words("mac_password_warning"));
    const mac = field(words("bw_unlock_mac_password"));
    expect(mac.checked).toBe(false);
    mac.click();
    await click(words("continue"));
    expect(world.macPassword).toBe(true);
  });

  it("once the app turns out to be on a Mac without Touch ID, asks about its password first", async () => {
    const { world, answer } = bitwardenBackground({ apple: "needs-setup", bitwarden: "none" });
    await openPage("setup", answer, { search: "#bitwarden" });
    await signIn();
    field(words("bw_unlock_either")).click();
    world.keys = "ready";
    world.check = "password";
    await click(words("continue"));
    expect(heading()).toBe(words("bw_allow_mac_password"));
    expect(text()).toContain(words("mac_password_warning"));
    expect(world.macPassword).toBe(false);
    await click(words("bw_allow_mac_password"));
    expect(world.macPassword).toBe(true);
  });

  it("refuses a wrong master password, saying so", async () => {
    const { answer } = bitwardenBackground({ apple: "needs-setup", bitwarden: "none" });
    await openPage("setup", answer, { search: "#bitwarden" });
    await signIn("alice@example.com", "not it");
    expect(text()).toContain(words("error_wrong_master_password"));
  });
});

describe("the setup page's list", () => {
  it("removes an account only once confirmed: Cancel, Escape or a click elsewhere backs out", async () => {
    const { world, answer } = bitwardenBackground({ apple: "locked", bitwarden: "locked" });
    await openPage("setup", answer, { search: "#accounts" });
    const remove = () => button(words("setup_remove_account", { account: "Bitwarden alice@example.com" }));
    const backOuts = [
      () => button(words("cancel")).click(),
      () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
      () => document.querySelector("h1")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    ];
    for (const backOut of backOuts) {
      remove().click();
      expect(text()).toContain(words("setup_passwords_stay"));
      backOut();
      await settle();
      expect(text()).not.toContain(words("setup_passwords_stay"));
      expect(remove()).toBeTruthy();
    }
    remove().click();
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("button.danger")][0];
    confirm?.click();
    await settle();
    expect(world.bitwarden).toBe("none");
    expect(text()).not.toContain("alice@example.com");
  });

  it("says when an account is signed out, and signs in to it again", async () => {
    const { answer } = bitwardenBackground({ apple: "locked", bitwarden: "needs-setup" });
    await openPage("setup", answer, { search: "#accounts" });
    expect(text()).toContain(`${words("signed_out")} · alice@example.com`);
    await click(words("sign_in"));
    expect(field(words("bw_email")).value).toBe("alice@example.com");
  });
});
