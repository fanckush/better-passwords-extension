// Adding a site's verification code (docs/adding-codes.md), as the menu and the popup show it, run
// as they are against a fake background. Which rows there are for which logins is
// test/unit/code-setups.test.ts's; the real QR codes and the fills are the e2e tests'.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeSetupView, CodeTarget, OneTimeCodesResult } from "../../src/messages.ts";
import { words } from "../support/messages.ts";
import {
  bitwardenBackground,
  button,
  choose,
  closePage,
  field,
  menuHash,
  type OpenedPage,
  openPage,
  option,
  settle,
  text,
  typeInto,
} from "../support/page.ts";

afterEach(closePage);

const APPLE = "Apple Passwords";
const setup = (...targets: CodeTarget[]): CodeSetupView => ({ id: "s1", issuer: "Acme", username: "alice", targets });
const login = (kind: "add" | "replace" | "has-code" | "added" | "reprompt", account = "bitwarden-1"): CodeTarget => ({
  kind,
  account,
  ref: `${account}:alice`,
  username: "alice",
});

type World = {
  codes: OneTimeCodesResult;
  /** How filling the digits goes. */
  fill?: string;
  /** Adding fails, saying this. */
  error?: string;
  /** What's listed once something was done. */
  after?: OneTimeCodesResult;
  apple?: "locked" | "unlocked";
  bitwarden?: "locked" | "unlocked";
  settings?: { oneTimeCodes: boolean };
};

function background(world: World) {
  return bitwardenBackground({
    apple: world.apple ?? "unlocked",
    bitwarden: world.bitwarden ?? "unlocked",
    ...(world.settings ? { settings: world.settings } : {}),
    more: (request) => {
      const done = (value: unknown) => {
        if (world.error) throw new Error(world.error);
        if (world.after) world.codes = world.after;
        return value;
      };
      switch (request.type) {
        case "list-logins":
          return { hostname: "example.com", logins: [] };
        case "list-one-time-codes":
          return { hostname: "example.com", ...world.codes };
        case "find-code-setups":
          return { unreadable: false };
        case "add-code":
          return done({ result: world.fill ?? "filled" });
        case "fill-added-code":
          return { result: world.fill ?? "filled" };
        case "add-code-in-app":
          return done(null);
        case "copy-setup-key":
          return done({ key: "JBSWY3DPEHPK3PXP" });
        case "give-code-setup":
          return request.text === "JBSWY3DPEHPK3PXP" ? done(true) : false;
      }
      return undefined;
    },
  }).answer;
}

const PAGES = {
  menu: {
    open: (world: World) =>
      openPage("menu", background(world), { search: menuHash({ kind: "one-time-code", mode: "codes" }) }),
    pick: (name: string) => choose(option(name)),
  },
  popup: {
    open: (world: World) => openPage("popup", background(world)),
    pick: (name: string) => {
      const found = [...document.querySelectorAll("button")].find((el) => el.textContent?.includes(name));
      if (!found) throw new Error(`no button "${name}" in: ${text()}`);
      found.click();
    },
  },
};

const sent = (page: OpenedPage, type: string) => page.requests.filter((request) => request.type === type);

