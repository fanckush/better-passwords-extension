// The inline menu, run as it is against a fake background (see support/page.ts). What its field
// does (typing, ↓) reaches it as the messages our content script sends; the real relay, the frame
// and its size on the page are the e2e tests'.

import { afterEach, describe, expect, it } from "vitest";
import type { EmailSuggestions } from "../../src/messages.ts";
import { words } from "../support/messages.ts";
import {
  type Answer,
  appleBackground,
  choose,
  closePage,
  menuHash,
  menuMessage,
  menuShown,
  openPage,
  option,
  PAIRING_CODE,
  settle,
  text,
} from "../support/page.ts";

afterEach(closePage);

const login = (username: string) => ({ ref: `apple:${username}`, account: "apple", username });
const VAULT = [login("alice@example.com"), login("alex@example.com"), login("bob@example.com")];

function unlockedWith(more: Answer) {
  return appleBackground({ state: "unlocked", more }).answer;
}

const logins = (list = VAULT, chosen?: string) =>
  unlockedWith((request) =>
    request.type === "list-logins"
      ? { hostname: "example.com", logins: list, ...(chosen ? { chosen } : {}) }
      : request.type === "fill-from-menu"
        ? { result: "filled" }
        : undefined,
  );

const filter = async (page: Awaited<ReturnType<typeof openPage>>, query: string, asked = false) => {
  menuMessage(page, { type: "menu-filter", query, asked });
  await settle();
};

describe("a login field's menu", () => {
  it("narrows to the logins what's typed starts, out of the way when none, and fills the one chosen", async () => {
    const page = await openPage("menu", logins(), { search: menuHash() });
    expect(text()).toContain("bob@example.com");
    await filter(page, "AL");
    expect(text()).toContain("alice@example.com");
    expect(text()).toContain("alex@example.com");
    expect(text()).not.toContain("bob@example.com");
    await filter(page, "alx");
    expect(menuShown(page)).toBe(false);
    await filter(page, "al");
    expect(menuShown(page)).toBe(true);
    choose(option("alex@example.com"));
    await settle();
    expect(page.requests).toContainEqual(
      expect.objectContaining({ type: "fill-from-menu", ref: "apple:alex@example.com" }),
    );
  });

  it("ignores a click no person made", async () => {
    const page = await openPage("menu", logins(), { search: menuHash() });
    option("alice@example.com").click();
    await settle();
    expect(page.requests.map((r) => r.type)).not.toContain("fill-from-menu");
  });

  it("brings every login back on ↓ (an empty query), whatever was typed", async () => {
    const page = await openPage("menu", logins(), { search: menuHash() });
    await filter(page, "new-user");
    expect(menuShown(page)).toBe(false);
    await filter(page, "", true);
    expect(text()).toContain("alice@example.com");
    expect(text()).toContain("bob@example.com");
  });

  it("ignores what's typed for another menu", async () => {
    const page = await openPage("menu", logins(), { search: menuHash() });
    menuMessage(page, { type: "menu-filter", query: "zzz" }, "another-menu");
    await settle();
    expect(text()).toContain("bob@example.com");
  });

  it("on a password field, hides while a password of one's own is typed, until it's emptied", async () => {
    const page = await openPage("menu", logins(), { search: menuHash({ field: "password" }) });
    menuMessage(page, { type: "menu-typing", typing: true });
    await settle();
    expect(menuShown(page)).toBe(false);
    menuMessage(page, { type: "menu-typing", typing: false });
    await settle();
    expect(menuShown(page)).toBe(true);
    // or a click (an empty query) brings it back over the typed password
    menuMessage(page, { type: "menu-typing", typing: true });
    await filter(page, "", true);
    expect(menuShown(page)).toBe(true);
  });

  it("on the password step after one was chosen, lists just that one, the others behind a row", async () => {
    const listed = [login("bob@example.com"), ...VAULT.slice(0, 2)];
    const page = await openPage("menu", logins(listed, "apple:bob@example.com"), {
      search: menuHash({ field: "password" }),
    });
    expect(text()).toContain("bob@example.com");
    expect(text()).not.toContain("alice@example.com");
    choose(option("2 other"));
    await settle();
    expect(text()).toContain("alice@example.com");
    expect(page.requests.filter((r) => r.type === "fill-from-menu")).toEqual([]);
  });

  it("says when nothing is saved for the site", async () => {
    await openPage("menu", logins([]), { search: menuHash() });
    expect(text()).toContain(words("no_saved_passwords", { site: "example.com" }));
  });
});

