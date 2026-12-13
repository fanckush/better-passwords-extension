import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { englishPage, LANGUAGES, pagePath, textsOf, translatePage, translationsOf } from "../../site-languages.ts";

const page = englishPage();
const texts = textsOf(page);
/** What a translation has to keep: the numbered links and the values put in later. */
const marks = (text: string) => (text.match(/<\/?\d+\/?>|\{\w+\}/g) ?? []).sort();

describe.each(LANGUAGES)("the landing page in $code", (language) => {
  const translations = translationsOf(language);

  it("is made from the current English page and translations (bun scripts/site-languages.ts)", () => {
    expect(readFileSync(pagePath(language), "utf8") === translatePage(page, language, translations)).toBe(true);
  });

  it("has a translation for every text, and none left over", () => {
    expect(Object.keys(translations).sort()).toEqual([...texts].sort());
  });

  it("keeps every link and value", () => {
    for (const text of texts) expect(marks(translations[text] ?? ""), text).toEqual(marks(text));
  });

  it("is in the sitemap, and linked from the English page for people and search engines", () => {
    const url = `https://betterpasswords.app/${language.path}/`;
    expect(readFileSync(join(import.meta.dirname, "../../../apps/site/sitemap.xml"), "utf8")).toContain(
      `<loc>${url}</loc>`,
    );
    expect(page).toContain(`<link rel="alternate" hreflang="${language.code}" href="${url}" />`);
    expect(page).toContain(`<a href="/${language.path}/" lang="${language.code}" hreflang="${language.code}">`);
  });
});

describe("the offer of a translated page on the English one", () => {
  const script = readFileSync(join(import.meta.dirname, "../../../apps/site/assets/language.js"), "utf8");
  const origin = "https://betterpasswords.app";

  /** Runs the script for a visitor: the address it offers, if any, and whether it's dismissed for next time. */
  function visit(languages: string[], { referrer = "", dismissed = false } = {}) {
    const stored = new Map(dismissed ? [["language-offer-dismissed", "true"]] : []);
    const offers: { children: { href?: string; textContent?: string }[] }[] = [];
    runInNewContext(script, {
      navigator: { languages },
      location: { origin },
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
      document: {
        referrer,
        createElement: () => ({
          children: [] as unknown[],
          setAttribute() {},
          addEventListener() {},
          append(...children: unknown[]) {
            this.children.push(...children);
          },
        }),
        body: { prepend: (offer: (typeof offers)[number]) => offers.push(offer) },
      },
    });
    return { offered: offers[0]?.children[0]?.href, dismissed: stored.size > 0 };
  }

  it.each(LANGUAGES)("offers the page in $code", ({ path, code }) => {
    expect(visit([code, "en"]).offered).toBe(`/${path}/`);
  });

  it.each([
    [["de-AT"], "/de/"],
    [["pt-PT"], "/pt-br/"],
    [["zh-CN"], "/zh-hans/"],
    [["sv-SE", "fr-FR", "en"], "/fr/"],
  ])("offers %j the page at %s", (languages, path) => {
    expect(visit(languages).offered).toBe(path);
  });

  it.each([[["en-US", "de"]], [["sv-SE"]], [["zh-TW"]], [["zh-HK"]], [["not a language"]], [[]]])(
    "offers %j nothing",
    (languages) => {
      expect(visit(languages).offered).toBeUndefined();
    },
  );

  it("stays away once dismissed, or once the visitor came back from a translated page", () => {
    expect(visit(["de"], { dismissed: true }).offered).toBeUndefined();
    expect(visit(["de"], { referrer: `${origin}/de/` })).toEqual({ offered: undefined, dismissed: true });
    expect(visit(["de"], { referrer: `${origin}/companion` }).offered).toBe("/de/");
  });

  it("is only on the English page", () => {
    expect(page).toContain("/assets/language.js");
    for (const language of LANGUAGES) expect(readFileSync(pagePath(language), "utf8")).not.toContain("language.js");
  });
});
