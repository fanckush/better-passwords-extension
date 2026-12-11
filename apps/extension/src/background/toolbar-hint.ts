// Chromium: an open lock on the toolbar icon on local http sign-in pages (docs/local-http.md). The
// extension can't run on a page it isn't allowed on, so nothing in the page can point to the popup;
// declarativeContent lets the browser itself check the address and the password field, and change
// the icon, without our code running there. Firefox has no declarativeContent.

import { OPEN_LOCK } from "../ui/icons.ts";

/**
 * Local http pages, matched against the address's origin and path (RE2): private and shared IPv4,
 * private IPv6, and names under a local suffix. One-word names are left out: they can't be told
 * from localhost here, which needs no hint. url-policy.ts's isLocalHost decides what's offered.
 */
export const LOCAL_HTTP_PAGE =
  "^http://(" +
  [
    String.raw`10\.\d+\.\d+\.\d+`,
    String.raw`172\.(1[6-9]|2\d|3[01])\.\d+\.\d+`,
    String.raw`192\.168\.\d+\.\d+`,
    String.raw`169\.254\.\d+\.\d+`,
    String.raw`100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+`,
    String.raw`\[f[cd][0-9a-f]{2}:[0-9a-f:.]*\]`,
    String.raw`\[fe[89ab][0-9a-f]:[0-9a-f:.]*\]`,
    String.raw`[^/:]+\.(local|lan|home|home\.arpa|internal|localdomain|ts\.net)`,
  ].join("|") +
  String.raw`)(:\d+)?/`;

/** The toolbar icon with an open lock in its corner, at `size` pixels. */
async function markedIcon(size: 16 | 32): Promise<ImageData> {
  const response = await fetch(browser.runtime.getURL(`/icon/${size}.png`));
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.drawImage(bitmap, 0, 0, size, size);
  // a dark disc with a light ring, so it reads on light and dark toolbars alike
  const radius = size * 0.3;
  const center = size - radius;
  context.beginPath();
  context.arc(center, center, radius, 0, Math.PI * 2);
  context.fillStyle = "#ffffff";
  context.fill();
  context.beginPath();
  context.arc(center, center, radius - Math.max(1, size / 16), 0, Math.PI * 2);
  context.fillStyle = "#5f6368";
  context.fill();
  // the glyph is drawn on a 24-unit grid
  const glyph = radius * 1.2;
  context.save();
  context.translate(center - glyph / 2, center - glyph / 2);
  context.scale(glyph / 24, glyph / 24);
  context.fillStyle = "#ffffff";
  context.fill(new Path2D(OPEN_LOCK), "evenodd");
  context.restore();
  return context.getImageData(0, 0, size, size);
}

/** Sets the rule up again (rules outlive restarts; an update may change them). */
export async function addInsecurePageHint(): Promise<void> {
  const declarativeContent = (browser as { declarativeContent?: typeof Browser.declarativeContent }).declarativeContent;
  if (!declarativeContent) return;
  const imageData = { 16: await markedIcon(16), 32: await markedIcon(32) };
  const rules = declarativeContent.onPageChanged as unknown as {
    removeRules(ids: undefined, done: () => void): void;
    addRules(rules: object[], done: () => void): void;
  };
  await new Promise<void>((done) => rules.removeRules(undefined, done));
  await new Promise<void>((done) =>
    rules.addRules(
      [
        {
          conditions: [
            new declarativeContent.PageStateMatcher({
              pageUrl: { schemes: ["http"], originAndPathMatches: LOCAL_HTTP_PAGE },
              css: ["input[type='password']"],
            }),
          ],
          actions: [new declarativeContent.SetIcon({ imageData })],
        },
      ],
      done,
    ),
  );
}