describe("an email field's menu", () => {
  const offering = (suggestions: EmailSuggestions, delayMs = 0) =>
    unlockedWith((request) => {
      if (request.type !== "email-suggestions") return undefined;
      return delayMs ? new Promise((resolve) => setTimeout(() => resolve(suggestions), delayMs)) : suggestions;
    });
  const emailMenu = menuHash({ kind: "email", mode: "email", field: "username" });

  it("shows that it's loading while iCloud answers", async () => {
    const answer = offering(
      { hideMyEmail: { state: "ready", addresses: ["slow@icloud.com"] }, contacts: { state: "off" } },
      1_000,
    );
    await openPage("menu", answer, { search: emailMenu, wait: 200 });
    expect(text()).toContain(words("loading"));
    await settle(1_000);
    expect(text()).toContain("slow@icloud.com");
    expect(text()).not.toContain(words("loading"));
  });

  it("narrows the addresses to what's typed, the hints aside; back with everything once emptied", async () => {
    const answer = offering({
      hideMyEmail: { state: "hint" },
      contacts: { state: "ready", emails: ["jane@example.com", "jane.work@example.com"] },
    });
    const page = await openPage("menu", answer, { search: emailMenu });
    expect(text()).toContain(words("menu_use_hme"));
    await filter(page, "JANE.");
    expect(text()).toContain("jane.work@example.com");
    expect(text()).not.toContain("jane@example.com");
    expect(text()).not.toContain(words("menu_use_hme"));
    await filter(page, "jane@example.com");
    expect(menuShown(page)).toBe(false);
    await filter(page, "");
    expect(text()).toContain(words("menu_use_hme"));
    expect(text()).toContain("jane@example.com");
  });

  it("says how to allow Contacts in the companion app", async () => {
    const answer = offering({ hideMyEmail: { state: "off" }, contacts: { state: "needs-contacts" } });
    await openPage("menu", answer, { search: emailMenu });
    expect(text()).toContain(words("menu_allow_contacts"));
  });
});

describe("a new password field's menu", () => {
  const generating = unlockedWith((request) => {
    if (request.type === "generate-passwords") {
      return {
        strong: { password: "abc-def-ghi-jkl", strength: "strong" },
        alphanumeric: { password: "Abcdefghij0123456789", strength: "strong" },
      };
    }
    if (request.type === "use-generated-password") return { result: "filled" };
    if (request.type === "filled-password") return { password: "the-filled-one" };
    return undefined;
  });
  const generateMenu = menuHash({ kind: "new-password", mode: "generate", field: "password" });

  /** What the page's copy commands put on the clipboard (happy-dom has none). */
  function clipboard(): string[] {
    const copied: string[] = [];
    document.execCommand = () => {
      const event = new Event("copy", { cancelable: true });
      const clipboardData = { setData: (_: string, text: string) => copied.push(text) };
      return !document.dispatchEvent(Object.assign(event, { clipboardData }));
    };
    return copied;
  }
  const copyButton = (row: HTMLElement) => row.querySelector(".copy") as HTMLElement;

  it("offers a password without special characters, shown only under the eye; the eye chooses like its row", async () => {
    const page = await openPage("menu", generating, { search: generateMenu });
    const row = option(words("menu_without_special"));
    expect(row.textContent).not.toContain("Abcdefghij0123456789");
    const eye = row.querySelector(".reveal") as HTMLElement;
    eye.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    expect(row.textContent).toContain("Abcdefghij0123456789");
    eye.dispatchEvent(new PointerEvent("pointerleave"));
    expect(row.textContent).not.toContain("Abcdefghij0123456789");
    choose(eye);
    await settle();
    expect(page.requests).toContainEqual(
      expect.objectContaining({ type: "use-generated-password", style: "alphanumeric" }),
    );
  });

  it("copies a suggestion without choosing it, and has the clipboard cleared later", async () => {
    const page = await openPage("menu", generating, { search: generateMenu });
    const copied = clipboard();
    // a click no person made copies nothing
    copyButton(option(words("menu_without_special"))).click();
    expect(copied).toEqual([]);
    choose(copyButton(option(words("menu_without_special"))));
    await settle();
    expect(copied).toEqual(["Abcdefghij0123456789"]);
    const asked = page.requests.map((r) => r.type);
    expect(asked).toContain("copied");
    expect(asked).not.toContain("use-generated-password");
  });

  it.each(["generated", "generated-unsaved"])("copies the password already filled in (%s)", async (mode) => {
    const page = await openPage("menu", generating, { search: menuHash({ kind: "new-password", mode }) });
    const copied = clipboard();
    const button = copyButton(document.querySelector(".row") as HTMLElement);
    choose(button);
    await settle(100);
    expect(copied).toEqual(["the-filled-one"]);
    expect(button.title).toBe(words("copied"));
    await settle();
    expect(button.title).toBe(words("copy_password"));
    expect(page.requests.map((r) => r.type)).not.toContain("menu-close");
  });

  it("has nothing to copy once the filled password is forgotten", async () => {
    const forgotten = unlockedWith((request) => (request.type === "filled-password" ? {} : undefined));
    await openPage("menu", forgotten, { search: menuHash({ kind: "new-password", mode: "generated-unsaved" }) });
    expect(text()).toContain(words("menu_asked_to_save"));
    expect(document.querySelector(".copy")).toBeNull();
  });

  it("over a password not saved yet, says it was asked to save it, and offers another", async () => {
    const page = await openPage("menu", generating, {
      search: menuHash({ kind: "new-password", mode: "generated-unsaved", field: "password" }),
    });
    expect(text()).toContain(words("menu_asked_to_save"));
    choose(option(words("menu_choose_different")));
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("generate-passwords");
  });
});

