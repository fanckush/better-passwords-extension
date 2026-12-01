// Where our elements in the top layer (the menu, field icons, the save card) go on the page.
//
// Ours go at the end of <html>, except when a field sits in something the page itself put in the
// top layer: a modal <dialog> or an open popover. Then they go inside that element instead.
// - A modal dialog makes everything outside it inert. Our element still draws on top, but clicks
//   go through it to the dialog behind, and it can't take focus.
// - A page's popover="auto" closes when the user clicks anything outside it, our menu included,
//   which would close a sign-in form in a dropdown.
// Inside that element, ours is part of it for both. It still shows in the top layer above it,
// which no ancestor's opacity, filter or transform changes.
//
// Ours always stays in the document's own tree, never inside a page's shadow root: there, events
// and hit-tests would see the page's element instead of ours. For a dialog in a shadow root (a web
// component's), ours goes into the page's element slotted into it, the one holding the field.

const TOP_LAYER = ":modal, :popover-open";

/** The page's element in the top layer that holds `field`, and where ours goes inside it. */
export interface TopLayerSpot {
  /** The page's modal dialog or open popover. */
  holder: Element;
  /** Where ours goes: the holder, or the outermost element of the document's own tree inside it. */
  parent: Element;
}

/** The element whose box holds `node` on screen: its slot, its parent, or its shadow root's host. */
function flatParent(node: Element): Element | null {
  if (node.assignedSlot) return node.assignedSlot;
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode();
  return "host" in root ? (root as ShadowRoot).host : null;
}

/** Where ours goes for `field`: inside the nearest of the page's top-layer elements holding it. */
export function topLayerSpotFor(field: Element): TopLayerSpot | undefined {
  const doc = field.ownerDocument;
  let parent: Element | undefined;
  for (let el = flatParent(field); el; el = flatParent(el)) {
    if (el.getRootNode() === doc) parent = el;
    if (el.matches(TOP_LAYER)) return parent ? { holder: el, parent } : undefined;
  }
  return undefined;
}

/**
 * Where ours goes with no field to go by (the save card): inside the page's modal dialog, if one is
 * open, as everything outside it is inert. With several, the one holding focus is the top one.
 */
export function topLayerSpotForPage(doc: Document = document): TopLayerSpot | undefined {
  const modals = Array.from(doc.querySelectorAll("dialog:modal"));
  const focused = doc.activeElement;
  const holder = modals.find((dialog) => focused && dialog.contains(focused)) ?? modals.at(-1);
  return holder ? { holder, parent: holder } : undefined;
}

/**
 * Shows `host` (a manual popover of ours) in the top layer, inside `spot`'s parent, or at the end of
 * <html> without one. It re-enters the top layer every time, which puts it above anything the page
 * opened before. Returns the page's element it went into, if any: none where it wouldn't be drawn
 * there (a parent the page's shadow root has no slot for), which falls back to <html>.
 */
export function showInTopLayer(host: HTMLElement, spot: TopLayerSpot | undefined): Element | undefined {
  const root = host.ownerDocument.documentElement;
  const put = (parent: Element) => {
    if (host.matches(":popover-open")) host.hidePopover();
    if (host.parentElement !== parent) parent.append(host);
    host.showPopover();
  };
  put(spot?.parent ?? root);
  if (!spot || host.getClientRects().length > 0) return spot?.holder;
  put(root);
  return undefined;
}

/**
 * Calls `onChange` once the page's top-layer element `holder` closes, or opens again (after being
 * taken off the page and put back): either way, ours is no longer above it. Returns what stops
 * listening.
 */
export function onTopLayerChange(holder: Element, onChange: () => void): () => void {
  const stop = new AbortController();
  const changed = () => {
    stop.abort();
    onChange();
  };
  // beforetoggle comes synchronously, before the change; dialogs in older browsers send only close
  holder.addEventListener("beforetoggle", changed, { signal: stop.signal });
  holder.addEventListener("close", changed, { signal: stop.signal });
  return () => stop.abort();
}
