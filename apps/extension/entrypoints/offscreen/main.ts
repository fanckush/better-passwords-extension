// Chromium only: the background's worker has no document to write the clipboard from, so it opens
// this page to clear it (see src/clipboard.ts), then closes it.

import { CLEAR_CLIPBOARD_MESSAGE, writeEmptyClipboard } from "@/src/clipboard.ts";

browser.runtime.onMessage.addListener((message: { type?: unknown }, sender, sendResponse) => {
  if (sender.id !== browser.runtime.id || message.type !== CLEAR_CLIPBOARD_MESSAGE) return false;
  sendResponse(writeEmptyClipboard(document));
  return false;
});