describe("an email field's hints and order", () => {
  const emailMenu = menuHash({ kind: "email", mode: "email", field: "username" });
  const hints: EmailSuggestions = { hideMyEmail: { state: "hint" }, contacts: { state: "hint" } };
  const withHints = (more: Answer = () => undefined) =>
    unlockedWith((request) => {
      const answer = more(request);
      if (answer !== undefined) return answer;
      if (request.type === "email-suggestions") return hints;
      return request.type.startsWith("dismiss-") || request.type === "open-companion-page" ? null : undefined;
    });
  const dismiss = (label: string) => choose(document.querySelector(`[aria-label="${label}"]`) as HTMLElement);

  it("dismisses each hint for good with its ✕, without choosing it, and closes", async () => {
    const page = await openPage("menu", withHints(), { search: emailMenu });
    dismiss(words("menu_dont_suggest_hme"));
    await settle();
    expect(page.requests.map((r) => r.type)).toEqual(
      expect.arrayContaining(["dismiss-hide-my-email-hint", "menu-close"]),
    );
    expect(page.requests.map((r) => r.type)).not.toContain("enable-hide-my-email");
    const again = await openPage("menu", withHints(), { search: emailMenu });
    dismiss(words("pitch_dont_suggest"));
    await settle();
    expect(again.requests.map((r) => r.type)).toEqual(
      expect.arrayContaining(["dismiss-companion-emails-hint", "menu-close"]),
    );
    expect(again.requests.map((r) => r.type)).not.toContain("open-companion-page");
  });

  it("the contact card's hint opens the extension's page about the app", async () => {
    const page = await openPage("menu", withHints(), { search: emailMenu });
    choose(option(words("menu_suggest_emails")));
    await settle();
    expect(page.requests.map((r) => r.type)).toEqual(expect.arrayContaining(["open-companion-page", "menu-close"]));
  });

  it("offers to sign in when the iCloud session ended since the menu opened", async () => {
    let over = false;
    const answer = unlockedWith((request) => {
      if (request.type === "email-suggestions") {
        return { hideMyEmail: { state: over ? "signed-out" : "ready" }, contacts: { state: "off" } };
      }
      if (request.type === "generate-hide-my-email") {
        over = true;
        throw Object.assign(new Error(words("error_icloud_sign_in")), { code: "signed-out" });
      }
      return undefined;
    });
    await openPage("menu", answer, { search: emailMenu });
    choose(option(words("menu_hme_create")));
    await settle();
    expect(text()).toContain(words("menu_hme_sign_in"));
    expect(text()).not.toContain(words("menu_hme_create"));
  });

  it("on a site with an address, offers another one second, and keeps the first when that fails", async () => {
    const answer = unlockedWith((request) => {
      if (request.type === "email-suggestions") {
        return { hideMyEmail: { state: "ready", addresses: ["kept@icloud.com"] }, contacts: { state: "off" } };
      }
      if (request.type === "generate-hide-my-email") throw new Error(words("error_icloud_failed"));
      return undefined;
    });
    const page = await openPage("menu", answer, { search: emailMenu });
    const rows = () => [...document.querySelectorAll("[role=option]")].map((row) => row.textContent ?? "");
    expect(rows()).toEqual([expect.stringContaining("kept@icloud.com"), words("menu_hme_create_another")]);
    choose(option(words("menu_hme_create_another")));
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("generate-hide-my-email");
    expect(text()).toContain(words("error_icloud_failed"));
    expect(rows()[0]).toContain("kept@icloud.com");
    // typing toward it leaves just the address
    await filter(page, "kep");
    expect(rows()).toEqual([expect.stringContaining("kept@icloud.com")]);
  });

  describe("signed out of iCloud, with the app showing Apple's sheet", () => {
    const signedOut = { state: "signed-out", sheet: true, keepTip: true } as const;
    const withSheet = (create: () => unknown) =>
      unlockedWith((request) => {
        if (request.type === "email-suggestions") return { hideMyEmail: signedOut, contacts: { state: "off" } };
        return request.type === "create-hide-my-email" ? create() : undefined;
      });
    const fails = (message: string, code: string) => () => {
      throw Object.assign(new Error(message), { code });
    };

    it("offers to create one there, without mentioning another way", async () => {
      const page = await openPage(
        "menu",
        withSheet(() => new Promise(() => {})),
        { search: emailMenu },
      );
      expect(text()).not.toContain(words("menu_hme_sign_in"));
      choose(option(words("menu_hme_create")));
      await settle();
      expect(text()).toContain(words("menu_continue_in_window"));
      expect(page.requests.map((r) => r.type)).not.toContain("generate-hide-my-email");
    });

    it("dismissed, offers signing in too, without an error: an alert in the sheet looks the same", async () => {
      await openPage("menu", withSheet(fails("no", "cancelled")), { search: emailMenu });
      choose(option(words("menu_hme_create")));
      await settle();
      expect(text()).toContain(words("menu_hme_create"));
      expect(text()).toContain(words("menu_hme_sign_in_existing"));
      expect(document.querySelector(".error")).toBeNull();
    });

    it("open for another page, says so and nothing else", async () => {
      await openPage("menu", withSheet(fails(words("error_hme_sheet_busy"), "busy")), { search: emailMenu });
      choose(option(words("menu_hme_create")));
      await settle();
      expect(text()).toContain(words("error_hme_sheet_busy"));
      expect(text()).not.toContain(words("menu_hme_sign_in"));
    });

    it("says what went wrong, with both ways still there", async () => {
      await openPage("menu", withSheet(fails(words("error_hme_sheet"), "hide-my-email")), { search: emailMenu });
      choose(option(words("menu_hme_create")));
      await settle();
      expect(text()).toContain(words("error_hme_sheet"));
      expect(text()).toContain(words("menu_hme_create"));
      expect(text()).toContain(words("menu_hme_sign_in"));
    });

    it("keeps an address it couldn't fill in, to choose again", async () => {
      const answer = withSheet(() => ({ result: "menu-hidden", address: "made@icloud.com" }));
      await openPage("menu", answer, { search: emailMenu });
      choose(option(words("menu_hme_create")));
      await settle();
      expect(option("made@icloud.com")).toBeDefined();
      expect(text()).toContain(words("menu_hme_create_another"));
      expect(text()).not.toContain(words("menu_hme_create_detail"));
      expect(text()).toContain(words("menu_hidden_nothing_filled"));
    });
  });

  it("turned on from its hint, goes on to a new address, unless the site has one", async () => {
    const turnedOn = (hideMyEmail: EmailSuggestions["hideMyEmail"]) =>
      withHints((request) => {
        if (request.type === "enable-hide-my-email") return { hideMyEmail, contacts: { state: "off" } };
        if (request.type === "generate-hide-my-email") return { address: "fresh@icloud.com" };
        return request.type === "create-hide-my-email" ? new Promise(() => {}) : undefined;
      });
    const turnOn = async (hideMyEmail: EmailSuggestions["hideMyEmail"]) => {
      const page = await openPage("menu", turnedOn(hideMyEmail), { search: emailMenu });
      choose(option(words("menu_use_hme")));
      await settle();
      return page;
    };
    await turnOn({ state: "ready" });
    expect(text()).toContain("fresh@icloud.com");
    const sheet = await turnOn({ state: "signed-out", sheet: true });
    expect(sheet.requests.map((r) => r.type)).toContain("create-hide-my-email");
    const kept = await turnOn({ state: "ready", addresses: ["kept@icloud.com"] });
    expect(option("kept@icloud.com")).toBeDefined();
    expect(kept.requests.map((r) => r.type)).not.toContain("generate-hide-my-email");
  });

  it("allowed in Firefox's popup, goes on to one new address, though it hears twice", async () => {
    let allowed = false;
    let generated = 0;
    const answer = withHints((request) => {
      if (request.type === "enable-hide-my-email") return { asking: true };
      if (request.type === "generate-hide-my-email") return { address: `fresh${++generated}@icloud.com` };
      return request.type === "email-suggestions" && allowed
        ? { hideMyEmail: { state: "ready" }, contacts: { state: "off" } }
        : undefined;
    });
    const page = await openPage("menu", answer, { search: emailMenu });
    choose(option(words("menu_use_hme")));
    await settle();
    expect(text()).toContain(words("menu_continue_in_window"));
    allowed = true;
    menuMessage(page, { type: "hide-my-email-changed" });
    await settle();
    menuMessage(page, { type: "hide-my-email-changed" });
    await settle();
    expect(text()).toContain("fresh1@icloud.com");
    expect(generated).toBe(1);
  });

  it("turned on from its hint, asks to sign in to iCloud when the browser isn't", async () => {
    const answer = withHints((request) =>
      request.type === "enable-hide-my-email"
        ? { hideMyEmail: { state: "signed-out" }, contacts: { state: "hint" } }
        : request.type === "open-icloud"
          ? null
          : undefined,
    );
    const page = await openPage("menu", answer, { search: emailMenu });
    choose(option(words("menu_use_hme")));
    await settle();
    // the app is suggested for that, not for the contact card as well
    expect(text()).toContain(words("menu_hme_without_sign_in"));
    expect(text()).not.toContain(words("menu_suggest_emails"));
    choose(option(words("menu_hme_sign_in")));
    await settle();
    expect(page.requests.map((r) => r.type)).toContain("open-icloud");
  });

  it("while typing, lists the addresses left before Hide My Email's, never that one alone", async () => {
    const answer = unlockedWith((request) =>
      request.type === "email-suggestions"
        ? {
            hideMyEmail: { state: "ready", addresses: ["kept@icloud.com"] },
            contacts: { state: "ready", emails: ["jane@example.com", "jane.work@example.com"] },
          }
        : undefined,
    );
    const page = await openPage("menu", answer, { search: emailMenu });
    const rows = () => [...document.querySelectorAll("[role=option]")].map((row) => row.textContent ?? "");
    expect(rows()[0]).toContain("kept@icloud.com");
    await filter(page, "jane.");
    expect(rows()).toEqual([
      expect.stringContaining("jane.work@example.com"),
      expect.stringContaining("kept@icloud.com"),
    ]);
    await filter(page, "jane.x");
    expect(menuShown(page)).toBe(false);
    // the Hide My Email address is an address too
    await filter(page, "kep");
    expect(rows()).toEqual([expect.stringContaining("kept@icloud.com")]);
  });
});

