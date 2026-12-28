// Original glyphs, drawn on a 24-unit grid, shared by the menu and the popup.

const SVG_NS = "http://www.w3.org/2000/svg";
export function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG_NS, "path");
  p.setAttribute("d", path);
  p.setAttribute("fill", "currentColor");
  p.setAttribute("fill-rule", "evenodd");
  svg.append(p);
  return svg;
}
/**
 * An SVG from fixed markup of the caller's own (never page or user content). Parsed as its own
 * document rather than set through innerHTML, which Firefox's add-on linter rejects.
 */
export function svgMarkup(viewBox: string, markup: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${SVG_NS}" viewBox="${viewBox}" aria-hidden="true">${markup}</svg>`,
    "image/svg+xml",
  );
  return document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
}
export const CHEVRON_BACK =
  "M15.03 4.97a.75.75 0 0 1 0 1.06L9.06 12l5.97 5.97a.75.75 0 1 1-1.06 1.06l-6.5-6.5a.75.75 0 0 1 0-1.06l6.5-6.5a.75.75 0 0 1 1.06 0Z";
export const CHEVRON_FORWARD =
  "M8.97 4.97a.75.75 0 0 1 1.06 0l6.5 6.5a.75.75 0 0 1 0 1.06l-6.5 6.5a.75.75 0 1 1-1.06-1.06L14.94 12 8.97 6.03a.75.75 0 0 1 0-1.06Z";
export const CHEVRON_DOWN =
  "M4.97 8.97a.75.75 0 0 1 1.06 0L12 14.94l5.97-5.97a.75.75 0 1 1 1.06 1.06l-6.5 6.5a.75.75 0 0 1-1.06 0l-6.5-6.5a.75.75 0 0 1 0-1.06Z";
export const SHIELD =
  "M11.7 2.08a.75.75 0 0 1 .6 0l7.5 3.2a.75.75 0 0 1 .45.69v5.3c0 4.9-3.2 9.05-8.05 10.67a.75.75 0 0 1-.4 0C6.95 20.32 3.75 16.17 3.75 11.27v-5.3a.75.75 0 0 1 .45-.69l7.5-3.2Z";
/** A safe with a dial, on its feet: Strongbox's tile (an original glyph, not its logo). */
export const SAFE =
  "M6 4h12a2.5 2.5 0 0 1 2.5 2.5V17a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V6.5A2.5 2.5 0 0 1 6 4Zm6 4.5a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5Zm0 2.15a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2ZM6 19.5h2.5V21a.5.5 0 0 1-.5.5H6.5A.5.5 0 0 1 6 21v-1.5Zm9.5 0H18V21a.5.5 0 0 1-.5.5H16a.5.5 0 0 1-.5-.5v-1.5Z";
export const KEY =
  "M12 1.75a5.25 5.25 0 0 1 1.5 10.28v1.72h1.9a.6.6 0 0 1 .6.6v1.3a.6.6 0 0 1-.6.6h-1.9v.75h1.4a.6.6 0 0 1 .6.6v1.3a.6.6 0 0 1-.6.6h-1.4v.6a.8.8 0 0 1-.23.56l-.7.7a.8.8 0 0 1-1.14 0l-.7-.7a.8.8 0 0 1-.23-.56v-8.15A5.25 5.25 0 0 1 12 1.75Zm0 2.25a1.75 1.75 0 1 0 0 3.5 1.75 1.75 0 0 0 0-3.5Z";
export const LOCK =
  "M12 2a5 5 0 0 1 5 5v2.5h.5a2 2 0 0 1 2 2V20a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-8.5a2 2 0 0 1 2-2H7V7a5 5 0 0 1 5-5Zm0 1.75A3.25 3.25 0 0 0 8.75 7v2.5h6.5V7A3.25 3.25 0 0 0 12 3.75Z";
/** A field with three dots: a code, entered. */
export const CODE =
  "M5 6h14a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Zm2.5 4.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm4.5 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm4.5 0a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Z";
/** LOCK with its shackle open: a page that isn't secure (docs/local-http.md). */
export const OPEN_LOCK =
  "M17.5 9.5a2 2 0 0 1 2 2V20a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-8.5a2 2 0 0 1 2-2h11ZM17 9.5V7A5 5 0 0 0 7 7v.75a.875.875 0 0 0 1.75 0V7a3.25 3.25 0 0 1 6.5 0v2.5H17Z";
/** Three lines: a handle a row is dragged by. */
export const GRIP =
  "M4.75 7h14.5a.75.75 0 0 1 0 1.5H4.75a.75.75 0 0 1 0-1.5Zm0 4.25h14.5a.75.75 0 0 1 0 1.5H4.75a.75.75 0 0 1 0-1.5Zm0 4.25h14.5a.75.75 0 0 1 0 1.5H4.75a.75.75 0 0 1 0-1.5Z";
