// Menus the page (the top frame) draws for fields in frames inside it. A popover can't draw past
// its iframe's edges, so a frame's own menu would be cut off by a short frame (Schwab's sign-in
// frame is 65px tall, #47). The frame keeps its field, its nonce and the fill (InlineMenu); the
// page's content script only draws the menu over the iframe, where the frame says its field is.
//
// Which iframe asks: the frame posts a random token to the page, and the page finds the iframe
// whose window posted it. The same token comes through the background with what to draw, so the
// page draws only for frames our own content script asked for. A trusted message event's source
// can't be forged; the page could post the token from another of its own frames, but it's the page
// we're drawing in anyway. Only the token goes by postMessage, never the menu's nonce.
//
// The menu's visibility checks (MenuHost) run here, on the page that draws it: the frame asks
// before it fills.

import type { FieldBox, MenuHostEvent, MenuHostOp, ViewSize } from "../messages.ts";
import type { HiddenReason } from "../report/types.ts";
import { FRAME_TOKEN_KEY } from "./inline-menu.ts";
import type { AnchorBox, MenuHost, MenuSession } from "./menu-host.ts";
import { topLayerSpotFor } from "./top-layer.ts";

/** How long a frame's request may wait for its token to arrive. */
const TOKEN_WAIT_MS = 1_000;
/** Tokens kept for requests still on their way. */
const TOKENS_KEPT = 8;

/** A frame's window, as a message event names it. */
type FrameWindow = MessageEventSource;

interface Hosted {
  nonce: string;
  /** The iframes from the page down to the field's frame: one, or more for nested frames of the page's origin. */
  path: HTMLIFrameElement[];
  field: FieldBox;
  view: ViewSize;
  session: MenuSession;
  /** Stops watching the iframes on the way for a new page loading in one. */
  stopWatching: AbortController;
}

