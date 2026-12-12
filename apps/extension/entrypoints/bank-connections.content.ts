import { SERVICE_MATCHES, serviceAt } from "@/src/bank-connections/services/index.ts";
import { BANK_CONNECTION_NOW } from "@/src/messages.ts";

// Runs only in the frames of the services in src/bank-connections/services (docs/bank-connections.md).
// It follows which bank the user picks there and answers the background with it, while the popup is
// open. Nothing is shown in the frame, and nothing is filled from here: the background fills the frame
// itself, after a click in the popup.
export default defineContentScript({
  matches: SERVICE_MATCHES,
  allFrames: true,
  runAt: "document_start",
  main(ctx) {
    // the exact origin, as the registry lists it: anything else isn't the service
    const service = serviceAt(location.origin);
    if (!service) return;
    const watch = service.watch(document);
    ctx.onInvalidated(() => watch.stop());
    browser.runtime.onMessage.addListener((message: { type?: unknown }, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || message.type !== BANK_CONNECTION_NOW) return false;
      sendResponse(watch.current() ?? null);
      return false;
    });
  },
});