/** A flag on its pole: reporting a page. */
export const FLAG =
  "M5.75 2.75a.75.75 0 0 1 .75.75v.75h11.6a.9.9 0 0 1 .77 1.36L16.7 9.25l2.17 3.64a.9.9 0 0 1-.77 1.36H6.5v6.25a.75.75 0 0 1-1.5 0v-17a.75.75 0 0 1 .75-.75Zm.75 3v7h9.7l-1.76-2.96a1.1 1.1 0 0 1 0-1.08l1.76-2.96H6.5Z";
export const CHECK =
  "M12 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19Zm4.03 6.22a.75.75 0 0 0-1.06.03l-4.2 4.5-1.74-1.74a.75.75 0 1 0-1.06 1.06l2.29 2.29a.75.75 0 0 0 1.08-.02l4.72-5.06a.75.75 0 0 0-.03-1.06Z";
export const PERSON =
  "M12 3.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 1.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5ZM4.5 19.25c0-3.2 3.36-5.5 7.5-5.5s7.5 2.3 7.5 5.5a.75.75 0 0 1-1.5 0c0-2.1-2.5-4-6-4s-6 1.9-6 4a.75.75 0 0 1-1.5 0Z";
export const ENVELOPE =
  "M4.5 5h15A2.5 2.5 0 0 1 22 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 16.5v-9A2.5 2.5 0 0 1 4.5 5Zm-.75 2.2v9.3c0 .41.34.75.75.75h15c.41 0 .75-.34.75-.75V7.2l-7.68 5.6a1.1 1.1 0 0 1-1.3 0L3.75 7.2Zm1.45-.45L12 11.7l6.8-4.95H5.2Z";
export const PLUS =
  "M12 4.5a.8.8 0 0 1 .8.8v5.9h5.9a.8.8 0 0 1 0 1.6h-5.9v5.9a.8.8 0 0 1-1.6 0v-5.9H5.3a.8.8 0 0 1 0-1.6h5.9V5.3a.8.8 0 0 1 .8-.8Z";
export const REFRESH =
  "M12 4.5a7.5 7.5 0 0 1 6.9 4.55V6.25a.75.75 0 0 1 1.5 0v4.5a.75.75 0 0 1-.75.75h-4.5a.75.75 0 0 1 0-1.5h2.62A6 6 0 1 0 18 12a.75.75 0 0 1 1.5 0A7.5 7.5 0 1 1 12 4.5Z";
export const CANCEL =
  "M6.47 6.47a.75.75 0 0 1 1.06 0L12 10.94l4.47-4.47a.75.75 0 1 1 1.06 1.06L13.06 12l4.47 4.47a.75.75 0 1 1-1.06 1.06L12 13.06l-4.47 4.47a.75.75 0 0 1-1.06-1.06L10.94 12 6.47 7.53a.75.75 0 0 1 0-1.06Z";
export const EYE =
  "M12 5c4.6 0 8.5 2.9 10 7-1.5 4.1-5.4 7-10 7S3.5 16.1 2 12c1.5-4.1 5.4-7 10-7Zm0 1.75c-3.6 0-6.7 2.1-8.1 5.25 1.4 3.15 4.5 5.25 8.1 5.25s6.7-2.1 8.1-5.25C18.7 8.85 15.6 6.75 12 6.75Zm0 1.75a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z";
/** Two sheets, the front one whole. */
export const COPY =
  "M10.5 8h7a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 8 17.5v-7A2.5 2.5 0 0 1 10.5 8Zm0 1.75a.75.75 0 0 0-.75.75v7c0 .41.34.75.75.75h7c.41 0 .75-.34.75-.75v-7a.75.75 0 0 0-.75-.75h-7ZM6.5 4h7A2.5 2.5 0 0 1 16 6.5h-1.75a.75.75 0 0 0-.75-.75h-7a.75.75 0 0 0-.75.75v7c0 .41.34.75.75.75V16A2.5 2.5 0 0 1 4 13.5v-7A2.5 2.5 0 0 1 6.5 4Z";
export const OPEN =
  "M6.5 3.5h11a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3Zm0 1.75c-.69 0-1.25.56-1.25 1.25v11c0 .69.56 1.25 1.25 1.25h11c.69 0 1.25-.56 1.25-1.25v-11c0-.69-.56-1.25-1.25-1.25h-11Zm3.25 3.5h5a.75.75 0 0 1 .75.75v5a.75.75 0 0 1-1.5 0v-3.19l-4.47 4.47a.75.75 0 0 1-1.06-1.06l4.47-4.47H9.75a.75.75 0 0 1 0-1.5Z";
