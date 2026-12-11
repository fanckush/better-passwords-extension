import { FILL_MATCHES } from "@/src/config.ts";
import { installPasskeys } from "@/src/passkeys/page.ts";

// The page script for passkeys (src/passkeys/page.ts), in the page's own world from the start of
// the page, in the top frame only. Registered by the background only while an account's passkeys
// are used (src/passkeys/scripts.ts): with none, pages never see it.
export default defineContentScript({
  matches: FILL_MATCHES,
  runAt: "document_start",
  world: "MAIN",
  registration: "runtime",
  main() {
    installPasskeys();
  },
});
