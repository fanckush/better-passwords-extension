// Where an icon of ours goes at the end of a field, and how it looks (see field-icon.ts). Generic:
// nothing here knows what the icon is for. Pure, so every kind of field can be tested without a
// browser: the DOM side (fieldBox) only reads the field's box and style.
//
// "The field's box" is its frame: the element that draws it, which is the input itself or a box
// around a bare input (see field-frame.ts, the only place that guesses at that). Everything here
// is plain geometry on what it's given.

import type { Rect } from "./field-frame.ts";

/**
 * What decides an icon's layout: the field's frame (its border box, in viewport coordinates, its
 * borders, padding and corner), and the input's own font, colour and direction.
 */
export interface FieldBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Computed values, as getComputedStyle gives them ("16px", "50%", "rgb(32, 33, 36)"). */
  paddingLeft: string;
  paddingRight: string;
  borderLeftWidth: string;
  borderRightWidth: string;
  /** The corner on the icon's side: top-right, or top-left in a right-to-left field. */
  borderRadius: string;
  fontSize: string;
  color: string;
  direction: string;
}

export interface IconLayout {
  left: number;
  top: number;
  size: number;
  /** The field's own text colour, faded like a placeholder. */
  color: string;
  hoverColor: string;
}

const MIN_SIZE = 14;
const MAX_SIZE = 20;
/** The least room between the icon and the field's inner edge, even with no padding. */
const MIN_INSET = 6;
/** Room between the icon and a rounded corner's curve. */
const CURVE_GAP = 4;
/** When the field's text colour can't be used (transparent text over a custom overlay). */
const FALLBACK_COLOR = "light-dark(rgb(0 0 0), rgb(255 255 255))";

const px = (value: string): number => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

/** A computed radius ("24px", "50%", or "10px 20px" for an elliptical corner) as horizontal px. */
function radiusPx(value: string, width: number, height: number): number {
  const first = value.trim().split(/\s+/)[0] ?? "";
  const r = first.endsWith("%") ? (px(first) / 100) * width : px(first);
  // the browser shrinks radii that don't fit; past half the height the curve is a pill's end
  return Math.min(Math.max(r, 0), height / 2, width / 2);
}

function isTransparent(color: string): boolean {
  const c = color.replace(/\s+/g, "").toLowerCase();
  return c === "" || c === "transparent" || c === "rgba(0,0,0,0)" || /\/0\)$/.test(c) || /,0\)$/.test(c);
}

/**
 * An icon's place and look on `field`, or undefined where it doesn't fit or the field is off
 * screen. It sits at the end where text ends (the right, or the left in a right-to-left field),
 * inside the field's padding and clear of a rounded corner, centred vertically, and sized to the
 * field: about its font, never taller than half the field.
 */
export function fieldIconLayout(field: FieldBox, viewport: { width: number; height: number }): IconLayout | undefined {
  const { left, top, width, height } = field;
  if (top + height <= 0 || top >= viewport.height || left + width <= 0 || left >= viewport.width) return undefined;

  const size = Math.round(Math.min(Math.max(Math.min(height / 2, px(field.fontSize) * 1.25), MIN_SIZE), MAX_SIZE));
  // too small to hold it with some room around, or too narrow to leave room for text
  if (height < size + 4 || width < size * 3) return undefined;

  const rtl = field.direction === "rtl";
  const border = px(rtl ? field.borderLeftWidth : field.borderRightWidth);
  const padding = px(rtl ? field.paddingLeft : field.paddingRight);
  // how far the corner's curve reaches in at the icon's top and bottom edges
  const r = radiusPx(field.borderRadius, width, height);
  const dy = Math.max(r - (height - size) / 2, 0);
  const curve = r - Math.sqrt(Math.max(r * r - dy * dy, 0));
  const inset = Math.min(Math.max(padding, MIN_INSET, curve > 0 ? curve + CURVE_GAP : 0), width / 3);

  const base = isTransparent(field.color) ? FALLBACK_COLOR : field.color;
  return {
    left: rtl ? left + border + inset : left + width - border - inset - size,
    top: top + (height - size) / 2,
    size,
    color: `color-mix(in srgb, ${base} 55%, transparent)`,
    hoverColor: `color-mix(in srgb, ${base} 90%, transparent)`,
  };
}

/** Room between the icon and a control of the page's it moves past. */
const CONTROL_GAP = 4;
/** How many times the icon moves past controls (each move may land on another). */
const MAX_SHIFTS = 3;

/**
 * `layout` moved toward the field's start past the page's own controls at its end (`controls`:
 * their boxes now), or undefined if that would take it more than `maxShift` in, or it can't get
 * clear. Anything as wide as `maxShift` isn't a control at the end (a label, a wrapper): ignored.
 */
export function shiftPast(
  layout: IconLayout,
  controls: readonly Rect[],
  { rtl, maxShift }: { rtl: boolean; maxShift: number },
): IconLayout | undefined {
  const inRow = controls.filter(
    (c) =>
      c.width > 0 &&
      c.height > 0 &&
      c.width < maxShift &&
      c.top < layout.top + layout.size &&
      c.top + c.height > layout.top,
  );
  const hit = (left: number) =>
    inRow.find((c) => c.left < left + layout.size + CONTROL_GAP && c.left + c.width > left - CONTROL_GAP);
  let left = layout.left;
  for (let i = 0; i < MAX_SHIFTS; i++) {
    const control = hit(left);
    if (!control) break;
    left = rtl ? control.left + control.width + CONTROL_GAP : control.left - CONTROL_GAP - layout.size;
  }
  if (hit(left) || Math.abs(left - layout.left) > maxShift) return undefined;
  return left === layout.left ? layout : { ...layout, left };
}

/**
 * Reads what fieldIconLayout needs from a field on the page, drawn by `frame` (see field-frame.ts;
 * the field itself by default).
 */
export function fieldBox(field: HTMLElement, frame: HTMLElement = field): FieldBox {
  const style = getComputedStyle(field);
  const frameStyle = frame === field ? style : getComputedStyle(frame);
  const rect = frame.getBoundingClientRect();
  const rtl = style.direction === "rtl";
  let { paddingLeft, paddingRight } = frameStyle;
  if (frame !== field) {
    // the icon goes where the input's text ends, which may be short of the frame's own padding
    const input = field.getBoundingClientRect();
    if (rtl) {
      const textStart = input.left + px(style.borderLeftWidth) + px(style.paddingLeft);
      const inset = textStart - rect.left - px(frameStyle.borderLeftWidth);
      paddingLeft = `${Math.max(px(paddingLeft), inset)}px`;
    } else {
      const textEnd = input.right - px(style.borderRightWidth) - px(style.paddingRight);
      const inset = rect.right - px(frameStyle.borderRightWidth) - textEnd;
      paddingRight = `${Math.max(px(paddingRight), inset)}px`;
    }
  }
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    paddingLeft,
    paddingRight,
    borderLeftWidth: frameStyle.borderLeftWidth,
    borderRightWidth: frameStyle.borderRightWidth,
    borderRadius: rtl ? frameStyle.borderTopLeftRadius : frameStyle.borderTopRightRadius,
    fontSize: style.fontSize,
    color: style.color,
    direction: style.direction,
  };
}
