// What on a page may be an authenticator setup: an otpauth:// link, or an image the size and shape
// of a QR code. Cheap enough to look at whenever a code field gets focus: only a page with one is
// read (read-page.ts), which needs the QR code reader.

import { deepQueryAll } from "../autofill/shadow.ts";

export type SetupImage = HTMLImageElement | HTMLCanvasElement | SVGSVGElement;

/** A QR code is at least this big on screen, in CSS pixels, to be scanned with a phone. */
const MIN_SIZE = 72;
const MAX_SIZE = 1000;
/** A page has one or two: past this many squares (a photo grid), the rest aren't looked at. */
const MAX_IMAGES = 12;

export function setupLinks(doc: Document = document): string[] {
  return deepQueryAll<HTMLAnchorElement>(doc, "a[href]").flatMap((link) => {
    const href = link.getAttribute("href")?.trim() ?? "";
    return /^otpauth:/i.test(href) ? [href] : [];
  });
}

/** The images that may be a QR code: shown, and roughly square. */
export function setupImages(doc: Document = document): SetupImage[] {
  return deepQueryAll<SetupImage>(doc, "img, canvas, svg").filter(mayBeQrCode).slice(0, MAX_IMAGES);
}

function mayBeQrCode(image: SetupImage): boolean {
  const { width, height } = image.getBoundingClientRect();
  if (Math.min(width, height) < MIN_SIZE || Math.max(width, height) > MAX_SIZE) return false;
  if (Math.abs(width - height) > 0.2 * Math.max(width, height)) return false;
  return image.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
}

export function mayHaveSetup(doc: Document = document): boolean {
  return setupLinks(doc).length > 0 || setupImages(doc).length > 0;
}
