import { afterEach, describe, expect, it, vi } from "vitest";
import { registerContentScripts } from "../../src/background/content-scripts.ts";

// Firefox's contract (161, Manifest V2): runtime.getManifest() gives content script files as full
// moz-extension:// addresses, while contentScripts.register takes only paths in the extension. A
// full address there throws, and the background's start waits on it: from 2.6.0 to 2.9.2, one
// allowed host broke the whole extension after a restart.
const BASE = "moz-extension://4f4b48e9-d0de-4438-843a-23177e72b0d6/";

function firefox() {
  const register = vi.fn(async (options: { js: { file: string }[] }) => {
    for (const { file } of options.js) {
      if (/^[a-z-]+:/.test(file)) throw new Error(`${file} must match the format "strictRelativeUrl"`);
    }
    return { unregister: async () => {} };
  });
  vi.stubEnv("FIREFOX", "true");
  vi.stubGlobal("browser", {
    runtime: {
      getURL: (path: string) => BASE + path.replace(/^\//, ""),
      getManifest: () => ({
        content_scripts: [{ matches: ["https://*/*"], js: [`${BASE}content-scripts/autofill.js`], all_frames: true }],
      }),
    },
    contentScripts: { register },
  });
  return { register };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("content scripts on the local http hosts the user allowed", () => {
  it("register in Firefox, so an allowed host doesn't break the extension after a restart", async () => {
    const { register } = firefox();
    await registerContentScripts(["http://192.168.1.10/*"]);
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ matches: ["http://192.168.1.10/*"], js: [{ file: "content-scripts/autofill.js" }] }),
    );
  });
});
