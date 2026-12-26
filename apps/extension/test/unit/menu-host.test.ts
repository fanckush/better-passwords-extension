import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MenuHost, type MenuSession } from "../../src/autofill/menu-host.ts";

// happy-dom has no popovers: opening one is all the host needs here
vi.mock("../../src/autofill/top-layer.ts", () => ({
  showInTopLayer: (host: HTMLElement) => void document.documentElement.append(host),
  onTopLayerChange: () => () => {},
}));

beforeEach(() => void vi.useFakeTimers({ toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"] }));
afterEach(() => {
  vi.useRealTimers();
  document.querySelector("app-autofill-menu")?.remove();
});

/** A menu shown under a field 24px tall at `top`, which a test moves; `menuTop` is where the menu is. */
function shownMenu() {
  const field = { left: 20, top: 100, width: 200, height: 24 };
  // nor can it load the menu page, whose frame goes in here
  vi.spyOn(ShadowRoot.prototype, "replaceChildren").mockImplementation(() => {});
  const host = new MenuHost();
  const session: MenuSession = { placed: () => {}, closed: () => {} };
  const open = () => host.open("", "light", { box: () => ({ ...field }), spot: () => undefined }, session);
  open();
  host.resize(80);
  return { host, field, open, menuTop: () => Number.parseFloat(host.element.style.top) };
}

const UNDER = 24 + 4;

describe("a menu whose field moves", () => {
  it("follows it", () => {
    const { field, menuTop } = shownMenu();
    field.top = 106;
    vi.advanceTimersByTime(50);
    expect(menuTop()).toBe(106 + UNDER);
  });

  // a page that moves its field as it's left, and takes the focus back at once (report of
  // candidat.francetravail.fr, in Firefox): the menu moved from under the click, and refused to fill
  it("stays for a moment once the field has lost focus, then follows it again", () => {
    const { host, field, menuTop } = shownMenu();
    host.fieldLeft();
    field.top = 106;
    vi.advanceTimersByTime(480);
    expect(menuTop()).toBe(100 + UNDER);
    vi.advanceTimersByTime(50);
    expect(menuTop()).toBe(106 + UNDER);
  });

  it("isn't kept in place by a page that makes its field lose focus over and over", () => {
    const { host, field, menuTop } = shownMenu();
    host.fieldLeft();
    field.top = 106;
    vi.advanceTimersByTime(300);
    host.fieldLeft();
    vi.advanceTimersByTime(210);
    host.fieldLeft();
    expect(menuTop()).toBe(106 + UNDER);
  });

  it("starts afresh when it opens again", () => {
    const { host, field, open, menuTop } = shownMenu();
    host.fieldLeft();
    field.top = 106;
    open();
    expect(menuTop()).toBe(106 + UNDER);
  });
});
