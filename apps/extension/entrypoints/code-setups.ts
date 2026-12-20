import { readPageSetups } from "@/src/codes/read-page.ts";

// Injected into a frame of the tab when the user is in a code field, or opens the popup, on a page
// that may show an authenticator setup (src/background/code-setups.ts), and nowhere else.
export default defineUnlistedScript(() => readPageSetups());
