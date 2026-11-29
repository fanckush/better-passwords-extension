// Which element draws a field, and which of the page's own controls sit in it. This is the one
// place that guesses at a page's markup: everything else (field-icon-layout.ts, FieldIcon,
// MenuHost) only gets rectangles from here and knows none of these rules.
//
// Many sites draw a field as a box around a thin, bare <input>: a floating label, the input's
// text under it, and the site's own × or eye at the end (Miles & More's login, Material's fields).
// Our icon and menu belong to that box, not to the 20px strip of the input. So we walk up from the
// input to the element that draws the box, and collect the page's controls inside it, for the icon
// to keep clear of.
//
// Safe by construction: when unsure, or if anything here throws, the answer is the input itself
// with no controls, which is exactly how icons and the menu were placed before this existed.
// `FIELD_FRAMES` turns it all off the same way. A frame is only ever an element that draws a box
// (a border or a background), wraps the input tightly, and whose vertical centre is on the input,
// so the worst a wrong guess can do is move the icon a few pixels within the field.
//
// The rules follow the ideas of Proton Pass's findInputBoundingElement and computeIconShift
// (GPL-3.0, github.com/ProtonMail/WebClients); no code is taken from it.

/** Off: every field is its own frame with no controls (the behaviour before frames). */
export const FIELD_FRAMES = true;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One element on the way up from the input, as measured on the page (see `measure`). */
export interface FrameCandidate {
  rect: Rect;
  tag: string;
  paddingTop: number;
  paddingBottom: number;
  marginTop: number;
  marginBottom: number;
  /** How many of its four borders show. */
  borders: number;
  shadow: boolean;
  /** A background colour or image. */
  filled: boolean;
  /** Text of its own (not in a child), or an alert: a container of more than the field. */
  hasText: boolean;
  /** Its children's boxes, those that show. */
  childRects: Rect[];
}

/** A frame may be at most this much wider than the input. */
const MAX_WIDTH_RATIO = 1.25;
/** A frame may be at most this much taller than the input (a label above the text, say)… */
const MAX_EXTRA_HEIGHT = 40;
/** …and never taller than this: past it, it holds more than one field. */
const MAX_HEIGHT = 96;
/** How far up to look. */
const MAX_LEVELS = 6;
/** How many elements in a frame to look at for controls. */
const MAX_CONTROLS_SCAN = 60;
const STOP_TAGS = new Set(["BODY", "HTML", "FORM", "TD", "TR", "TABLE", "FIELDSET", "DIALOG"]);

const bottom = (r: Rect) => r.top + r.height;
const right = (r: Rect) => r.left + r.width;

function contains(outer: Rect, inner: Rect): boolean {
  const slop = 1;
  return (
    inner.left >= outer.left - slop &&
    inner.top >= outer.top - slop &&
    right(inner) <= right(outer) + slop &&
    bottom(inner) <= bottom(outer) + slop
  );
}

function overlaps(a: Rect, b: Rect, slopX = 0): boolean {
  return a.left < right(b) + slopX && b.left < right(a) + slopX && a.top < bottom(b) && b.top < bottom(a);
}

/**
 * The frame among `ancestors` (the input's parent first): its index, or -1 for the input itself.
 * Pure, so every rule is tested without a browser (test/field-frame.test.ts).
 */
export function chooseFieldFrame(input: FrameCandidate, ancestors: readonly FrameCandidate[]): number {
  // an input that draws its own box (any border or a background) is the field
  if (input.borders > 0 || input.filled) return -1;
  let padded = input.paddingTop > 1 || input.paddingBottom > 1;
  let child = input;
  for (const [i, parent] of ancestors.slice(0, MAX_LEVELS).entries()) {
    if (STOP_TAGS.has(parent.tag)) break;
    // a margin between them: the parent's box isn't the child's
    if (child.marginTop > 1 || child.marginBottom > 1) break;
    const { rect } = parent;
    if (!(rect.width > 0 && rect.height > 0) || !contains(rect, input.rect)) break;
    if (rect.width > input.rect.width * MAX_WIDTH_RATIO) break;
    if (rect.height > Math.min(input.rect.height + MAX_EXTRA_HEIGHT, MAX_HEIGHT)) break;
    if (parent.hasText) break;
    // one level of vertical padding (room for a floating label), not more
    if (parent.paddingTop > 1 || parent.paddingBottom > 1) {
      if (padded) break;
      padded = true;
    }
    // the icon is centred on the frame: that row must still be on the input (its clicks go there)
    const middle = rect.top + rect.height / 2;
    const onInput = middle >= input.rect.top && middle <= bottom(input.rect);
    // the box that's drawn: this is the field
    if ((parent.borders === 4 || parent.shadow || parent.filled) && onInput) return i;
    // a plain wrapper: look further up only if it holds just this, or things stacked on it (a
    // floating label, the site's icons over the input's end)
    const stacked = parent.childRects.every((r) => overlaps(r, child.rect, 10));
    if (parent.childRects.length > 1 && !stacked) break;
    child = parent;
  }
  return -1;
}

