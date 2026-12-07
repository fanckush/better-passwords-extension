// The nonces of the menus each tab's content scripts may show, newest last, with the frame showing
// each. Only our content script learns them; menu.html must present one of its tab's to ask
// anything (see callerOf), so a page that frames a copy of menu.html gets nowhere.

/** How many menus a tab keeps: the newest few, as a page opens a menu per field it focuses. */
export const MENU_NONCES_PER_TAB = 8;

interface Menu {
  nonce: string;
  /** The frame whose field the menu is for. */
  frameId: number;
  /** The menu's own frame, once it has asked something (Firefox needs it, see menuFrames). */
  menuFrameId?: number;
  /** Drawn by the page's content script for the frame `frameId` (see HostedMenus). */
  hosted?: true;
}

const randomNonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

export class MenuNonces {
  readonly #byTab = new Map<number, Menu[]>();

  constructor(private readonly newNonce: () => string = randomNonce) {}

  /** A nonce for a menu on a field of frame `frameId`. */
  issue(tabId: number, frameId: number): string {
    const nonce = this.newNonce();
    const menus = [...(this.#byTab.get(tabId) ?? []), { nonce, frameId }].slice(-MENU_NONCES_PER_TAB);
    this.#byTab.set(tabId, menus);
    return nonce;
  }

  /** Whether `nonce` was issued to a menu in this tab (and is still kept). */
  isMenu(tabId: number, nonce: unknown): boolean {
    return typeof nonce === "string" && this.#find(tabId, (menu) => menu.nonce === nonce) !== undefined;
  }

  /** The frame whose field the menu `nonce` is for; the page's own without one. */
  fieldFrame(tabId: number, nonce: string | undefined): number {
    return this.#find(tabId, (menu) => menu.nonce === nonce)?.frameId ?? 0;
  }

  /** The menu `nonce` asked something from frame `menuFrameId`. */
  menuAsked(tabId: number, nonce: unknown, menuFrameId: number) {
    const menu = this.#find(tabId, (m) => m.nonce === nonce);
    if (menu) menu.menuFrameId = menuFrameId;
  }

  /** The menu's own frame, for a message from the frame it was issued to; undefined if it hasn't asked yet. */
  menuFrameFor(tabId: number, nonce: string, fromFrame: number): number | undefined {
    return this.#find(tabId, (m) => m.nonce === nonce && m.frameId === fromFrame)?.menuFrameId;
  }

  /**
   * A frame inside the page asks the page to draw its menu: only for a menu issued to that frame.
   * Returns whether it may; the menu is the page's to draw from now on.
   */
  host(tabId: number, nonce: string, fromFrame: number): boolean {
    const menu = this.#find(tabId, (m) => m.nonce === nonce && m.frameId === fromFrame);
    if (!menu || fromFrame === 0) return false;
    menu.hosted = true;
    return true;
  }

  /** The frame a menu the page draws is for, for the page's word of what happened to it. */
  hostedFor(tabId: number, nonce: string, fromFrame: number): number | undefined {
    if (fromFrame !== 0) return undefined;
    return this.#find(tabId, (m) => m.nonce === nonce && m.hosted === true)?.frameId;
  }

  /** Every menu's own frame, by tab: Firefox's menus hear only messages sent to their frame. */
  *menuFrames(): Generator<[number, number]> {
    for (const [tabId, menus] of this.#byTab) {
      for (const frameId of new Set(menus.map((menu) => menu.menuFrameId))) {
        if (frameId !== undefined) yield [tabId, frameId];
      }
    }
  }

  tabClosed(tabId: number) {
    this.#byTab.delete(tabId);
  }

  #find(tabId: number, match: (menu: Menu) => boolean): Menu | undefined {
    return this.#byTab.get(tabId)?.find(match);
  }
}
