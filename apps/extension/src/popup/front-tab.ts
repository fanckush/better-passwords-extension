// The tab the popup lists logins for: its window's active tab, unless that page is off screen.
// Ardia can show a tab with WebKit, which runs no extensions; Chromium's active tab then stays the
// last Chromium tab, hidden behind it, and its logins would be offered for the wrong site (#52).

/** The active tab, as the browser reports it. */
export interface ActiveTab {
  id?: number | undefined;
  discarded?: boolean | undefined;
}

export interface FrontTabDeps {
  activeTab(): Promise<ActiveTab | undefined>;
  /** The page's `document.visibilityState`, or undefined when it can't be read (no access, not loaded). */
  visibility(tabId: number): Promise<DocumentVisibilityState | undefined>;
}

/** The tab the user is looking at, or undefined when the active tab isn't on screen. */
export async function frontTabId(deps: FrontTabDeps): Promise<number | undefined> {
  const tab = await deps.activeTab();
  if (tab?.id === undefined || tab.discarded) return undefined;
  // a page we can't read (the browser's own, still loading) keeps its tab: nothing says it's hidden
  return (await deps.visibility(tab.id)) === "hidden" ? undefined : tab.id;
}
