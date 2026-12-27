import { watchBrowserLists } from "@/src/autofill/browser-lists.ts";
import { hearFocusLeaveFirst } from "@/src/autofill/flutter.ts";
import { FILL_MATCHES } from "@/src/config.ts";
import type { Settings } from "@/src/messages.ts";
import { frameOriginToFill } from "@/src/url-policy.ts";

// Hides the browser's passkey list on login fields and its address list on email fields (see
// browser-lists.ts), from the start of the page so the browser never reads those fields as they
// were. Only where our inline menu opens on a click in the field, and only while it does: the
// menu's field is where the user gets the browser's lists back. In minimal mode the menu opens from
// our icon instead, so a click in the field is the browser's. Issues #29 and #36 are about
// Chromium's lists; #68 is Firefox's passkey list, hidden the same way. Firefox's address list (#36)
// isn't hidden there: it has none of its own over our menu.
// It also listens for focus leaving, which must come before the page's scripts (see flutter.ts).
export default defineContentScript({
  matches: FILL_MATCHES,
  allFrames: true,
  runAt: "document_start",
  main(ctx) {
    if (!frameOriginToFill()) return;
    hearFocusLeaveFirst((type, listener) => ctx.addEventListener(window, type, listener, { capture: true }));
    // on until the settings say otherwise: they're on by default, and reading them takes a moment
    let lists: ReturnType<typeof watchBrowserLists> | undefined = watchBrowserLists();
    const apply = (settings: unknown) => {
      const saved = settings as Partial<Settings> | undefined;
      const menuOnClick = saved?.inlineMenu !== false && saved?.minimalMode !== true;
      const passkeys = menuOnClick && saved?.hidePasskeyList !== false;
      const addresses = !import.meta.env.FIREFOX && menuOnClick && saved?.hideAddressList !== false;
      if (!passkeys && !addresses) {
        lists?.stop();
        lists = undefined;
      } else if (lists) {
        lists.set({ passkeys, addresses });
      } else {
        lists = watchBrowserLists({ passkeys, addresses });
      }
    };
    browser.storage.local.get("settings").then(
      ({ settings }) => apply(settings),
      () => {},
    );
    const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === "local" && changes.settings) apply(changes.settings.newValue);
    };
    browser.storage.onChanged.addListener(changed);
    // an orphaned copy (extension updated or disabled) has lost browser.storage by now
    ctx.onInvalidated(() => browser.storage?.onChanged.removeListener(changed));
  },
});
