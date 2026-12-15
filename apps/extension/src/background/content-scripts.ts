// Our content scripts beyond the manifest's pages: on the local http hosts the user allowed
// (docs/local-http.md), and in tabs open already when they're allowed or the extension updates.

import type { ScriptPublicPath } from "wxt/utils/inject-script";

type ManifestScript = NonNullable<Browser.runtime.Manifest["content_scripts"]>[number];

/**
 * The manifest's content scripts: the autofill one, and Chromium's datalist watcher. Their files
 * as paths in the extension: Firefox reports them as full moz-extension:// addresses, which its
 * own registering refuses (Firefox 161: "must match the format strictRelativeUrl").
 */
function manifestScripts(): ManifestScript[] {
  const base = browser.runtime.getURL("/");
  return (browser.runtime.getManifest().content_scripts ?? []).map((script) => ({
    ...script,
    js: (script.js ?? []).map((file) => (file.startsWith(base) ? file.slice(base.length) : file)),
  }));
}

const ID = "allowed-hosts";

/** Firefox's registrations (Manifest V2's contentScripts API), until replaced. */
let firefoxScripts: { unregister(): Promise<void> }[] = [];

/** Runs our content scripts on pages matching `matches` from now on, instead of what was registered. */
export async function registerContentScripts(matches: string[]): Promise<void> {
  if (import.meta.env.FIREFOX) {
    const previous = firefoxScripts;
    firefoxScripts = [];
    await Promise.all(previous.map((script) => script.unregister().catch(() => {})));
    if (matches.length === 0) return;
    const { contentScripts } = browser as unknown as {
      contentScripts: { register(options: object): Promise<{ unregister(): Promise<void> }> };
    };
    firefoxScripts = await Promise.all(
      manifestScripts().map((script) =>
        contentScripts.register({
          matches,
          js: (script.js ?? []).map((file) => ({ file })),
          allFrames: script.all_frames ?? false,
          runAt: script.run_at ?? "document_idle",
        }),
      ),
    );
    return;
  }
  const ids = manifestScripts().map((_, index) => `${ID}-${index}`);
  const registered = await browser.scripting.getRegisteredContentScripts({ ids });
  if (registered.length > 0) await browser.scripting.unregisterContentScripts({ ids: registered.map(({ id }) => id) });
  if (matches.length === 0) return;
  await browser.scripting.registerContentScripts(
    manifestScripts().map((script, index) => ({
      id: `${ID}-${index}`,
      matches,
      js: script.js ?? [],
      allFrames: script.all_frames ?? false,
      runAt: (script.run_at ?? "document_idle") as Browser.extensionTypes.RunAt,
    })),
  );
}

/** Puts our content scripts into every frame of the tabs open on `matches` (the old copy steps aside). */
export async function injectContentScripts(matches: string[]): Promise<void> {
  for (const script of manifestScripts()) {
    const tabs = await browser.tabs.query({ url: matches });
    for (const { id } of tabs) {
      if (id === undefined) continue;
      void browser.scripting
        .executeScript({ target: { tabId: id, allFrames: true }, files: (script.js ?? []) as ScriptPublicPath[] })
        .catch(() => {});
    }
  }
}

/** The pages the manifest runs our content scripts on. */
export function manifestMatches(): string[] {
  return [...new Set(manifestScripts().flatMap((script) => script.matches ?? []))];
}
