import { afterEach, describe, expect, it, vi } from "vitest";
import { registerContentScripts } from "../../src/background/content-scripts.ts";

// Firefox's contract (161, 163): runtime.getManifest() gives content script files as full
// moz-extension:// addresses, while registering takes only paths in the extension. A full address
// there throws, and the background's start waits on it: from 2.6.0 to 2.9.2, one allowed host broke
// the whole extension after a restart.
const BASE = "moz-extension://4f4b48e9-d0de-4438-843a-23177e72b0d6/";

function firefox() {
  const registerContentScripts = vi.fn(async (scripts: { js: string[] }[]) => {
    for (const file of scripts.flatMap((script) => script.js)) {
      if (/^[a-z-]+:/.test(file)) throw new Error(`${file} must match the format "strictRelativeUrl"`);
    }
  });
  vi.stubGlobal("browser", {
    runtime: {
      getURL: (path: string) => BASE + path.replace(/^\//, ""),
      getManifest: () => ({
        content_scripts: [{ matches: ["https://*/*"], js: [`${BASE}content-scripts/autofill.js`], all_frames: true }],
      }),
    },
    scripting: {
      getRegisteredContentScripts: async () => [],
      unregisterContentScripts: async () => {},
      registerContentScripts,
    },
  });
  return { registerContentScripts };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("content scripts on the local http hosts the user allowed", () => {
  it("register in Firefox, so an allowed host doesn't break the extension after a restart", async () => {
    const { registerContentScripts: register } = firefox();
    await registerContentScripts(["http://192.168.1.10/*"]);
    expect(register).toHaveBeenCalledWith([
      expect.objectContaining({ matches: ["http://192.168.1.10/*"], js: ["content-scripts/autofill.js"] }),
    ]);
  });
});