describe.each(["menu", "popup"] as const)("a setup in the %s", (name) => {
  const { open, pick } = PAGES[name];

  it("is added to the login chosen, and closes nothing that failed", async () => {
    const page = await open({ codes: { codes: [], setups: [setup(login("add"))] }, error: "The server is down." });
    expect(text()).toContain("alice");
    pick(words("code_add"));
    await settle();
    expect(sent(page, "add-code")).toEqual([
      expect.objectContaining({ setup: "s1", account: "bitwarden-1", ref: "bitwarden-1:alice" }),
    ]);
    expect(text()).toContain("The server is down.");
    expect(page.closed()).toBe(false);
  });

  it("replaces a code only after asking, and Cancel goes back", async () => {
    const page = await open({ codes: { codes: [], setups: [setup(login("replace"))] } });
    pick(words("code_replace"));
    await settle();
    expect(text()).toContain(words("code_replace_ask", { username: "alice" }));
    pick(words("cancel"));
    await settle();
    expect(text()).not.toContain(words("code_replace_ask", { username: "alice" }));
    expect(sent(page, "add-code")).toEqual([]);
    pick(words("code_replace"));
    await settle();
    pick(words("code_replace_confirm"));
    await settle();
    expect(sent(page, "add-code")).toEqual([expect.objectContaining({ ref: "bitwarden-1:alice", replace: true })]);
  });

  it("handed to Apple Passwords, asks whether it was added before filling anything", async () => {
    const page = await open({
      codes: { codes: [], setups: [setup(login("add", "apple"))] },
      after: { codes: [], setups: [setup({ kind: "handed-over", account: "apple" })] },
    });
    pick(words("code_add_in", { account: APPLE }));
    await settle();
    expect(sent(page, "add-code-in-app")).toEqual([expect.objectContaining({ ref: "apple:alice" })]);
    expect(sent(page, "fill-added-code")).toEqual([]);
    expect(text()).toContain(words("code_added_in", { account: APPLE }));
    expect(text()).toContain(words("code_open_again", { account: APPLE }));
    pick(words("code_fill"));
    await settle();
    expect(sent(page, "fill-added-code")).toHaveLength(1);
  });

  it("unlocks a locked account to add to it", async () => {
    const page = await open({
      codes: { codes: [], setups: [setup({ kind: "unlock", account: "bitwarden-1" })] },
      bitwarden: "locked",
    });
    pick(words("code_unlock_to_add", { account: "Bitwarden" }));
    await settle();
    // the menu never takes a master password itself: it opens the popup for it
    if (name === "menu")
      expect(sent(page, "open-unlock")).toEqual([expect.objectContaining({ account: "bitwarden-1" })]);
    else expect(document.querySelector("input[type=password]")).not.toBeNull();
    expect(sent(page, "add-code")).toEqual([]);
  });

  it("never lists a login that has it already, but the saved code first", async () => {
    await open({
      codes: {
        codes: [{ id: "c1", username: "alice", domain: "example.com" }],
        setups: [setup(login("added"), login("add", "apple"))],
      },
    });
    // the popup leaves out the site the page is on
    const saved = text().indexOf(name === "menu" ? "alice · example.com" : `${words("verification_code")}alice`);
    expect(saved).toBeGreaterThan(-1);
    expect(text().indexOf(words("code_add_in", { account: APPLE }))).toBeGreaterThan(saved);
  });

  it("shows names from the page as text", async () => {
    const evil = { ...login("add"), username: "<img src=x>" } as CodeTarget;
    await open({ codes: { codes: [], setups: [setup(evil)] } });
    expect(text()).toContain("<img src=x>");
    expect(document.querySelector("img[src=x]")).toBeNull();
  });

  it("offers to unlock again for a code Apple Passwords doesn't list yet, and locks only then", async () => {
    const page = await open({ codes: { codes: [], unlockAgain: "apple" } });
    expect(sent(page, "lock")).toEqual([]);
    pick(words("code_unlock_again"));
    await settle();
    expect(sent(page, "lock")).toEqual([expect.objectContaining({ account: "apple" })]);
    expect(sent(page, "request-code").length).toBeGreaterThan(0);
  });
});

describe("the popup's own ways to a setup", () => {
  const open = (world: World) => PAGES.popup.open(world);

  it("takes a pasted key, hidden like a password, and says when it isn't one", async () => {
    const page = await open({ codes: { codes: [] }, after: { codes: [], setups: [setup(login("add"))] } });
    button(words("code_add_link")).click();
    await settle();
    const key = field(words("code_setup_key"));
    expect(key.type).toBe("password");
    typeInto(key, "nope");
    button(words("continue")).click();
    await settle();
    const error = document.querySelector<HTMLElement>(".paste-key .error");
    expect(error?.hidden).toBe(false);
    typeInto(key, "JBSWY3DPEHPK3PXP");
    button(words("continue")).click();
    await settle();
    expect(text()).toContain(words("code_add"));
    expect(text()).toContain("alice");
    // the page isn't read again over what the user pasted
    expect(sent(page, "find-code-setups")).toHaveLength(1);
  });

  it("goes back from pasting", async () => {
    await open({ codes: { codes: [] } });
    button(words("code_add_link")).click();
    await settle();
    button(words("back")).click();
    await settle();
    expect(button(words("code_add_link"))).toBeTruthy();
  });

  it("says when the page has no field for the code", async () => {
    const page = await open({
      codes: { codes: [], setups: [setup({ kind: "handed-over", account: "apple" })] },
      fill: "no-fields",
    });
    PAGES.popup.pick(words("code_fill"));
    await settle();
    expect(text()).toContain(words("code_no_field"));
    expect(page.closed()).toBe(false);
  });

  it("copies the key for an account that takes it no other way", async () => {
    const write = vi.fn(async () => {});
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(write);
    const page = await open({ codes: { codes: [], setups: [setup({ kind: "copy", account: "bitwarden-1" })] } });
    PAGES.popup.pick(words("code_copy_key"));
    await settle();
    expect(write).toHaveBeenCalledWith("JBSWY3DPEHPK3PXP");
    // so it's cleared from the clipboard later
    expect(sent(page, "copied")).toHaveLength(1);
  });

  it("has none of it with verification codes turned off", async () => {
    const page = await open({
      codes: { codes: [], setups: [setup(login("add"))] },
      settings: { oneTimeCodes: false },
    });
    expect(text()).not.toContain(words("code_add"));
    expect(text()).not.toContain(words("code_add_link"));
    expect(sent(page, "find-code-setups")).toEqual([]);
  });
});
