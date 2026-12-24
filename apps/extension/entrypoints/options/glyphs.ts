// The settings tab's glyphs: original outlines on a 24-unit grid, one per page and per kind of setting.

import { svgMarkup } from "@/src/ui/icons.ts";

const GLYPHS = {
  /** A field, and a pointer clicking in it. */
  autofill:
    '<path d="M9 16H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3M7 9.5v3"/><path d="m12 11 8.5 3.4-3.7 1.4-1.4 3.7Z"/>',
  /** Down into a tray. */
  saving: '<path d="M12 4v10M8 10.5l4 4 4-4M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  accounts:
    '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 19.5c0-3.3 2.9-5.5 6.5-5.5s6.5 2.2 6.5 5.5M15.5 5.3a3.5 3.5 0 0 1 0 6.4M18 14.6c2.1.8 3.5 2.6 3.5 4.9"/>',
  security:
    '<path d="m12 3 7.5 3v5.5c0 4.6-3 8-7.5 9.5-4.5-1.5-7.5-4.9-7.5-9.5V6Z"/><path d="m8.8 12 2.3 2.3 4.2-4.4"/>',
  browser: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M3 9.5h18M6.5 7h.01M9.5 7h.01"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.8 2.1c-.8.5-1.3 1-1.3 1.9M12 16.7h.01"/>',
  key: '<circle cx="8" cy="16" r="4"/><path d="m11 13 8.5-8.5M15.5 8.5l3 3M18.5 5.5l2 2"/>',
  code: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M8 12h.01M12 12h.01M16 12h.01"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 14.5h3"/>',
  sparkle:
    '<path d="M10 6.5c.8 3.7 2 4.9 5.5 5.5-3.5.6-4.7 1.8-5.5 5.5-.8-3.7-2-4.9-5.5-5.5 3.5-.6 4.7-1.8 5.5-5.5ZM18 4v4M16 6h4M18 16.5v3M16.5 18h3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7.5 8 5.5 8-5.5"/>',
  contact:
    '<rect x="4" y="4" width="16" height="16" rx="2.5"/><circle cx="12" cy="10.5" r="2.3"/><path d="M8 16.5c.5-1.7 2-2.6 4-2.6s3.5.9 4 2.6"/>',
  passkey:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 19c0-3 2.9-5 6.5-5 1 0 2 .2 2.8.5"/><circle cx="17.5" cy="12" r="2.5"/><path d="M17.5 14.5V20l1.5-1.2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  finger:
    '<path d="M6 11a6 6 0 0 1 12 0v2M9 11.5a3 3 0 0 1 6 0c0 3-.4 5.5-1.3 8M12 11.5c0 3-.6 5.7-2 8M6 14c0 1.5-.2 2.8-.8 4M17.7 16c-.1 1-.3 2-.6 3"/>',
  timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 1.5M9.5 2.5h5"/>',
  bug: '<path d="M6 21V4M6 5h12l-2.5 4L18 13H6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.7h.01"/>',
} as const;

export type Glyph = keyof typeof GLYPHS;

export function glyph(name: Glyph): SVGSVGElement {
  return svgMarkup(
    "0 0 24 24",
    `<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[name]}</g>`,
  );
}