/** A stopwatch: verification codes. */
export const TIMER =
  "M9.75 1.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM11.25 3.25h1.5v2h-1.5ZM12 5.25a8.25 8.25 0 1 1 0 16.5 8.25 8.25 0 0 1 0-16.5Zm0 1.75a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM12 9a.75.75 0 0 1 .75.75v3.75a.75.75 0 0 1-1.5 0V9.75A.75.75 0 0 1 12 9Z";
/** A warning triangle: a suggested password the site's rules made weaker than usual. */
export const WARNING =
  "M10.27 3.5a2 2 0 0 1 3.46 0l8.2 14.25a2 2 0 0 1-1.73 3H3.8a2 2 0 0 1-1.73-3L10.27 3.5ZM11.1 8.5h1.8l-.3 6h-1.2l-.3-6Zm.9 7.5a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Z";
/** Three dots: anything else. */
export const MORE =
  "M5.5 10.25a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5Zm6.5 0a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5Zm6.5 0a1.75 1.75 0 1 1 0 3.5 1.75 1.75 0 0 1 0-3.5Z";
/** A person with a key: a passkey. */
export const PASSKEY =
  "M9 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm0 1.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5ZM2 19.25c0-3 3.1-5.25 7-5.25 1.1 0 2.15.18 3.08.5a.75.75 0 0 1-.5 1.42A7.6 7.6 0 0 0 9 15.5c-3.3 0-5.5 1.8-5.5 3.75a.75.75 0 0 1-1.5 0ZM18 6.75a3.25 3.25 0 0 1 .75 6.41V14h1a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-.5.5h-1v1h.75a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-.5.5h-.75v.75a.75.75 0 0 1-1.5 0v-6.59A3.25 3.25 0 0 1 18 6.75Zm0 1.75a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Z";
/** A contact card: the browser's saved addresses. */
export const CONTACT_CARD =
  "M4.5 4.5h15A2.5 2.5 0 0 1 22 7v10a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17V7a2.5 2.5 0 0 1 2.5-2.5Zm0 1.75a.75.75 0 0 0-.75.75v10c0 .41.34.75.75.75h15c.41 0 .75-.34.75-.75V7a.75.75 0 0 0-.75-.75h-15ZM8.5 8a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm-3.5 8.25c0-1.6 1.6-2.75 3.5-2.75s3.5 1.15 3.5 2.75a.5.5 0 0 1-.5.5h-6a.5.5 0 0 1-.5-.5ZM14 9.25h4a.75.75 0 0 1 0 1.5h-4a.75.75 0 0 1 0-1.5Zm0 3.5h4a.75.75 0 0 1 0 1.5h-4a.75.75 0 0 1 0-1.5Z";
/** A payment card, with its stripe. */
export const PAYMENT_CARD =
  "M4.5 4.5h15A2.5 2.5 0 0 1 22 7v10a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17V7a2.5 2.5 0 0 1 2.5-2.5Zm-.75 6.5v6c0 .41.34.75.75.75h15c.41 0 .75-.34.75-.75v-6H3.75Zm.75-4.75a.75.75 0 0 0-.75.75v1h16.5V7a.75.75 0 0 0-.75-.75h-15ZM6 14.25h4a.75.75 0 0 1 0 1.5H6a.75.75 0 0 1 0-1.5Z";
/** Two sliders: settings. */
export const SETTINGS =
  "M15.25 4.5a3.25 3.25 0 0 1 3.16 2.5h1.84a.75.75 0 0 1 0 1.5h-1.84a3.25 3.25 0 0 1-6.32 0H3.75a.75.75 0 0 1 0-1.5h8.34a3.25 3.25 0 0 1 3.16-2.5Zm0 1.6a1.65 1.65 0 1 0 0 3.3 1.65 1.65 0 0 0 0-3.3ZM8.75 13a3.25 3.25 0 0 1 3.16 2.5h8.34a.75.75 0 0 1 0 1.5h-8.34a3.25 3.25 0 0 1-6.32 0H3.75a.75.75 0 0 1 0-1.5h1.84A3.25 3.25 0 0 1 8.75 13Zm0 1.6a1.65 1.65 0 1 0 0 3.3 1.65 1.65 0 0 0 0-3.3Z";
/** A magnifying glass. */
export const SEARCH =
  "M10.75 3.5a7.25 7.25 0 0 1 5.66 11.78l3.87 3.86a.8.8 0 0 1-1.14 1.14l-3.86-3.87A7.25 7.25 0 1 1 10.75 3.5Zm0 1.6a5.65 5.65 0 1 0 0 11.3 5.65 5.65 0 0 0 0-11.3Z";
