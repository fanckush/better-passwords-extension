// Staying signed in to icloud.com: what's remembered of the last sign-in, and what the hint in
// Apple's sign-in form points at.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRecord } from "../../src/aliases/icloud/session-record.ts";
import { signInHint } from "../../src/aliases/icloud/sign-in-hint.ts";

const DAY = 24 * 60 * 60_000;

describe("what's remembered of the sign-in", () => {
  let stored: Record<string, unknown>;
  let now: number;
  const record = () => new SessionRecord(() => now);

  beforeEach(() => {
    stored = {};
    now = 1_000 * DAY;
    vi.stubGlobal("browser", {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: structuredClone(stored[key]) }),
          set: async (items: object) => void Object.assign(stored, structuredClone(items)),
          remove: async (key: string) => void delete stored[key],
        },
      },
    });
  });

  it("is whether the last one was kept, after a restart and once it's over too", async () => {
    expect(await record().wasKept()).toBe(false);
    await record().found("kept");
    expect(await record().wasKept()).toBe(true);
    await record().found("ended");
    expect(await record().wasKept()).toBe(true);
    await record().found("until-quit");
    expect(await record().wasKept()).toBe(false);
  });

  it("makes a kept one due a week after its last check", async () => {
    await record().found("kept");
    now += 6 * DAY;
    expect(await record().isDue()).toBe(false);
    now += DAY;
    expect(await record().isDue()).toBe(true);
    await record().found("kept");
    expect(await record().isDue()).toBe(false);
  });

  it.each(["until-quit", "ended"] as const)("never makes one due that is %s", async (signIn) => {
    await record().found("kept");
    await record().found(signIn);
    now += 60 * DAY;
    expect(await record().isDue()).toBe(false);
  });

  it("is nothing for someone who was never signed in, or once cleared", async () => {
    await record().found("ended");
    expect(stored).toEqual({});
    await record().found("kept");
    await record().clear();
    expect(stored).toEqual({});
  });

  it("holds a yes or no and a time, nothing else", async () => {
    await record().found("kept");
    expect(stored).toEqual({ icloudSignIn: { kept: true, checkedAt: now } });
  });
});

describe("the hint in Apple's sign-in form", () => {
  // happy-dom lays nothing out: elements have a size unless marked collapsed
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return new DOMRect(0, 0, this.hasAttribute("data-collapsed") ? 0 : 100, 20);
    });
  });
  const said = (html: string) => {
    document.body.innerHTML = html;
    return signInHint()?.say;
  };
  const EMAIL = '<input id="account_name_text_field">';
  const PASSKEY = '<button id="swp">Sign in with Passkey</button>';
  const KEEP = '<input id="remember-me" type="checkbox">';

  it("says to use the password where a passkey is offered", () => {
    expect(said(EMAIL + PASSKEY)).toBe("use-password");
    expect(said(EMAIL)).toBeUndefined();
    expect(said(`${EMAIL}<div aria-hidden="true">${PASSKEY}</div>`)).toBeUndefined();
  });

  it("points at the checkbox once it shows, until it's ticked", () => {
    expect(said(EMAIL + KEEP)).toBe("keep-signed-in");
    expect(said(EMAIL + PASSKEY + KEEP)).toBe("keep-signed-in");
    (document.querySelector("#remember-me") as HTMLInputElement).checked = true;
    expect(signInHint()).toBeUndefined();
  });

  it("doesn't point at a checkbox that isn't shown yet", () => {
    expect(said(EMAIL + PASSKEY + KEEP.replace(">", " data-collapsed>"))).toBe("use-password");
  });

  it("says nothing on a form it doesn't know", () => {
    expect(said('<input name="email"><button>Continue</button>')).toBeUndefined();
  });
});
