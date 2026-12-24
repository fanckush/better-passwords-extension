// The settings tab, run as it is against a fake background (see support/page.ts).

import { afterEach, describe, expect, it } from "vitest";
import { words } from "../support/messages.ts";
import {
  appleBackground,
  bitwardenBackground,
  button,
  closePage,
  field,
  openPage,
  settle,
  typeInto,
} from "../support/page.ts";

afterEach(() => {
  closePage();
  location.hash = "";
});

const shown = () =>
  [...document.querySelectorAll<HTMLElement>(".pages > section")].filter((s) => !s.hidden).map((s) => s.ariaLabel);
const nav = async (id: string) => {
  document.querySelector<HTMLElement>(`nav a[data-page="${id}"]`)?.click();
  // happy-dom follows no links by itself, nor says the address changed
  location.hash = `#${encodeURIComponent(id)}`;
  dispatchEvent(new Event("hashchange"));
  await settle();
};
const search = (query: string) => typeInto(field(words("settings_search")), query);
const flip = async (name: string) => {
  field(name).click();
  await settle();
};

describe("the settings tab", () => {
  it("is opened from the popup's settings, which closes", async () => {
    const { answer } = appleBackground({ state: "unlocked" });
    const page = await openPage("popup", answer);
    document.querySelector<HTMLElement>('[data-opens="settings"], .dock-button:last-child')?.click();
    await settle();
    button(words("settings_open_tab")).click();
    await settle();
    expect(page.opened).toEqual(["chrome-extension://test-extension/options.html"]);
    expect(page.closed()).toBe(true);
  });

  it("shows one page at a time, and saves what's flipped", async () => {
    const { world, answer } = appleBackground({ state: "unlocked" });
    await openPage("options", answer);
    expect(shown()).toEqual([words("settings_autofill")]);
    await nav("security");
    expect(shown()).toEqual([words("settings_security")]);
    await nav("autofill");
    const before = world.settings.oneTimeCodes;
    await flip(words("popup_codes"));
    expect(world.settings.oneTimeCodes).toBe(!before);
  });

  it("finds a setting on any page, and says when there's none", async () => {
    const { answer } = bitwardenBackground({ apple: "unlocked", bitwarden: "unlocked" });
    await openPage("options", answer);
    search(words("popup_codes"));
    expect(shown()).toEqual([words("settings_autofill")]);
    search(words("mode_minimal"));
    expect(shown()).toEqual([words("settings_autofill")]);
    search("bitwarden");
    expect(shown()).toEqual([words("settings_saving"), words("popup_accounts"), words("settings_security")]);
    search("zzzz");
    expect(shown()).toEqual([]);
    expect(document.querySelector(".none")?.textContent).toBe(words("settings_none"));
  });

  it("lists no page with nothing to set: where to save, with one account", async () => {
    const listed = () => [...document.querySelectorAll<HTMLElement>("nav a")].map((a) => a.dataset.page);
    const { answer } = appleBackground({ state: "unlocked" });
    await openPage("options", answer);
    expect(listed()).not.toContain("saving");
    closePage();
    await openPage("options", bitwardenBackground({ apple: "unlocked", bitwarden: "unlocked" }).answer);
    expect(listed()).toContain("saving");
  });

  it("follows a change on one page in the others: minimal mode takes the browser's lists away", async () => {
    const { answer } = appleBackground({ state: "unlocked" });
    await openPage("options", answer);
    const lists = () => document.querySelector('[data-control="lists"]');
    expect(lists()).not.toBeNull();
    [...document.querySelectorAll<HTMLElement>(".mode-choice input")].at(-1)?.click();
    await settle();
    expect(lists()).toBeNull();
  });

  it("locks an account and stays open, and unlocks it in the popup", async () => {
    const { world, answer } = bitwardenBackground({ apple: "unlocked", bitwarden: "unlocked" });
    const page = await openPage("options", answer);
    await nav("accounts");
    const act = async (name: string) => {
      const act = document.querySelector<HTMLElement>('[data-control="act:bitwarden-1"]');
      expect(act?.textContent).toBe(name);
      act?.click();
      await settle();
    };
    await act(words("lock"));
    expect(world.bitwarden).toBe("locked");
    expect(world.apple).toBe("unlocked");
    expect(page.closed()).toBe(false);
    await act(words("unlock"));
    expect(page.requests).toContainEqual({ type: "open-unlock", account: "bitwarden-1" });
  });

  it("puts a switch back and says why when it can't be saved", async () => {
    const { answer } = appleBackground({
      state: "unlocked",
      more: (request) => {
        if (request.type === "set-settings") throw new Error("Storage is full.");
      },
    });
    await openPage("options", answer);
    await nav("autofill");
    const before = field(words("popup_codes")).checked;
    await flip(words("popup_codes"));
    expect(field(words("popup_codes")).checked).toBe(before);
    expect(document.querySelector("[role=alert]")?.textContent).toBe("Storage is full.");
  });
});