/** The iframe and frame elements in `root`, inside open shadow roots too. */
function framesIn(root: Document | ShadowRoot): HTMLIFrameElement[] {
  const frames: HTMLIFrameElement[] = [];
  const walk = (node: Document | ShadowRoot) => {
    for (const el of node.querySelectorAll("*")) {
      if (el.localName === "iframe" || el.localName === "frame") frames.push(el as HTMLIFrameElement);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(root);
  return frames;
}

/**
 * The iframes leading from `doc` to the frame `win`: its own iframe, or for a frame nested in
 * frames of the page's origin, each iframe on the way (those documents can be read).
 */
export function framePath(win: FrameWindow, doc: Document = document, depth = 0): HTMLIFrameElement[] | undefined {
  if (depth > 8) return undefined;
  const frames = framesIn(doc);
  const own = frames.find((frame) => frame.contentWindow === win);
  if (own) return [own];
  for (const frame of frames) {
    let inner: Document | null = null;
    try {
      inner = frame.contentDocument;
    } catch {
      // another origin's
    }
    const rest = inner ? framePath(win, inner, depth + 1) : undefined;
    if (rest) return [frame, ...rest];
  }
  return undefined;
}

/**
 * Where a field of the frame at the end of `path` is, in this document's viewport: the field's
 * box in its frame, moved by each iframe's content box on the way. Undefined once an iframe is
 * gone. Hidden while the field is out of its frame's view, or the iframe isn't drawn.
 */
export function boxThrough(path: readonly HTMLIFrameElement[], field: FieldBox, view: ViewSize): AnchorBox | undefined {
  let left = field.left;
  let top = field.top;
  let hidden =
    field.left + field.width <= 0 ||
    field.top + field.height <= 0 ||
    field.left >= view.width ||
    field.top >= view.height;
  for (const frame of path) {
    if (!frame.isConnected) return undefined;
    const rect = frame.getBoundingClientRect();
    const style = (frame.ownerDocument.defaultView ?? window).getComputedStyle(frame);
    left += rect.left + frame.clientLeft + (Number.parseFloat(style.paddingLeft) || 0);
    top += rect.top + frame.clientTop + (Number.parseFloat(style.paddingTop) || 0);
    if (rect.width === 0 || rect.height === 0) hidden = true;
  }
  return { left, top, width: field.width, height: field.height, hidden };
}

export class HostedMenus {
  /** Tokens frames posted, for requests still on their way. */
  readonly #tokens = new Map<string, FrameWindow>();
  /** Requests whose token hasn't arrived yet. */
  readonly #waiting = new Map<string, (win: FrameWindow) => void>();
  #current: Hosted | undefined;
  /** Requests are handled one at a time, in order: an "open" may wait for its token. */
  #queue: Promise<unknown> = Promise.resolve();

  /** `tell` passes what happened to a frame's menu on to that frame (through the background). */
  constructor(
    private readonly host: MenuHost,
    private readonly menuUrl: string,
    private readonly tell: (nonce: string, event: MenuHostEvent) => void,
  ) {}

  /** A message posted to the page: a frame's token, if it's one. */
  heard(event: MessageEvent): void {
    if (!event.isTrusted || !event.source) return;
    const data: unknown = event.data;
    const token = data && typeof data === "object" ? (data as Record<string, unknown>)[FRAME_TOKEN_KEY] : undefined;
    if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) return;
    const waiter = this.#waiting.get(token);
    if (waiter) {
      this.#waiting.delete(token);
      waiter(event.source);
      return;
    }
    this.#tokens.set(token, event.source);
    for (const old of this.#tokens.keys()) {
      if (this.#tokens.size <= TOKENS_KEPT) break;
      this.#tokens.delete(old);
    }
  }

  /** Does what a frame asks of its menu; answers as MenuHostOp says. */
  handle(nonce: string, op: MenuHostOp): Promise<boolean | HiddenReason | null> {
    const run = this.#queue.then(() => this.#do(nonce, op));
    this.#queue = run.catch(() => {});
    return run;
  }

  async #do(nonce: string, op: MenuHostOp): Promise<boolean | HiddenReason | null> {
    if (op.op === "open") return this.#open(nonce, op);
    const current = this.#current;
    if (current?.nonce !== nonce || !this.host.shows(current.session)) {
      return op.op === "trustworthy" ? "menu-gone" : null;
    }
    switch (op.op) {
      case "field":
        current.field = op.field;
        current.view = op.view;
        this.host.position();
        return null;
      case "size":
        this.host.resize(op.height, op.busy);
        return null;
      case "focus":
        this.host.focus();
        return null;
      case "close":
        this.#close(false);
        return null;
      case "trustworthy":
        return this.host.doubt() ?? true;
      case "return-focus":
        // from the menu (↑ out of it, Escape): back into the field's frame, which focuses the field
        if (document.activeElement === this.host.element) current.path.at(-1)?.focus();
        return null;
      case "field-left":
        this.host.fieldLeft();
        return null;
      case "frame-blur": {
        // focus went from the field's frame into the menu, or stayed in the frame: the menu stays.
        // Away from the page (another window): it stays too, as it would in the page's own fields.
        const active = document.activeElement;
        if (document.hasFocus() && active !== this.host.element && active !== current.path[0]) this.#close(true);
        return null;
      }
    }
  }

  async #open(nonce: string, op: Extract<MenuHostOp, { op: "open" }>): Promise<boolean> {
    // only our own menu page
    if (!op.src.startsWith(`${this.menuUrl}#`)) return false;
    const win = this.#tokens.get(op.token) ?? (await this.#waitFor(op.token));
    this.#tokens.delete(op.token);
    const path = win && framePath(win);
    if (!path) return false;
    const session: MenuSession = {
      placed: (above) => this.tell(nonce, { event: "placed", above }),
      closed: () => {
        hosted.stopWatching.abort();
        if (this.#current?.session === session) this.#current = undefined;
        this.tell(nonce, { event: "closed" });
      },
    };
    const hosted: Hosted = {
      nonce,
      path,
      field: op.field,
      view: op.view,
      session,
      stopWatching: new AbortController(),
    };
    // a new page in the field's frame (or one around it) takes the field away, and the frame may
    // not have said so as it went
    for (const frame of path) {
      frame.addEventListener("load", () => this.#closeFor(hosted), { signal: hosted.stopWatching.signal });
    }
    this.#current = hosted;
    this.host.open(
      op.src,
      op.scheme,
      {
        box: () => boxThrough(hosted.path, hosted.field, hosted.view),
        spot: () => topLayerSpotFor(path[0] as HTMLIFrameElement),
      },
      session,
    );
    return true;
  }

  #waitFor(token: string): Promise<FrameWindow | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(token);
        resolve(undefined);
      }, TOKEN_WAIT_MS);
      this.#waiting.set(token, (win) => {
        clearTimeout(timer);
        resolve(win);
      });
    });
  }

  /**
   * Something on the page got the user's click or focus (`target`): the menu drawn for a frame
   * closes, unless that's the menu itself or the frame with its field.
   */
  dismissUnless(target: EventTarget | null): void {
    const current = this.#current;
    if (!current || target === this.host.element || current.path[0] === target) return;
    this.#close(true);
  }

  /** Closes the menu drawn for a frame; `tell`: the frame hears of it (it didn't ask). */
  #close(tell: boolean): void {
    const current = this.#current;
    if (!current) return;
    this.#current = undefined;
    current.stopWatching.abort();
    this.host.close(current.session);
    if (tell) this.tell(current.nonce, { event: "closed" });
  }

  /** Closes `hosted`'s menu, if it's still the one drawn. */
  #closeFor(hosted: Hosted): void {
    if (this.#current === hosted) this.#close(true);
  }

  /** Closes the menu drawn for a frame, if there is one (this content script is going away). */
  closeAll(): void {
    this.#close(true);
  }
}
