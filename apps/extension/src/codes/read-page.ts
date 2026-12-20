// Reads the authenticator setups a page shows: its otpauth:// links, then its QR codes. Runs in the
// page's frame, injected only when the user is in a code field or opens the popup on a page that may
// have one (docs/adding-codes.md). Only what's drawn already is read: an image is never asked for
// again, as a site may make a new key for each request.

import { type SetupImage, setupImages, setupLinks } from "./candidates.ts";
import { qrText } from "./qr.ts";
import { readSetup } from "./setup.ts";

export interface PageSetups {
  /** otpauth:// links, as the page has them. */
  uris: string[];
  /** An image that may be a QR code couldn't be read: it's from another site. */
  unreadable?: true;
}

export async function readPageSetups(doc: Document = document): Promise<PageSetups> {
  const uris = new Set(setupLinks(doc).filter(readSetup));
  let unreadable = false;
  for (const image of setupImages(doc)) {
    try {
      const uri = await imageText(image);
      if (uri && readSetup(uri)) uris.add(uri);
    } catch {
      unreadable = true;
    }
  }
  return { uris: [...uris], ...(unreadable ? { unreadable } : {}) };
}

/** Small QR codes are drawn larger for reading, huge ones smaller. */
const READ_SIZE = { min: 300, max: 900 };

/** The QR code's text. Throws when the browser won't let the image be read (another site's). */
async function imageText(image: SetupImage): Promise<string | undefined> {
  const source = image instanceof SVGSVGElement ? await svgImage(image) : image;
  // dark on transparent needs a light page behind it, light on transparent a dark one
  for (const background of ["#fff", "#000"]) {
    const { picture, transparent } = draw(source, background);
    const text = qrText(picture);
    if (text !== undefined || !transparent) return text;
  }
  return undefined;
}

function draw(source: HTMLImageElement | HTMLCanvasElement, background: string) {
  const own =
    source instanceof HTMLCanvasElement
      ? { width: source.width, height: source.height }
      : { width: source.naturalWidth, height: source.naturalHeight };
  const shown = own.width > 0 && own.height > 0 ? own : source.getBoundingClientRect();
  const longest = Math.max(shown.width, shown.height);
  // whole steps up keep the squares square
  const scale = longest < READ_SIZE.min ? Math.ceil(READ_SIZE.min / longest) : Math.min(1, READ_SIZE.max / longest);
  const width = Math.round(shown.width * scale);
  const height = Math.round(shown.height * scale);
  // the blank edge a QR code needs, which some sites leave to the page around it
  const edge = Math.round(Math.max(width, height) * 0.1);
  const canvas = document.createElement("canvas");
  canvas.width = width + 2 * edge;
  canvas.height = height + 2 * edge;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("no canvas");
  context.imageSmoothingEnabled = scale < 1;
  context.drawImage(source, edge, edge, width, height);
  const transparent = hasTransparency(context.getImageData(edge, edge, width, height).data);
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return { picture: context.getImageData(0, 0, canvas.width, canvas.height), transparent };
}

function hasTransparency(data: Uint8ClampedArray): boolean {
  for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 255) < 128) return true;
  return false;
}

/** An inline SVG as an image: a copy, with the colors the page's styles give it written in. */
async function svgImage(svg: SVGSVGElement): Promise<HTMLImageElement> {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const { width, height } = svg.getBoundingClientRect();
  if (!copy.hasAttribute("viewBox")) {
    const own = [svg.width.baseVal.value || width, svg.height.baseVal.value || height];
    copy.setAttribute("viewBox", `0 0 ${own[0]} ${own[1]}`);
  }
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  const shapes = "path, rect, polygon, circle, use, g";
  const originals = svg.querySelectorAll(shapes);
  copy.querySelectorAll(shapes).forEach((shape, i) => {
    const original = originals[i];
    if (!original) return;
    const { fill, stroke } = getComputedStyle(original);
    shape.setAttribute("fill", fill);
    shape.setAttribute("stroke", stroke);
    shape.removeAttribute("class");
    (shape as SVGElement).style.removeProperty("fill");
    (shape as SVGElement).style.removeProperty("stroke");
  });
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  await image.decode();
  return image;
}
