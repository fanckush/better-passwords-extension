import { describe, expect, it } from "vitest";
import { Companion, CompanionError } from "../../src/companion.ts";
import { COMPANION_HOST } from "../../src/config.ts";
import { words } from "../support/messages.ts";

function fakeHost(reply: (message: { type: string }) => unknown) {
  const calls: { host: string; message: { type: string } }[] = [];
  const send = async (host: string, message: unknown) => {
    calls.push({ host, message: message as { type: string } });
    const value = reply(message as { type: string });
    if (value instanceof Error) throw value;
    return value;
  };
  return { calls, send };
}

describe("Companion", () => {
  it("is ready when the host answers and Accessibility is allowed", async () => {
    const host = fakeHost(() => ({ ok: true, version: 1, accessibility: true }));
    expect(await new Companion(host.send).state()).toBe("ready");
    expect(host.calls).toEqual([{ host: COMPANION_HOST, message: { type: "hello" } }]);
  });

  it("needs setup while Accessibility is off or the agent is off", async () => {
    expect(await new Companion(fakeHost(() => ({ ok: true, accessibility: false })).send).state()).toBe("needs-setup");
    expect(await new Companion(fakeHost(() => ({ ok: false, error: "agent-unavailable" })).send).state()).toBe(
      "needs-setup",
    );
  });

  it("is not installed when the browser can't find the host", async () => {
    const host = fakeHost(() => new Error("Specified native messaging host not found."));
    expect(await new Companion(host.send).state()).toBe("not-installed");
  });

  it("is unavailable off a Mac, without asking any host", async () => {
    const host = fakeHost(() => ({ ok: true, accessibility: true }));
    const companion = new Companion(host.send, Date.now, async () => false);
    expect(await companion.state()).toBe("unavailable");
    expect(await companion.update()).toBeUndefined();
    await companion.reportHelper(true);
    expect(host.calls).toEqual([]);
  });

  it("reads the code unasked only with an app and a browser that allow it", async () => {
    const can = (reply: object) =>
      new Companion(fakeHost(() => ({ ok: true, accessibility: true, ...reply })).send).canReadQuietly();
    expect(await can({ version: 12, browserSupported: true })).toBe(true);
    expect(await can({ version: 11, browserSupported: true })).toBe(false);
    expect(await can({ version: 12, browserSupported: false })).toBe(false);
    expect(await can({ version: 12, browserSupported: true, accessibility: false })).toBe(false);

    const host = fakeHost((message) => ({
      ok: true,
      version: 12,
      ...(message.type === "read-code" ? { code: "123456" } : {}),
    }));
    const companion = new Companion(host.send);
    await companion.watchCode();
    expect(await companion.readCode(true)).toBe("123456");
    expect(host.calls.map((call) => call.message)).toEqual([
      { type: "watch-code" },
      { type: "read-code", quiet: true },
    ]);
  });

  it("caches the state briefly", async () => {
    let now = 0;
    const host = fakeHost(() => ({ ok: true, accessibility: true }));
    const companion = new Companion(host.send, () => now);
    await companion.state();
    now = 10_000;
    await companion.state();
    expect(host.calls).toHaveLength(1);
    now = 40_000;
    await companion.state();
    expect(host.calls).toHaveLength(2);
  });

  it("passes on an update the app has seen, from the same hello", async () => {
    const host = fakeHost(() => ({ ok: true, version: 4, app: "1.1.0", update: "1.2.0", accessibility: true }));
    const companion = new Companion(host.send);
    expect(await companion.state()).toBe("ready");
    expect(await companion.update()).toEqual({ how: "app", version: "1.2.0" });
    expect(host.calls).toHaveLength(1);

    const current = fakeHost(() => ({ ok: true, version: 4, app: "1.2.0", accessibility: true }));
    expect(await new Companion(current.send).update()).toBeUndefined();
  });

  it("asks to download the app again only when it's too old to work with this extension", async () => {
    const old = fakeHost(() => ({ ok: true, version: 3, accessibility: true }));
    expect(await new Companion(old.send).update()).toEqual({ how: "download" });
    // an app that isn't reachable says nothing about its version
    const off = fakeHost(() => ({ ok: false, version: 3, error: "agent-unavailable" }));
    expect(await new Companion(off.send).update()).toBeUndefined();
    const missing = fakeHost(() => new Error("Specified native messaging host not found."));
    expect(await new Companion(missing.send).update()).toBeUndefined();
  });

  it("returns the code read after Touch ID", async () => {
    const host = fakeHost(() => ({ ok: true, code: "123456" }));
    expect(await new Companion(host.send).readCode()).toBe("123456");
    expect(host.calls[0]?.message).toEqual({ type: "read-code" });
  });

  it("refuses anything that isn't six digits", async () => {
    const host = fakeHost(() => ({ ok: true, code: "12345x" }));
    await expect(new Companion(host.send).readCode()).rejects.toBeInstanceOf(CompanionError);
  });

  it("passes on the companion's error", async () => {
    const host = fakeHost(() => ({ ok: false, error: "cancelled", message: "Touch ID was cancelled." }));
    await expect(new Companion(host.send).readCode()).rejects.toMatchObject({
      code: "cancelled",
      message: "Touch ID was cancelled.",
    });
  });

  it("reads the emails on the contact card, and remembers them", async () => {
    let now = 0;
    const host = fakeHost(() => ({ ok: true, version: 2, emails: ["jane@example.com", "not-an-email"] }));
    const companion = new Companion(host.send, () => now);
    expect(await companion.myEmails()).toEqual(["jane@example.com"]);
    now = 5 * 60_000;
    await companion.myEmails();
    expect(host.calls).toHaveLength(1);
  });

  it("says when Contacts isn't allowed, or the app is too old", async () => {
    const denied = fakeHost(() => ({ ok: false, version: 2, error: "needs-contacts", message: "Allow Contacts." }));
    await expect(new Companion(denied.send).myEmails()).rejects.toMatchObject({ code: "needs-contacts" });
    const old = fakeHost(() => ({ ok: false, version: 1, message: "unknown request" }));
    await expect(new Companion(old.send).myEmails()).rejects.toMatchObject({ code: "outdated" });
  });

  it("doesn't wait long for an app that doesn't answer", async () => {
    const stuck = async () => new Promise<never>(() => {});
    const companion = new Companion(stuck);
    const started = Date.now();
    expect(await companion.state()).toBe("needs-setup");
    await expect(companion.myEmails()).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(9_000);
  }, 15_000);

  it("checks again after Touch ID finds the app gone or Accessibility off", async () => {
    let readCode: unknown = new Error("Specified native messaging host not found.");
    const host = fakeHost((message) => (message.type === "hello" ? { ok: true, accessibility: true } : readCode));
    const companion = new Companion(host.send, () => 0);

    expect(await companion.state()).toBe("ready");
    await expect(companion.readCode()).rejects.toMatchObject({ code: "not-installed" });
    await companion.state();
    expect(host.calls.filter((c) => c.message.type === "hello")).toHaveLength(2);

    readCode = { ok: false, error: "needs-accessibility", message: "Allow Accessibility." };
    await expect(companion.readCode()).rejects.toMatchObject({ code: "needs-accessibility" });
    await companion.state();
    expect(host.calls.filter((c) => c.message.type === "hello")).toHaveLength(3);
  });

  it("tells the app whether the helper can start here", async () => {
    const host = fakeHost(() => ({ ok: true }));
    await new Companion(host.send).reportHelper(true);
    expect(host.calls).toEqual([{ host: COMPANION_HOST, message: { type: "helper-status", blocked: true } }]);
  });

  it("reports quietly without the app, or with one from before reports", async () => {
    const missing = fakeHost(() => new Error("Specified native messaging host not found."));
    await expect(new Companion(missing.send).reportHelper(true)).resolves.toBeUndefined();
    const old = fakeHost(() => ({ ok: false, error: "failed", message: "unknown request" }));
    await expect(new Companion(old.send).reportHelper(false)).resolves.toBeUndefined();
  });

  describe("unlock keys", () => {
    const KEY = btoa(String.fromCharCode(...new Uint8Array(64).fill(7)));

    it("can keep them with an app that knows how, without Accessibility", async () => {
      const state = (reply: unknown) => new Companion(fakeHost(() => reply).send).unlockKeysState();
      expect(await state({ ok: true, version: 6, accessibility: false, biometrics: true })).toBe("ready");
      // no Touch ID: an app from before the Mac's password would do can't help, a newer one can
      expect(await state({ ok: true, version: 6, biometrics: false })).toBe("outdated");
      for (const userCheck of ["touch-id", "touch-id-away", "password"]) {
        const biometrics = userCheck === "touch-id";
        expect(await state({ ok: true, version: 11, biometrics, userCheck })).toBe("ready");
      }
      expect(await state({ ok: true, version: 11, biometrics: false, userCheck: "none" })).toBe("cant-check");
      expect(await state({ ok: true, version: 6, biometrics: true, browserSupported: false })).toBe(
        "unsupported-browser",
      );
      expect(await state({ ok: true, version: 5, accessibility: true })).toBe("outdated");
      expect(await state({ ok: false, error: "agent-unavailable" })).toBe("needs-setup");
      expect(await state(new Error("Specified native messaging host not found."))).toBe("not-installed");
      const off = new Companion(fakeHost(() => ({ ok: true })).send, Date.now, async () => false);
      expect(await off.unlockKeysState()).toBe("unavailable");
    });

    it("keeps, reads and forgets a key for an account", async () => {
      const host = fakeHost((message) =>
        message.type === "unlock-key" ? { ok: true, version: 6, key: KEY } : { ok: true },
      );
      const companion = new Companion(host.send);
      await companion.keepUnlockKey("bitwarden-1", KEY);
      expect(await companion.unlockKey("bitwarden-1")).toBe(KEY);
      await companion.forgetUnlockKey("bitwarden-1");
      expect(host.calls.map((c) => c.message)).toEqual([
        { type: "keep-unlock-key", account: "bitwarden-1", key: KEY },
        { type: "unlock-key", account: "bitwarden-1" },
        { type: "forget-unlock-key", account: "bitwarden-1" },
      ]);
    });

    it("never has an app that only takes Touch ID keep a key for the Mac's password", async () => {
      const old = fakeHost(() => ({ ok: true, version: 8, biometrics: true }));
      await expect(new Companion(old.send).keepUnlockKey("a", KEY, true)).rejects.toMatchObject({ code: "outdated" });
      expect(old.calls.map((c) => c.message.type)).not.toContain("keep-unlock-key");
      const app = fakeHost(() => ({ ok: true, version: 11, userCheck: "password" }));
      await new Companion(app.send).keepUnlockKey("a", KEY, true);
      expect(app.calls.at(-1)?.message).toMatchObject({ type: "keep-unlock-key", macPassword: true });
    });

    it("hears that the lid closed once asked again", async () => {
      let userCheck = "touch-id";
      const companion = new Companion(fakeHost(() => ({ ok: true, version: 11, accessibility: true, userCheck })).send);
      expect(await companion.userCheck()).toBe("touch-id");
      userCheck = "touch-id-away";
      companion.askAgain();
      expect(await companion.userCheck()).toBe("touch-id-away");
    });

    it("passes on why there's no key, and refuses one that isn't a key", async () => {
      const gone = fakeHost(() => ({ ok: false, version: 6, error: "touch-id-changed", message: "changed" }));
      await expect(new Companion(gone.send).unlockKey("a")).rejects.toMatchObject({ code: "touch-id-changed" });
      const short = fakeHost(() => ({ ok: true, version: 6, key: btoa("short") }));
      await expect(new Companion(short.send).unlockKey("a")).rejects.toBeInstanceOf(CompanionError);
      const old = fakeHost(() => ({ ok: false, version: 5, message: "unknown request" }));
      await expect(new Companion(old.send).keepUnlockKey("a", KEY)).rejects.toMatchObject({ code: "outdated" });
    });
  });

  it("can show Apple's Hide My Email sheet when the app says so, set up or not", async () => {
    const can = (reply: object) => new Companion(fakeHost(() => reply).send).canCreateHideMyEmail();
    expect(await can({ ok: true, version: 8, accessibility: false, hideMyEmail: true })).toBe(true);
    expect(await can({ ok: true, version: 8, accessibility: true, hideMyEmail: false })).toBe(false);
    expect(await can({ ok: true, version: 7, accessibility: true })).toBe(false);
    expect(await can({ ok: false, version: 8, error: "agent-unavailable" })).toBe(false);
  });

  it("returns the address Apple's sheet gave, or says why there's none", async () => {
    const host = fakeHost(() => ({ ok: true, version: 8, address: "fresh@icloud.com" }));
    expect(await new Companion(host.send).createHideMyEmail("example.com")).toBe("fresh@icloud.com");
    expect(host.calls[0]?.message).toEqual({ type: "create-hide-my-email", hostname: "example.com" });

    const failing = (reply: object) => new Companion(fakeHost(() => reply).send).createHideMyEmail("example.com");
    await expect(failing({ ok: false, error: "cancelled" })).rejects.toMatchObject({ code: "cancelled" });
    await expect(failing({ ok: false, error: "busy" })).rejects.toMatchObject({
      code: "busy",
      message: words("error_hme_sheet_busy"),
    });
    await expect(failing({ ok: false, error: "hide-my-email" })).rejects.toThrow(words("error_hme_sheet"));
    await expect(failing({ ok: true, address: "not an address" })).rejects.toMatchObject({ code: "failed" });
  });
});
