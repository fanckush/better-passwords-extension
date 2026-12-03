// Clearing a copied username or password from the clipboard a while later (docs/view-all.md). The
// popup writes the copy itself, as the click allows it; the background clears it, by writing an
// empty clipboard. Reading the clipboard first would need the "read data you copy and paste"
// permission, so a clear also wipes anything copied after ours.
//
// Writing the clipboard without a click needs the clipboardWrite permission. Chromium's worker has
// no document to write from, so an offscreen document does it. Firefox's background page writes
// itself, the permission asked for on the first copy there (see askToClearClipboard).

/** How long a copy stays on the clipboard. */
export const CLEAR_CLIPBOARD_MS = 90_000;

/** The alarm that clears it: the worker may sleep before a timer would fire. */
export const CLEAR_CLIPBOARD_ALARM = "clear-clipboard";

/** Asks the offscreen document to clear the clipboard. */
export const CLEAR_CLIPBOARD_MESSAGE = "offscreen-clear-clipboard";

const OFFSCREEN_PATH = "/offscreen.html";

/** Firefox only: the permission a background page needs to write the clipboard. */
const firefoxPermission = () => ({ permissions: ["clipboardWrite" as const] });

/**
 * Writes an empty clipboard from `doc`, which must be allowed to (with clipboardWrite: an offscreen
 * document made for the clipboard, or Firefox's background page). Whether it worked.
 */
export function writeEmptyClipboard(doc: Document): boolean {
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", "");
    event.preventDefault();
  };
  doc.addEventListener("copy", onCopy);
  try {
    return doc.execCommand("copy");
  } finally {
    doc.removeEventListener("copy", onCopy);
  }
}

/**
 * For the popup: whether the background will be able to clear a copy, asking the user once if
 * needed. Call it first thing in the click that copies, before anything is awaited: Firefox asks
 * for a permission only while handling the click (granted already, it doesn't ask). Chromium
 * needs no asking.
 */
export function askToClearClipboard(): Promise<boolean> {
  if (!import.meta.env.FIREFOX) return Promise.resolve(true);
  return browser.permissions.request(firefoxPermission()).catch(() => false);
}

/** Clears the clipboard now, from the background. Does nothing where it isn't allowed. */
export async function clearClipboard(): Promise<void> {
  if (import.meta.env.FIREFOX) {
    if (await browser.permissions.contains(firefoxPermission())) writeEmptyClipboard(document);
    return;
  }
  try {
    await browser.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: [browser.offscreen.Reason.CLIPBOARD],
      justification: "Clears a copied password from the clipboard.",
    });
  } catch {
    // one is open already (a clear still under way)
  }
  try {
    await browser.runtime.sendMessage({ type: CLEAR_CLIPBOARD_MESSAGE });
  } finally {
    await browser.offscreen.closeDocument().catch(() => {});
  }
}