describe("a new password field's menu, under the site's rules", () => {
  const rules = (passwords: unknown) =>
    unlockedWith((request) =>
      request.type === "generate-passwords"
        ? passwords
        : request.type === "use-generated-password"
          ? { result: "filled" }
          : undefined,
    );
  const generateMenu = menuHash({ kind: "new-password", mode: "generate", field: "password" });

  it("suggests nothing when the rules leave no password worth suggesting, saying why", async () => {
    await openPage(
      "menu",
      rules({ unavailable: "This site limits passwords to 1 character, which anyone could guess." }),
      {
        search: generateMenu,
      },
    );
    expect(text()).toContain("No suggestion. This site limits passwords to 1 character, which anyone could guess.");
    expect(document.querySelector(".password")).toBeNull();
  });

  it("says why a weaker one is weaker, shows none of it, and still fills it", async () => {
    const limit = "This site limits passwords to 8 characters.";
    const page = await openPage(
      "menu",
      rules({
        strong: { password: "Ab3$efgh", strength: "fair", limit },
        alphanumeric: { password: "Ab3defgh", strength: "fair", limit },
      }),
      { search: generateMenu },
    );
    expect(text()).toContain(words("menu_suggested_password"));
    expect(text()).not.toContain(words("menu_strong_password"));
    expect(document.querySelector(".password")?.textContent).toBe("••••••••");
    const note = [...document.querySelectorAll<HTMLElement>(".message")].find((m) => m.textContent === limit);
    expect(note?.hidden).toBe(true);
    choose(document.querySelector(".badge") as HTMLElement);
    await settle();
    expect(note?.hidden).toBe(false);
    expect(page.requests.map((r) => r.type)).not.toContain("use-generated-password");
    choose(option(words("menu_suggested_password")));
    await settle();
    expect(page.requests).toContainEqual(expect.objectContaining({ type: "use-generated-password", style: "strong" }));
  });
});

