import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localizePage, t, tNodes, tn } from "../../src/i18n.ts";

type Message = { message: string; description?: string; placeholders?: Record<string, { content: string }> };
type Messages = Record<string, Message>;

const root = join(import.meta.dirname, "../..");
const localesDir = join(root, "public/_locales");
const read = (locale: string): Messages =>
  JSON.parse(readFileSync(join(localesDir, locale, "messages.json"), "utf8")) as Messages;
const en = read("en");
const locales = readdirSync(localesDir).filter((name) => name !== "en");

const FORMS = /_(zero|one|two|few|many|other)$/;
/** A counted message's name without its form (popup_show_more_one: popup_show_more). */
const family = (key: string) => (FORMS.test(key) ? key.replace(FORMS, "") : undefined);
const families = new Set(Object.keys(en).flatMap((key) => (key.endsWith("_other") ? [family(key) as string] : [])));
const pluralBase = (key: string) => {
  const base = family(key);
  return base !== undefined && families.has(base) ? base : undefined;
};
const placeholderNames = (message: Message) => Object.keys(message.placeholders ?? {}).sort();
/** The placeholders a message's text uses, by name. */
const used = (message: Message) =>
  [...new Set([...message.message.matchAll(/\$([a-z0-9_]+)\$/gi)].map((m) => (m[1] as string).toLowerCase()))].sort();

describe("English messages", () => {
  it("are named so every browser accepts them", () => {
    for (const key of Object.keys(en)) expect(key).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("declare exactly the placeholders they use, numbered in alphabetical order", () => {
    for (const [key, message] of Object.entries(en)) {
      expect(used(message), key).toEqual(placeholderNames(message));
      placeholderNames(message).forEach((name, i) => {
        expect(message.placeholders?.[name]?.content, `${key}: ${name}`).toBe(`$${i + 1}`);
      });
    }
  });

  it("have a one and an other form for every counted message, each with the same placeholders", () => {
    for (const base of families) {
      expect(en[`${base}_one`], base).toBeDefined();
      for (const key of Object.keys(en).filter((k) => pluralBase(k) === base)) {
        expect(placeholderNames(en[key] as Message), key).toEqual(placeholderNames(en[`${base}_other`] as Message));
        expect(placeholderNames(en[key] as Message), key).toContain("count");
      }
    }
  });

  it("are all used, and only these are", () => {
    const sources = ["src", "entrypoints"].flatMap((dir) =>
      readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".ts"))
        .map((file) => readFileSync(join(root, dir, file), "utf8")),
    );
    sources.push(readFileSync(join(root, "wxt.config.ts"), "utf8"));
    const text = sources.join("\n");
    const asked = new Set([
      ...[...text.matchAll(/\bt(?:Nodes)?\(\s*"([a-z0-9_]+)"/g)].map((m) => m[1]),
      ...[...text.matchAll(/\btn\(\s*"([a-z0-9_]+)"/g)].flatMap((m) =>
        Object.keys(en).filter((key) => pluralBase(key) === m[1]),
      ),
      ...[...text.matchAll(/__MSG_([a-z0-9_]+)__/g)].map((m) => m[1]),
    ]);
    expect(
      [...asked].filter((key) => key === undefined || !(key in en)),
      "asked for, not in en",
    ).toEqual([]);
    expect(
      Object.keys(en).filter((key) => !asked.has(key)),
      "in en, never asked for",
    ).toEqual([]);
  });
});

describe.each(locales)("%s messages", (locale) => {
  const messages = read(locale);

  it("name their own language", () => {
    expect(messages.locale?.message).toBe(locale);
  });

  it("translate English messages, with the same placeholders", () => {
    for (const [key, message] of Object.entries(messages)) {
      const base = pluralBase(key);
      const original = en[key] ?? (base === undefined ? undefined : en[`${base}_other`]);
      expect(original, `${key} isn't an English message`).toBeDefined();
      expect(placeholderNames(message), key).toEqual(placeholderNames(original as Message));
      // "two minutes" is one word in some languages: those forms can leave the number out
      const unsaid = /_(zero|one|two)$/.test(key) && base !== undefined && !used(message).includes("count");
      expect(used(message), key).toEqual(placeholderNames(message).filter((name) => !unsaid || name !== "count"));
      for (const name of placeholderNames(message)) {
        expect(message.placeholders?.[name]?.content, `${key}: ${name}`).toBe(original?.placeholders?.[name]?.content);
      }
    }
  });
});

describe.each(locales)("%s counted messages", (locale) => {
  const messages = read(locale);
  const { pluralCategories } = new Intl.PluralRules(locale.replace("_", "-")).resolvedOptions();
  // only for counts in the millions, where the "other" form does
  const rare = (form: string) => form === "many" && ["es", "fr", "it", "pt_BR"].includes(locale);

  it.each([...families])("%s has every form the language counts in", (base) => {
    if (!(`${base}_other` in messages)) return; // not translated yet: English is shown
    for (const form of pluralCategories) if (!rare(form)) expect(messages, base).toHaveProperty(`${base}_${form}`);
  });
});

describe.each(["en", ...locales])("%s store listing", (locale) => {
  const messages = read(locale);
  // Chrome's limits, and Firefox's for the name (web-ext lint)
  it.each([
    ["store_title", 75],
    ["store_title_firefox", 45],
    ["store_summary", 132],
  ])("%s fits in %i characters", (key, limit) => {
    const text = messages[key]?.message;
    if (text !== undefined) expect([...text].length).toBeLessThanOrEqual(limit);
  });
});

describe("t", () => {
  it("fills placeholders in by name, whatever their order in the text", () => {
    expect(t("popup_saved_for_another_site", { site: "a.com", hostname: "b.com" })).toBe(
      "This password is saved for a.com, not b.com.",
    );
    expect(t("popup_saved_for_another_site", { hostname: "b.com", site: "a.com" })).toBe(
      "This password is saved for a.com, not b.com.",
    );
  });

  it("counts in the form the language takes", () => {
    expect(tn("other_accounts", 1)).toBe("1 other account");
    expect(tn("other_accounts", 2)).toBe("2 other accounts");
    expect(tn("other_accounts", 0)).toBe("0 other accounts");
  });

  it("puts elements where their placeholders are", () => {
    const link = document.createElement("a");
    expect(tNodes("setup_already_have", { link })).toEqual(["Already have it? ", link]);
    const email = document.createElement("a");
    const github = document.createElement("a");
    expect(tNodes("report_problem", { email, github })).toEqual(["Something wrong? ", email, " or ", github, "."]);
  });
});

describe("localizePage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localizePage();
  });

  it.each(["en", ...locales])("lays %s out in its direction", (locale) => {
    vi.spyOn(browser.i18n, "getMessage").mockReturnValue(locale);
    localizePage();
    const rightToLeft = /[\u0590-\u06ff]/.test(read(locale).save?.message ?? "");
    expect(document.documentElement.dir).toBe(rightToLeft ? "rtl" : "ltr");
  });
});
