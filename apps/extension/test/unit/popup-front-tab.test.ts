import { describe, expect, it } from "vitest";
import { type ActiveTab, frontTabId } from "../../src/popup/front-tab.ts";

const deps = (tab: ActiveTab | undefined, visibility: DocumentVisibilityState | undefined) => ({
  activeTab: async () => tab,
  visibility: async () => visibility,
});

describe("the tab the popup is for", () => {
  it("is the active tab while its page is on screen", async () => {
    expect(await frontTabId(deps({ id: 7 }, "visible"))).toBe(7);
  });

  it("is none while the active tab's page is hidden, as behind Ardia's WebKit tabs", async () => {
    expect(await frontTabId(deps({ id: 7 }, "hidden"))).toBeUndefined();
  });

  it("is none while the active tab is discarded", async () => {
    expect(await frontTabId(deps({ id: 7, discarded: true }, undefined))).toBeUndefined();
  });

  it("keeps a tab whose page can't be read", async () => {
    expect(await frontTabId(deps({ id: 7 }, undefined))).toBe(7);
  });

  it("is none without an active tab", async () => {
    expect(await frontTabId(deps(undefined, "visible"))).toBeUndefined();
    expect(await frontTabId(deps({}, "visible"))).toBeUndefined();
  });
});