/** The element that draws `input`'s field, and the page's controls in it (see the top). */
export interface FieldParts {
  frame: HTMLElement;
  controls: HTMLElement[];
}

export function fieldParts(input: HTMLElement): FieldParts {
  if (!FIELD_FRAMES) return { frame: input, controls: [] };
  try {
    const ancestors: HTMLElement[] = [];
    for (
      let el = input.parentElement;
      el && ancestors.length < MAX_LEVELS && !STOP_TAGS.has(el.tagName);
      el = el.parentElement
    ) {
      ancestors.push(el);
    }
    const index = chooseFieldFrame(measure(input), ancestors.map(measure));
    const frame = index >= 0 ? (ancestors[index] ?? input) : input;
    return { frame, controls: controlsIn(frame === input ? input.parentElement : frame, input) };
  } catch {
    return { frame: input, controls: [] };
  }
}

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function isTransparent(color: string): boolean {
  const c = color.replace(/\s+/g, "").toLowerCase();
  return c === "" || c === "transparent" || c === "rgba(0,0,0,0)" || /\/0\)$/.test(c) || /,0\)$/.test(c);
}

function box(el: Element): Rect {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { left, top, width, height };
}

function measure(el: HTMLElement): FrameCandidate {
  const s = getComputedStyle(el);
  const sides = ["Top", "Right", "Bottom", "Left"] as const;
  const borders = sides.filter(
    (side) =>
      px(s.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 &&
      !["none", "hidden"].includes(s.getPropertyValue(`border-${side.toLowerCase()}-style`)) &&
      !isTransparent(s.getPropertyValue(`border-${side.toLowerCase()}-color`)),
  ).length;
  return {
    rect: box(el),
    tag: el.tagName,
    paddingTop: px(s.paddingTop),
    paddingBottom: px(s.paddingBottom),
    marginTop: px(s.marginTop),
    marginBottom: px(s.marginBottom),
    borders,
    shadow: s.boxShadow !== "none" && s.boxShadow !== "",
    filled: !isTransparent(s.backgroundColor) || (s.backgroundImage !== "none" && s.backgroundImage !== ""),
    hasText:
      Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim()) ||
      el.querySelector('[role="alert"]') !== null,
    childRects: Array.from(el.children, box).filter((r) => r.width > 0 && r.height > 0),
  };
}

/**
 * The page's own controls in `scope` that our icon should keep clear of: things that show, other
 * than the input and what holds it. Where they are is measured when the icon is placed (they move
 * with the field); which ones count is decided here, once in a while.
 */
function controlsIn(scope: Element | null, input: HTMLElement): HTMLElement[] {
  if (!scope) return [];
  const found: HTMLElement[] = [];
  let looked = 0;
  for (const el of scope.querySelectorAll<HTMLElement>("*")) {
    if (++looked > MAX_CONTROLS_SCAN) break;
    if (!(el instanceof HTMLElement) || el === input || el.contains(input) || input.contains(el)) continue;
    // something drawn inside an icon: the icon itself counts, not its parts
    if (el.parentElement?.closest("svg")) continue;
    if (shows(el)) found.push(el);
  }
  return found;
}

function shows(el: HTMLElement): boolean {
  const s = getComputedStyle(el);
  if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return false;
  const { width, height } = el.getBoundingClientRect();
  if (!(width > 0 && height > 0)) return false;
  // an empty, transparent placeholder (a slot for an icon that isn't there)
  if (el.tagName === "DIV" || el.tagName === "SPAN") {
    const transparent = isTransparent(s.backgroundColor) && s.backgroundImage === "none";
    const empty = el.childElementCount === 0 && !el.textContent?.trim();
    const pseudo =
      getComputedStyle(el, "::before").content !== "none" || getComputedStyle(el, "::after").content !== "none";
    if (transparent && empty && !pseudo) return false;
    // a container of other things: its children are looked at themselves
    if (transparent && el.childElementCount > 0) return false;
  }
  return true;
}
