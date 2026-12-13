import { HintBubble } from "@/src/aliases/icloud/hint-bubble.ts";
import { signInHint } from "@/src/aliases/icloud/sign-in-hint.ts";
import { t } from "@/src/i18n.ts";
import { send } from "@/src/messages.ts";

// Runs only in Apple's sign-in form. On icloud.com, in the tab the menu's "Sign In to iCloud" opened,
// it points out the sign-in that lasts (see sign-in-hint.ts). It reads no field, fills nothing and
// ticks nothing: it looks at which step of the form shows, and whether the box is ticked.

/** How often it looks at the form, which moves and swaps its steps with animations. */
const LOOK_EVERY = 200;

export default defineContentScript({
  matches: ["https://idmsa.apple.com/*"],
  allFrames: true,
  runAt: "document_idle",
  async main(ctx) {
    if (window === window.top) return;
    // (refused anywhere but in that tab: no answer)
    if ((await send({ type: "icloud-sign-in-hint" }).catch(() => false)) !== true) return;
    const bubble = new HintBubble();
    const look = () => {
      const hint = signInHint();
      if (!hint) return bubble.hide();
      const usePassword = hint.say === "use-password";
      bubble.show({
        at: hint.at.getBoundingClientRect(),
        end: usePassword,
        text: usePassword ? t("icloud_hint_use_password") : t("icloud_hint_keep_signed_in"),
      });
    };
    look();
    ctx.setInterval(look, LOOK_EVERY);
    ctx.onInvalidated(() => bubble.hide());
  },
});
