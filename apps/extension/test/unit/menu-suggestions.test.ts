import { describe, expect, it } from "vitest";
import { emailOffer, type Login, lastUsedMark, loginGroups, loginsFor } from "../../src/menu/suggestions.ts";
import type { EmailSuggestions } from "../../src/messages.ts";

const login = (username: string, more: Partial<Login> = {}): Login => ({
  ref: `apple:${username}`,
  account: "apple",
  username,
  ...more,
});
const names = (logins: Login[] | undefined) => logins?.map((l) => l.username);

describe("the logins a login field's menu lists", () => {
  const vault = [login("alice@example.com"), login("Alex@example.com"), login("bob@example.com")];
  const usernameStep = { onPasswordField: false, showOthers: false };

  it("are those whose username starts what's typed, whatever the case", () => {
    expect(names(loginsFor(vault, " AL", usernameStep)?.shown)).toEqual(["alice@example.com", "Alex@example.com"]);
    expect(names(loginsFor(vault, "", usernameStep)?.shown)).toHaveLength(3);
  });

  it("are none for a new username: the menu gets out of the way", () => {
    expect(loginsFor(vault, "alx", usernameStep)).toBeUndefined();
  });

  it("on the password step after one was chosen: just that one, the others a click away", () => {
    const chosen = { onPasswordField: true, chosen: "apple:bob@example.com", showOthers: false };
    // the background lists the chosen one first
    const listed = [login("bob@example.com"), ...vault.slice(0, 2)];
    expect(loginsFor(listed, "", chosen)).toEqual({ shown: [listed[0]], others: 2 });
    expect(loginsFor(listed, "", { ...chosen, showOthers: true })?.shown).toHaveLength(3);
    // typing there: what matches, all of it
    expect(loginsFor(listed, "a", chosen)?.others).toBe(0);
    // on the username step, the user may be after another one
    expect(loginsFor(listed, "", { ...chosen, onPasswordField: false })?.shown).toHaveLength(3);
  });
});

describe("logins grouped by site", () => {
  const elsewhere = (n: number) =>
    Array.from({ length: n }, (_, i) => login(`other${i}`, { elsewhere: true, site: "eu.example.com" }));

  it("put the page's own first, then a few from related sites", () => {
    const groups = loginGroups([login("mine"), ...elsewhere(2)], { collapse: true, showElsewhere: false });
    expect(names(groups.own)).toEqual(["mine"]);
    expect(groups.others).toHaveLength(2);
    expect(groups.collapsed).toBe(false);
  });

  it("keep many from other sites behind a row, until asked for or something's typed", () => {
    const logins = [login("mine"), ...elsewhere(3)];
    expect(loginGroups(logins, { collapse: true, showElsewhere: false }).collapsed).toBe(true);
    expect(loginGroups(logins, { collapse: true, showElsewhere: true }).collapsed).toBe(false);
    expect(loginGroups(logins, { collapse: false, showElsewhere: false }).collapsed).toBe(false);
  });

  it("are all the page's when it has none of its own, or the one chosen on the previous step", () => {
    expect(loginGroups(elsewhere(4), { collapse: true, showElsewhere: false })).toMatchObject({
      others: [],
      collapsed: false,
    });
    const chosen = loginGroups(elsewhere(2), { chosen: "apple:other1", collapse: true, showElsewhere: false });
    expect(names(chosen.own)).toEqual(["other1"]);
  });
});

describe("the Last used mark", () => {
  const a = { ref: "a" };
  const b = { ref: "b" };

  it("goes on the login last filled, only with others listed beside it", () => {
    expect(lastUsedMark([a, b], "a")).toBe("a");
    expect(lastUsedMark([a], "a")).toBeUndefined();
    expect(lastUsedMark([b, { ref: "c" }], "a")).toBeUndefined();
    expect(lastUsedMark([a, b], undefined)).toBeUndefined();
  });
});

