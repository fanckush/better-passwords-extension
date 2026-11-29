import { watchBrowserLists } from "@/src/autofill/browser-lists.ts";
import { FILL_MATCHES } from "@/src/config.ts";
import type { Settings } from "@/src/messages.ts";
import { frameOriginToFill } from "@/src/url-policy.ts";

// Hides the browser's passkey list on login fields and its address list on email fields (see
// browser-lists.ts), from the start of the page so the browser never reads those fields as they
// were. Only where our inline menu runs, and only while it does: the menu's field is where the
// user gets the browser's lists back. Chromium only: issues #29 and #36 are about its lists.
export default defineContentScript({
  matches: FILL_MATCHES,
  allFrames: true,
  runAt: "document_start",
  include: ["chrome"],
  main() {
    if (!frameOriginToFill()) return;
    // on until the settings say otherwise: they're on by default, and reading them takes a moment
    const lists = watchBrowserLists();
    browser.storage.local.get("settings").then(
      ({ settings }) => {
        const saved = settings as Partial<Settings> | undefined;
        const passkeys = saved?.hidePasskeyList !== false;
        const addresses = saved?.hideAddressList !== false;
        if (saved?.inlineMenu === false || (!passkeys && !addresses)) lists.stop();
        else if (!passkeys || !addresses) lists.set({ passkeys, addresses });
      },
      () => {},
    );
  },
});
