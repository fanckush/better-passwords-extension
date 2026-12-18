import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  browserPasswordsOff,
  fillsWhenOff,
  savedPasswordsPage,
  turnOffBrowserPasswords,
  turnOnBrowserPasswords,
} from "../../src/browser-passwords.ts";

/** The browser's switch, its permission and what the user answers. `locked`: not ours to change. */
let world: { on: boolean; permission: boolean; allow: boolean; locked: boolean };

beforeEach(() => {
  world = { on: true, permission: false, allow: true, locked: false };
  vi.stubGlobal("browser", {
    runtime: { sendMessage: async () => ({ ok: true, value: null }) },
    permissions: {
      contains: async () => world.permission,
      request: async () => {
        world.permission ||= world.allow;
        return world.permission;
      },
      remove: async () => {
        world.permission = false;
        return true;
      },
    },
    privacy: {
      services: {
        passwordSavingEnabled: {
          get: async () => ({ value: world.on }),
          set: async ({ value }: { value: boolean }) => {
            if (world.locked) throw new Error("not controllable");
            world.on = value;
          },
          clear: async () => {
            world.on = true;
          },
        },
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the browser's own password manager", () => {
  it("goes off once the user allows it, and comes back on without keeping the permission", async () => {
    expect(await browserPasswordsOff()).toBe(false);
    expect(await turnOffBrowserPasswords()).toBe("off");
    expect(await browserPasswordsOff()).toBe(true);
    await turnOnBrowserPasswords();
    expect(world).toMatchObject({ on: true, permission: false });
  });

  it("stays on when the user says no to the browser's question", async () => {
    world.allow = false;
    expect(await turnOffBrowserPasswords()).toBe("declined");
    expect(world.on).toBe(true);
  });

  it("says so when the browser won't let us, and gives the permission back", async () => {
    world.locked = true;
    expect(await turnOffBrowserPasswords()).toBe("refused");
    expect(world).toMatchObject({ on: true, permission: false });
  });

  it("is refused in a browser that has no such switch for extensions", async () => {
    vi.stubGlobal("browser", {
      permissions: {
        contains: async () => false,
        request: async () => {
          throw new Error("'privacy' is not a recognized permission");
        },
      },
    });
    expect(await turnOffBrowserPasswords()).toBe("refused");
  });
});

describe("where the browser lists its saved passwords", () => {
  const chrome = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36";

  it("is Edge's own page in Edge, which has no chrome://password-manager", () => {
    expect(savedPasswordsPage(chrome)).toMatch(/^chrome:\/\/password-manager\//);
    expect(savedPasswordsPage(`${chrome} Edg/159.0.0.0`)).toMatch(/^chrome:\/\/settings\//);
  });

  it("is nowhere we can open in Firefox", () => {
    expect(savedPasswordsPage("Mozilla/5.0 (Macintosh; rv:162.0) Gecko/20100101 Firefox/162.0")).toBeUndefined();
  });
});

describe("whether the browser still fills what it saved, once off", () => {
  const chrome = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36";

  it("does in Chromium, but not in Brave or Firefox", () => {
    expect(fillsWhenOff(chrome, [{ brand: "Google Chrome" }, { brand: "Chromium" }])).toBe(true);
    expect(fillsWhenOff(chrome, [{ brand: "Brave" }, { brand: "Chromium" }])).toBe(false);
    expect(fillsWhenOff("Mozilla/5.0 (Macintosh; rv:162.0) Gecko/20100101 Firefox/162.0")).toBe(false);
  });
});
