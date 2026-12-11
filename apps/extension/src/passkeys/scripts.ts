// The page script for passkeys and its content script (entrypoints/passkeys-page.content.ts,
// passkeys.content.ts) are in pages only while some account's passkeys are used: registered with
// the scripting API, from the next page on, never in the manifest. Without one, pages never see them.

import { FILL_MATCHES } from "../config.ts";

const SCRIPTS = [
  { id: "passkeys-page", js: ["content-scripts/passkeys-page.js"], world: "MAIN" as const },
  { id: "passkeys", js: ["content-scripts/passkeys.js"] },
];

let turn: Promise<void> = Promise.resolve();

/** Registers them (`on`) or takes them away, one change at a time. */
export function usePasskeyScripts(on: boolean): Promise<void> {
  turn = turn.catch(() => {}).then(() => apply(on));
  return turn;
}

async function apply(on: boolean): Promise<void> {
  const ids = SCRIPTS.map((script) => script.id);
  const registered = await browser.scripting.getRegisteredContentScripts({ ids });
  if (on && registered.length === SCRIPTS.length) return;
  if (registered.length > 0) await browser.scripting.unregisterContentScripts({ ids: registered.map(({ id }) => id) });
  if (!on) return;
  await browser.scripting.registerContentScripts(
    SCRIPTS.map((script) => ({
      ...script,
      matches: FILL_MATCHES,
      runAt: "document_start" as const,
      // passkeys in frames are the browser's (docs/passkeys.md, Known limits)
      allFrames: false,
      persistAcrossSessions: true,
    })),
  );
}
