import { describe, expect, it } from "vitest";
import { boxThrough } from "../../src/autofill/hosted-menus.ts";

/** A stand-in iframe: its box in its own document, its border and padding. */
function frame({ left = 0, top = 0, width = 600, height = 65, border = 0, padding = 0, connected = true } = {}) {
  const style = { paddingLeft: `${padding}px`, paddingTop: `${padding}px` };
  return {
    isConnected: connected,
    clientLeft: border,
    clientTop: border,
    getBoundingClientRect: () => ({ left, top, width, height }),
    ownerDocument: { defaultView: { getComputedStyle: () => style } },
  } as unknown as HTMLIFrameElement;
}

const view = { width: 600, height: 65 };

describe("boxThrough", () => {
  it("moves a field by its iframe's content box", () => {
    const box = boxThrough(
      [frame({ left: 10, top: 40, border: 2, padding: 3 })],
      { left: 8, top: 17, width: 200, height: 30 },
      view,
    );
    expect(box).toEqual({ left: 23, top: 62, width: 200, height: 30, hidden: false });
  });

  it("adds up nested iframes", () => {
    const path = [frame({ left: 0, top: 40, border: 3, padding: 5 }), frame({ left: 10, top: 10 })];
    const box = boxThrough(path, { left: 8, top: 17, width: 200, height: 30 }, view);
    expect(box).toMatchObject({ left: 26, top: 75 });
  });

  it("hides the menu while the field is out of its frame's view", () => {
    const path = [frame()];
    expect(boxThrough(path, { left: 8, top: -40, width: 200, height: 30 }, view)?.hidden).toBe(true);
    expect(boxThrough(path, { left: 8, top: 70, width: 200, height: 30 }, view)?.hidden).toBe(true);
    expect(boxThrough(path, { left: 8, top: 50, width: 200, height: 30 }, view)?.hidden).toBe(false);
  });

  it("hides the menu while the iframe isn't drawn", () => {
    expect(
      boxThrough([frame({ width: 0, height: 0 })], { left: 8, top: 17, width: 200, height: 30 }, view)?.hidden,
    ).toBe(true);
  });

  it("has no box once an iframe is gone, which closes the menu", () => {
    expect(
      boxThrough([frame({ connected: false })], { left: 8, top: 17, width: 200, height: 30 }, view),
    ).toBeUndefined();
  });
});
