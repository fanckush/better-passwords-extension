import { describe, expect, it } from "vitest";
import { MENU_NONCES_PER_TAB, MenuNonces } from "../../src/background/menu-nonces.ts";

function counter() {
  let n = 0;
  return new MenuNonces(() => `n${++n}`);
}

describe("MenuNonces", () => {
  it("are random and unguessable by default", () => {
    const nonces = new MenuNonces();
    const a = nonces.issue(1, 0);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(nonces.issue(1, 0)).not.toBe(a);
  });

  it("are the tab's own: another tab's nonce opens nothing", () => {
    const nonces = counter();
    const nonce = nonces.issue(1, 0);
    expect(nonces.isMenu(1, nonce)).toBe(true);
    expect(nonces.isMenu(2, nonce)).toBe(false);
    expect(nonces.isMenu(1, "n99")).toBe(false);
    expect(nonces.isMenu(1, undefined)).toBe(false);
    expect(nonces.isMenu(1, { toString: () => nonce })).toBe(false);
  });

  it("keep only the tab's newest menus", () => {
    const nonces = counter();
    const first = nonces.issue(1, 0);
    for (let i = 0; i < MENU_NONCES_PER_TAB; i++) nonces.issue(1, 0);
    expect(nonces.isMenu(1, first)).toBe(false);
    expect(nonces.isMenu(1, `n${MENU_NONCES_PER_TAB + 1}`)).toBe(true);
  });

  it("say which frame a menu's field is in, the page's without a known nonce", () => {
    const nonces = counter();
    const nonce = nonces.issue(1, 5);
    expect(nonces.fieldFrame(1, nonce)).toBe(5);
    expect(nonces.fieldFrame(1, undefined)).toBe(0);
  });

  it("let the page draw only a menu issued to the frame asking, never its own", () => {
    const nonces = counter();
    const forFrame = nonces.issue(1, 5);
    const forPage = nonces.issue(1, 0);
    expect(nonces.host(1, forFrame, 6)).toBe(false);
    expect(nonces.host(1, forPage, 0)).toBe(false);
    expect(nonces.hostedFor(1, forFrame, 0)).toBeUndefined();
    expect(nonces.host(1, forFrame, 5)).toBe(true);
    // what happened to it is the page's to say, and goes to the frame it's for
    expect(nonces.hostedFor(1, forFrame, 5)).toBeUndefined();
    expect(nonces.hostedFor(1, forFrame, 0)).toBe(5);
  });

  it("remember each menu's own frame once it asks, for Firefox's messages", () => {
    const nonces = counter();
    const a = nonces.issue(1, 0);
    const b = nonces.issue(1, 2);
    nonces.issue(2, 0);
    expect([...nonces.menuFrames()]).toEqual([]);
    nonces.menuAsked(1, a, 7);
    nonces.menuAsked(1, b, 7);
    nonces.menuAsked(1, "unknown", 9);
    expect([...nonces.menuFrames()]).toEqual([[1, 7]]);
    expect(nonces.menuFrameFor(1, b, 2)).toBe(7);
    // only the frame it was issued to talks to it
    expect(nonces.menuFrameFor(1, b, 0)).toBeUndefined();
  });

  it("go with the tab", () => {
    const nonces = counter();
    const nonce = nonces.issue(1, 0);
    nonces.tabClosed(1);
    expect(nonces.isMenu(1, nonce)).toBe(false);
  });
});