describe("what an email field offers", () => {
  const suggestions = (more: Partial<EmailSuggestions> = {}): EmailSuggestions => ({
    hideMyEmail: { state: "ready" },
    contacts: { state: "ready", emails: ["jane@example.com", "jane.work@example.com"] },
    ...more,
  });

  it("offers Hide My Email and the addresses on the contact card", () => {
    expect(emailOffer(suggestions(), "")).toEqual({
      typing: false,
      unlock: false,
      contacts: { emails: ["jane@example.com", "jane.work@example.com"] },
      hideMyEmail: { addresses: [], create: "menu" },
    });
    expect(
      emailOffer(suggestions({ hideMyEmail: { state: "ready", addresses: ["x@icloud.com"] } }), "").hideMyEmail,
    ).toEqual({ addresses: ["x@icloud.com"], create: "menu", another: true });
  });

  it("narrows the addresses to what's typed, keeping Hide My Email next to them, the hints aside", () => {
    const typed = emailOffer(suggestions(), "JANE.");
    expect(typed).toMatchObject({
      typing: true,
      contacts: { emails: ["jane.work@example.com"] },
      hideMyEmail: { addresses: [], create: "menu" },
    });
    const hints = emailOffer(suggestions({ hideMyEmail: { state: "hint" }, contacts: { state: "hint" } }), "j");
    expect(hints.hideMyEmail).toBeUndefined();
    expect(hints.contacts).toBeUndefined();
  });

  it("offers nothing for an address typed in full, or one nothing starts", () => {
    expect(emailOffer(suggestions(), "jane@example.com")).toMatchObject({ contacts: { emails: [] } });
    expect(emailOffer(suggestions(), "jane@example.com").hideMyEmail).toBeUndefined();
    expect(emailOffer(suggestions(), "zed").hideMyEmail).toBeUndefined();
  });

  it("keeps Hide My Email's address while typed toward it", () => {
    const offer = emailOffer(
      suggestions({ hideMyEmail: { state: "ready", addresses: ["quiet-fox@icloud.com"] } }),
      "qui",
    );
    expect(offer.hideMyEmail).toEqual({ addresses: ["quiet-fox@icloud.com"] });
  });

  it("lists every address the site has, but not one a saved login shows already", () => {
    const addresses = ["new@icloud.com", "saved@icloud.com", "old@icloud.com"];
    const ready = { state: "ready" as const, addresses };
    const logins = { state: "ready" as const, hostname: "example.com", logins: [login("Saved@icloud.com")] };
    const offer = (hideMyEmail: EmailSuggestions["hideMyEmail"], query = "") =>
      emailOffer(suggestions({ hideMyEmail, logins }), query).hideMyEmail;
    expect(offer(ready)).toMatchObject({ addresses: ["new@icloud.com", "old@icloud.com"] });
    expect(offer({ ...ready, state: "signed-out", sheet: true })).toMatchObject({
      addresses: ["new@icloud.com", "old@icloud.com"],
    });
    expect(offer(ready, "ol")).toEqual({ addresses: ["old@icloud.com"] });
    // all saved: still a site that has one, so what's left to offer is another
    expect(offer({ state: "ready", addresses: ["saved@icloud.com"] })).toEqual({
      addresses: [],
      create: "menu",
      another: true,
    });
  });

  it("says what Contacts or iCloud needs, only before anything is typed", () => {
    const needs = suggestions({
      contacts: { state: "needs-contacts" },
      hideMyEmail: { state: "needs-icloud-plus" },
    });
    expect(emailOffer(needs, "")).toMatchObject({ contacts: "needs-contacts", hideMyEmail: "needs-icloud-plus" });
    expect(emailOffer(needs, "a")).toEqual({ typing: true, unlock: false });
    const signedOut = suggestions({ hideMyEmail: { state: "signed-out" } });
    expect(emailOffer(signedOut, "").hideMyEmail).toEqual({ addresses: [], signIn: "needed" });
    expect(emailOffer(signedOut, "a").hideMyEmail).toBeUndefined();
  });

  it("offers one way to make an address, picked for the user: in the menu, Apple's sheet or after signing in", () => {
    const offer = (hideMyEmail: EmailSuggestions["hideMyEmail"], query = "", sheetClosed = false) =>
      emailOffer(suggestions({ hideMyEmail }), query, sheetClosed).hideMyEmail;
    const signedOut = { state: "signed-out" as const, keepTip: true as const };
    expect(offer(signedOut)).toEqual({ addresses: [], signIn: "needed-lasting" });
    expect(offer({ ...signedOut, sheet: true })).toEqual({ addresses: [], create: "sheet" });
    expect(offer({ ...signedOut, sheet: true }, "jane.")).toEqual({ addresses: [], create: "sheet" });
    // iCloud down: tried again when asked to, or without it
    expect(offer({ state: "error" })).toEqual({ addresses: [], create: "menu" });
    expect(offer({ state: "error", sheet: true, addresses: ["made@icloud.com"] })).toEqual({
      addresses: ["made@icloud.com"],
      create: "sheet",
      another: true,
    });
    // the sheet gave nothing: signing in too, unless that's down
    expect(offer({ ...signedOut, sheet: true }, "", true)).toEqual({
      addresses: [],
      create: "sheet",
      signIn: "instead",
    });
    expect(offer({ state: "error", sheet: true }, "", true)).not.toHaveProperty("signIn");
  });

  it("suggests the app once: to spare signing in to iCloud if that's needed, or for the contact card", () => {
    const contacts = { state: "hint" } as const;
    const needed = emailOffer(suggestions({ hideMyEmail: { state: "signed-out" }, contacts }), "");
    expect(needed.hideMyEmail).toMatchObject({ signIn: "needed", suggestApp: true });
    expect(needed.contacts).toBeUndefined();
    const ready = emailOffer(suggestions({ contacts }), "");
    expect(ready.hideMyEmail).not.toHaveProperty("suggestApp");
    expect(ready.contacts).toBe("hint");
  });

  it("lists the site's saved logins first, and its own addresses not again", () => {
    const offer = emailOffer(
      suggestions({
        logins: {
          state: "ready",
          hostname: "example.com",
          logins: [login("jane@example.com"), login("bob@example.com")],
        },
      }),
      "",
    );
    expect(names(offer.logins?.logins)).toEqual(["jane@example.com", "bob@example.com"]);
    expect(offer.logins?.withLocked).toBe(true);
    expect(offer.contacts).toEqual({ emails: ["jane.work@example.com"] });
  });

  it("offers unlocking first while the accounts are locked, until something's typed", () => {
    expect(emailOffer(suggestions({ logins: { state: "locked" } }), "").unlock).toBe(true);
    expect(emailOffer(suggestions({ logins: { state: "locked" } }), "j").unlock).toBe(false);
  });
});