describe("logins from related sites in a login field's menu", () => {
  const elsewhere = (username: string) => ({ ...login(username), elsewhere: true as const, site: "files.example.com" });

  it("wait behind a row when there are many, and show all once asked", async () => {
    const list = [login("me"), elsewhere("a"), elsewhere("b"), elsewhere("c")];
    await openPage("menu", logins(list), { search: menuHash() });
    expect(text()).not.toContain("files.example.com");
    choose(option("more from other sites"));
    await settle();
    expect(text()).toContain("files.example.com");
  });

  it("are listed plainly, with no line, when the page has none of its own", async () => {
    await openPage("menu", logins([elsewhere("dana")]), { search: menuHash() });
    expect(text()).toContain("files.example.com");
    expect(document.querySelector("#menu > hr.separator")).toBeNull();
  });
});

describe("a locked login field's menu", () => {
  it("unlocks with a fresh code, in case the popup showed one earlier, then lists the logins", async () => {
    const { world, answer } = appleBackground({
      state: "unlocking",
      more: (request) =>
        request.type === "list-logins" && world.state === "unlocked"
          ? { hostname: "example.com", logins: VAULT }
          : undefined,
    });
    const page = await openPage("menu", answer, { search: menuHash({ mode: "locked" }) });
    choose(option(words("menu_unlock_passwords")));
    await settle();
    expect(page.requests).toContainEqual(expect.objectContaining({ type: "request-code", fresh: true }));
    const code = document.querySelector<HTMLInputElement>("input") as HTMLInputElement;
    code.value = PAIRING_CODE;
    code.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(text()).toContain("bob@example.com");
  });

  it("lists the logins when the account was unlocked while the menu opened", async () => {
    const { answer } = appleBackground({
      state: "unlocked",
      more: (request) => (request.type === "list-logins" ? { hostname: "example.com", logins: VAULT } : undefined),
    });
    await openPage("menu", answer, { search: menuHash({ mode: "locked" }) });
    expect(text()).toContain("bob@example.com");
    expect(text()).not.toContain(words("menu_unlock_passwords"));
  });

  it("keeps the logins when it's unlocked before the answer that it's locked arrives", async () => {
    let arrives = (_status: unknown) => {};
    const { world, answer } = appleBackground({
      more: (request) => {
        if (request.type === "get-status") return new Promise((resolve) => (arrives = resolve));
        return request.type === "list-logins" ? { hostname: "example.com", logins: VAULT } : undefined;
      },
    });
    const page = await openPage("menu", answer, { search: menuHash({ mode: "locked" }) });
    const locked = { accounts: await answer({ type: "list-accounts" }) };
    world.state = "unlocked";
    page.tell({ type: "accounts-changed", unlocked: true });
    await settle();
    arrives(locked);
    await settle();
    expect(text()).toContain("bob@example.com");
    expect(text()).not.toContain(words("menu_unlock_passwords"));
  });

  it("with no answer from Apple's helper, says so and offers unlocking again, not a box for a code", async () => {
    const { answer } = appleBackground({
      touchId: true,
      more: (request) => {
        if (request.type !== "unlock-with-touch-id") return undefined;
        throw Object.assign(new Error(words("error_helper_timeout")), { code: "not-connected" });
      },
    });
    await openPage("menu", answer, { search: menuHash({ mode: "locked" }) });
    choose(option(words("menu_unlock_passwords")));
    await settle();
    expect(text()).toContain(words("error_helper_timeout"));
    expect(document.querySelector("input.code")).toBeNull();
    expect(option(words("menu_unlock_passwords"))).toBeTruthy();
  });
});
