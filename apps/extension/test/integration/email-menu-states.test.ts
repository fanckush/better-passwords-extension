// An email field's menu in every mix of what it depends on: the platform and app, iCloud, the hints,
// the contact card and the password manager. The background's decision and the menu itself run as
// they are; each mix must keep the rules below, so a new state can't leave a dead end or a riddle.

import { afterEach, describe, expect, it } from "vitest";
import type { AliasState } from "../../src/aliases/types.ts";
import { MenuOffers, type MenuOffersDeps } from "../../src/background/menu-offers.ts";
import type { CompanionState } from "../../src/companion.ts";
import { DEFAULT_SETTINGS, type EmailSuggestions, type Settings } from "../../src/messages.ts";
import { words } from "../support/messages.ts";
import { appleBackground, closePage, menuHash, openPage } from "../support/page.ts";

afterEach(closePage);

const APPS: Record<string, { state: CompanionState; sheet: boolean }> = {
  "no app for this system": { state: "unavailable", sheet: false },
  "no app": { state: "not-installed", sheet: false },
  "old app": { state: "ready", sheet: false },
  "app not set up": { state: "needs-setup", sheet: false },
  "new app": { state: "ready", sheet: true },
};
const SETTINGS: Record<string, Partial<Settings>> = {
  "not on yet": {},
  dismissed: { hideMyEmailHint: false },
  on: { hideMyEmail: true },
};
const ICLOUD: Record<string, AliasState> = {
  "signed in": { state: "ready", addresses: [] },
  "signed in, with an address": { state: "ready", addresses: ["kept@icloud.com"] },
  "signed out": { state: "signed-out", keepTip: true, addresses: [] },
  "signed out after a kept sign-in": { state: "signed-out", addresses: [] },
  "signed out, with an address": { state: "signed-out", keepTip: true, addresses: ["kept@icloud.com"] },
  "no iCloud+": { state: "needs-upgrade" },
  down: { state: "error", addresses: [] },
  "down, with an address": { state: "error", addresses: ["kept@icloud.com"] },
};
const CONTACTS = ["allowed", "not allowed", "off"] as const;
const saved = (...usernames: string[]): EmailSuggestions["logins"] => ({
  state: "ready",
  hostname: "shop.example",
  logins: usernames.map((username) => ({ ref: `apple:${username}`, account: "apple", username })),
});
const LOGINS: Record<string, EmailSuggestions["logins"]> = {
  "a sign-up": undefined,
  locked: { state: "locked" },
  "no login": saved(),
  "a login": saved("me@shop.example"),
  "a login with that address": saved("kept@icloud.com"),
};

const WAYS = ["menu_use_hme", "menu_hme_create", "menu_hme_create_another", "menu_hme_sign_in"] as const;
const PITCHES = ["menu_suggest_emails", "menu_hme_without_sign_in"] as const;

/** What the menu shows, as the titles of its rows and its messages. */
async function menuIn(mix: {
  app: string;
  settings: string;
  icloud: string;
  contacts: (typeof CONTACTS)[number];
  logins: string;
}) {
  const app = APPS[mix.app] as (typeof APPS)[string];
  const wanted = mix.contacts !== "off";
  const deps = {
    accounts: { connect: async () => {} },
    settings: async () => ({
      ...DEFAULT_SETTINGS,
      ...SETTINGS[mix.settings],
      suggestEmails: wanted,
      companionEmailsHint: wanted,
    }),
    companion: {
      state: async () => app.state,
      canCreateHideMyEmail: async () => app.sheet,
      myEmails: async () => {
        if (mix.contacts === "allowed") return ["jane@example.com"];
        throw Object.assign(new Error("no"), { code: "needs-contacts" });
      },
    },
    aliases: { state: async () => ICLOUD[mix.icloud] },
    hideMyEmailConsent: async () => true,
    tabUrl: async () => new URL("https://shop.example/"),
  };
  const offers = new MenuOffers(deps as unknown as MenuOffersDeps);
  const logins = LOGINS[mix.logins];
  const suggestions = { ...(await offers.emailSuggestions(1)), ...(logins ? { logins } : {}) };
  const { answer } = appleBackground({
    state: mix.logins === "locked" ? "locked" : "unlocked",
    more: (request) => (request.type === "email-suggestions" ? suggestions : undefined),
  });
  await openPage("menu", answer, { search: menuHash({ kind: "email", mode: "email", field: "username" }), wait: 0 });
  const shown = document.body.textContent ?? "";
  const rows = [...document.querySelectorAll("[role=option] .title")].map((title) => title.textContent);
  const errors = document.querySelectorAll(".error").length;
  closePage();
  const has = (key: Parameters<typeof words>[0]) => rows.includes(words(key));
  return { shown, rows, errors, has };
}

describe.each(Object.keys(APPS))("an email field's menu with %s", (app) => {
  it.each(Object.keys(ICLOUD))("and iCloud %s, shows one clear way on", async (icloud) => {
    for (const settings of Object.keys(SETTINGS)) {
      for (const contacts of CONTACTS) {
        for (const logins of Object.keys(LOGINS)) {
          const mix = { app, settings, icloud, contacts, logins };
          const name = JSON.stringify(mix);
          const { shown, rows, errors, has } = await menuIn(mix);
          const ways = WAYS.filter(has);

          // nothing went wrong that the user did
          expect(errors, name).toBe(0);
          // the app is suggested once at most, and only where it isn't installed but could be
          const pitches = PITCHES.filter(has);
          expect(pitches.length, name).toBeLessThanOrEqual(app === "no app" && contacts !== "off" ? 1 : 0);
          // no address twice
          expect(shown.split("kept@icloud.com").length, name).toBeLessThanOrEqual(2);

          if (settings === "dismissed") {
            expect(shown, name).not.toMatch(/Hide My Email/);
            continue;
          }
          if (settings === "on" && icloud === "no iCloud+") {
            expect(has("menu_hme_needs_plus"), name).toBe(true);
            expect(ways, name).toEqual([]);
            continue;
          }
          // never a choice between ways we can make ourselves
          expect(ways, `${name} ${rows.join(" | ")}`).toHaveLength(1);
          if (settings === "on") {
            const needsSignIn = icloud.startsWith("signed out") && app !== "new app";
            expect(has("menu_hme_sign_in"), name).toBe(needsSignIn);
            // a site that has an address is offered it (here or as its login), and only another one
            if (icloud.endsWith("with an address")) {
              expect(shown, name).toContain("kept@icloud.com");
              expect(has("menu_hme_create"), name).toBe(false);
            }
          }
        }
      }
    }
  });
});
