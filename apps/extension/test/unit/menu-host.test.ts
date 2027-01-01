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

/** A menu shown for a field 24px tall at `top`, which a test moves; `menuTop` is where the menu is. */
function shownMenu(top = 100) {
  const field = { left: 20, top, width: 200, height: 24 };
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

  // the field's :focus style is gone before anyone hears that it lost focus (report of a router's sign-in)
  it("stays where it was seen when the field shrinks as it loses focus", () => {
    const { host, field, menuTop } = shownMenu();
    field.height = 22;
    host.fieldLeft();
    vi.advanceTimersByTime(300);
    expect(menuTop()).toBe(100 + UNDER);
  });

  it("isn't kept in place by a page that makes its field lose focus over and over", () => {
    const { host, field, menuTop } = shownMenu();
    host.fieldLeft();
    field.top = 106;
    vi.advanceTimersByTime(300);
    host.fieldLeft();
    vi.advanceTimersByTime(220);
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

describe("a menu that carries out a choice", () => {
  // a page that takes the focus back, and a password that takes a while (Touch ID, a slow helper)
  it("stays where it is until it's done, however long that takes", () => {
    const { host, field, menuTop } = shownMenu();
    host.fieldLeft();
    host.resize(80, true);
    field.top = 106;
    vi.advanceTimersByTime(5_000);
    expect(menuTop()).toBe(100 + UNDER);
    host.resize(80);
    expect(menuTop()).toBe(106 + UNDER);
  });

  const room = 110;
  const lowField = () => window.innerHeight - room - UNDER;

  // choosing a verification code adds a note to the menu, right before the choice is checked
  it("stays on its side of the field, cut to the room there, then goes where it fits", () => {
    const { host, menuTop } = shownMenu(lowField());
    const under = menuTop();
    expect(under).toBe(lowField() + UNDER);
    host.fieldLeft();
    host.resize(150, true);
    expect(menuTop()).toBe(under);
    expect(Number.parseFloat(host.element.style.height)).toBeLessThan(room);
    // done, and it has something to say
    host.resize(150);
    expect(menuTop()).toBeLessThan(lowField());
  });
});
