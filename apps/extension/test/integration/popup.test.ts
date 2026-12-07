// The toolbar popup, run as it is against a fake background (see support/page.ts).

import { afterEach, describe, expect, it } from "vitest";
import { words } from "../support/messages.ts";
import {
  appleBackground,
  button,
  closePage,
  field,
  openPage,
  PAIRING_CODE,
  settle,
  text,
  typeInto,
} from "../support/page.ts";

afterEach(closePage);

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
    button(words("lock")).click();
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("lock");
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
    expect(button(words("report_github")).getAttribute("href")).toMatch(/^https:\/\/github\.com\//);
    await typeCode();
    expect(button(words("report_email")).getAttribute("href")).toMatch(/^mailto:/);
  });

  it("says how to finish setting up the companion app, and still takes the code", async () => {
    const { answer } = appleBackground({ status: { companion: "needs-setup" } });
    await openPage("popup", answer);
    expect(text()).toContain(words("menu_enter_code", { computer: "Mac" }));
    expect(text()).toContain("finish setting up the companion app");
    await typeCode();
    expect(button(words("finish_setting_up"))).toBeTruthy();
  });
});

describe("the popup with Touch ID", () => {
  const touchId = { unlock: { kind: "pairing-code" as const, digits: 6, touchId: true } };

  function withTouchId(cancelled = false) {
    return appleBackground({
      status: { companion: "ready" },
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
    const toggle = field(words("popup_touch_id_unlock"));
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

describe("the popup around setup", () => {
  it("asks which password manager before anything is set up", async () => {
    const { answer } = appleBackground({ state: "needs-setup" });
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
