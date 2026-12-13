// The landing page in other languages. apps/site/index.html is the page, in English; each file in
// apps/site/l10n holds one language's translations, by the English text. This writes the translated
// pages (apps/site/de/index.html…), which are committed: the site has no build step.
//
//   bun scripts/site-languages.ts            write the pages, and say what isn't translated
//   bun scripts/site-languages.ts --texts    print the English texts, to start a translation from
//
// Links and other tags inside a text are numbered, as a translation may move them:
// "Read <1>the code</1>." A text without a translation shows in English.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SITE = join(import.meta.dirname, "../apps/site");
const ORIGIN = "https://betterpasswords.app";
/** The scripts the page loads: what they say goes through T("…"). */
const SCRIPTS = ["browser.js", "kit.js", "main.js"];

type Language = {
  /** Its folder on the site, and its file in l10n. */
  path: string;
  /** For `lang` and `hreflang`. */
  code: string;
  /** For Open Graph. */
  locale: string;
  rtl?: true;
};

export const LANGUAGES: Language[] = [
  { path: "ar", code: "ar", locale: "ar_AR", rtl: true },
  { path: "de", code: "de", locale: "de_DE" },
  { path: "es", code: "es", locale: "es_ES" },
  { path: "fr", code: "fr", locale: "fr_FR" },
  { path: "it", code: "it", locale: "it_IT" },
  { path: "ja", code: "ja", locale: "ja_JP" },
  { path: "ko", code: "ko", locale: "ko_KR" },
  { path: "nl", code: "nl", locale: "nl_NL" },
  { path: "pl", code: "pl", locale: "pl_PL" },
  { path: "pt-br", code: "pt-BR", locale: "pt_BR" },
  { path: "zh-hans", code: "zh-Hans", locale: "zh_CN" },
];

/** Names, the same in every language. */
const NAMES = new Set(["Better Passwords", "Bitwarden", "Strongbox"]);

export type Translations = Record<string, string>;
/** Gives a text's translation. */
type Translate = (text: string) => string;

export const englishPage = () => readFileSync(join(SITE, "index.html"), "utf8");
export const pagePath = ({ path }: Language) => join(SITE, path, "index.html");

export function translationsOf({ path }: Language): Translations {
  const file = join(SITE, "l10n", `${path}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

/** What the page's scripts say. */
function scriptTexts(): string[] {
  const texts = new Set<string>();
  for (const name of SCRIPTS) {
    const source = readFileSync(join(SITE, "assets", name), "utf8");
    for (const [, literal] of source.matchAll(/\bT\(\s*("(?:[^"\\]|\\.)*")/g)) texts.add(JSON.parse(literal ?? '""'));
  }
  return [...texts];
}

const decode = (html: string) => html.replaceAll("&nbsp;", " ").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
const encode = (text: string) => text.replaceAll("&", "&amp;");
const encodeAttribute = (text: string) => encode(text).replaceAll('"', "&quot;");
const worthTranslating = (text: string) => /\p{L}/u.test(text) && !NAMES.has(text);

// --- texts in the HTML ----------------------------------------------------------------------------

// a comment, an element whose content isn't text, one marked as not for translation, a tag, or text
const TOKENS =
  /<!--[\s\S]*?-->|<(script|style|svg)\b[\s\S]*?<\/\1>|<(\w+)[^>]*\stranslate="no"[^>]*>[\s\S]*?<\/\2>|<[^>]+>|[^<]+/g;
/** Tags that sit inside a sentence; any other ends it. */
const INLINE = /^<(?:a\b|\/a>|br\b|span data-browser|\/span>)/;

type Token = { html: string; text: boolean };

function tokensOf(html: string): Token[] {
  return [...html.matchAll(TOKENS)].map(([token]) => ({ html: token, text: !token.startsWith("<") }));
}

const isVoid = (tag: string) => /^<br\b/.test(tag);
const isClosing = (tag: string) => tag.startsWith("</");

/** The index of the tag that closes the one at `open`, or -1. */
function closingOf(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || token.text || isVoid(token.html)) continue;
    depth += isClosing(token.html) ? -1 : 1;
    if (depth === 0) return i;
  }
  return -1;
}

/** Translates one run of text and inline tags: a sentence, or several links side by side. */
function translateRun(tokens: Token[], translate: Translate): string {
  const raw = tokens.map((token) => token.html).join("");
  if (!tokens.some((token) => token.text && token.html.trim())) return raw;

  // what's around the sentence: space, and tags whose other half is elsewhere
  const first = tokens[0];
  const last = tokens.at(-1);
  if (first?.text && !first.html.trim()) return first.html + translateRun(tokens.slice(1), translate);
  if (last?.text && !last.html.trim()) return translateRun(tokens.slice(0, -1), translate) + last.html;
  if (first && !first.text && !isVoid(first.html)) {
    const close = isClosing(first.html) ? -1 : closingOf(tokens, 0);
    if (close === -1) return first.html + translateRun(tokens.slice(1), translate);
    // a link on its own, with whatever follows it only when that's text
    const rest = tokens.slice(close + 1);
    const textAfter = rest.some((token, i) => token.text && token.html.trim() && !insideTag(rest, i));
    if (!textAfter) {
      const inner = translateRun(tokens.slice(1, close), translate);
      return first.html + inner + (tokens[close]?.html ?? "") + (rest.length ? translateRun(rest, translate) : "");
    }
  }
  if (last && !last.text && !isVoid(last.html) && unopened(tokens)) {
    return translateRun(tokens.slice(0, -1), translate) + last.html;
  }

  const tags: string[] = [];
  const open: number[] = [];
  const text = tokens
    .map((token) => {
      if (token.text) return decode(token.html);
      if (isClosing(token.html)) return `</${open.pop()}>`;
      const n = tags.push(token.html);
      if (isVoid(token.html)) return `<${n}/>`;
      open.push(n);
      return `<${n}>`;
    })
    .join("");
  const [, before = "", body = "", after = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text) ?? [];
  if (!worthTranslating(body)) return raw;
  const closers = tags.map((tag) => `</${/^<(\w+)/.exec(tag)?.[1]}>`);
  const translated = encode(translate(body.replace(/\s+/g, " ")))
    .replace(/<(\d+)\/?>/g, (_, n) => tags[n - 1] ?? "")
    .replace(/<\/(\d+)>/g, (_, n) => closers[n - 1] ?? "");
  return before + translated + after;
}

/** Whether the token is inside an inline element of its run. */
function insideTag(tokens: Token[], index: number): boolean {
  let depth = 0;
  for (const token of tokens.slice(0, index)) {
    if (!token.text && !isVoid(token.html)) depth += isClosing(token.html) ? -1 : 1;
  }
  return depth > 0;
}

/** Whether the run ends in a closing tag that nothing in it opens. */
function unopened(tokens: Token[]): boolean {
  let depth = 0;
  for (const token of tokens) {
    if (!token.text && !isVoid(token.html)) depth += isClosing(token.html) ? -1 : 1;
  }
  return depth < 0;
}

/** Texts in a tag: what's read out or shown on hover, and what search engines and link previews show. */
function translateAttributes(tag: string, translate: Translate): string {
  const names = /^<meta (?:name="description"|property="og:(?:title|description|image:alt)")/.test(tag)
    ? "content"
    : "aria-label|title|alt";
  return tag.replace(new RegExp(` (${names})="([^"]+)"`, "g"), (whole, name, value) => {
    const text = decode(value);
    return worthTranslating(text) ? ` ${name}="${encodeAttribute(translate(text))}"` : whole;
  });
}

function translateHtml(html: string, translate: Translate): string {
  let out = "";
  let run: Token[] = [];
  const endRun = () => {
    if (run.length) out += translateRun(run, translate);
    run = [];
  };
  for (const token of tokensOf(html)) {
    if (token.text) run.push(token);
    else if (INLINE.test(token.html)) run.push({ html: translateAttributes(token.html, translate), text: false });
    else {
      endRun();
      const opaque = /^<(?:!--|script|style|svg)/.test(token.html) || / translate="no"/.test(token.html);
      out += opaque ? token.html : translateAttributes(token.html, translate);
    }
  }
  endRun();
  return out;
}

// --- what search engines read (JSON-LD) -------------------------------------------------------------

type LinkedData = { "@graph": Record<string, unknown>[] };
const LINKED_DATA = /(<script type="application\/ld\+json">\n)([\s\S]*?)(\n<\/script>)/;

/** The page's questions, as it shows them; a link that only points elsewhere, after the answer, isn't part of it. */
function questionsOf(html: string) {
  const plain = (text: string) => decode(text.replace(/<[^>]+>/g, "")).trim();
  return [...html.matchAll(/<summary>([\s\S]*?)<\/summary><p>([\s\S]*?)<\/p>/g)].map(
    ([, question = "", answer = ""]) => ({
      "@type": "Question",
      name: plain(question),
      acceptedAnswer: { "@type": "Answer", text: plain(answer.replace(/(?<=[.。])\s*<a [^>]*>[^<]*<\/a>$/, "")) },
    }),
  );
}

function translateLinkedData(html: string, url: string, code: string, translate: Translate): string {
  return html.replace(LINKED_DATA, (_, before, json, after) => {
    const data: LinkedData = JSON.parse(json);
    for (const node of data["@graph"]) {
      if (node["@type"] === "SoftwareApplication") {
        node.url = url;
        node.description = translate(String(node.description));
        if (Array.isArray(node.featureList)) node.featureList = node.featureList.map((text) => translate(String(text)));
        // search terms, in English
        delete node.keywords;
      }
      if (node["@type"] === "FAQPage") {
        node["@id"] = `${url}#faq`;
        node.inLanguage = code;
        node.mainEntity = questionsOf(html);
      }
    }
    return before + JSON.stringify(data, null, 2).replaceAll("</", "<\\/") + after;
  });
}

// --- the pages ------------------------------------------------------------------------------------

/** Every text of the page and its scripts, in English, in order. */
export function textsOf(page: string): string[] {
  const texts = new Set<string>();
  const collect: Translate = (text) => {
    texts.add(text);
    return text;
  };
  translateLinkedData(translateHtml(page, collect), ORIGIN, "en", collect);
  for (const text of scriptTexts()) texts.add(text);
  return [...texts];
}

export function translatePage(page: string, language: Language, translations: Translations): string {
  const url = `${ORIGIN}/${language.path}/`;
  const translate: Translate = (text) => translations[text] ?? text;
  const html = translateLinkedData(translateHtml(page, translate), url, language.code, translate);

  const strings = Object.fromEntries(
    scriptTexts().flatMap((text) => (translations[text] ? [[text, translations[text]]] : [])),
  );
  const swaps: [string, string][] = [
    [
      "<!doctype html>\n",
      `<!doctype html>\n<!-- Made from ../index.html and ../l10n/${language.path}.json by scripts/site-languages.ts: edit those. -->\n`,
    ],
    ['<html lang="en">', `<html lang="${language.code}"${language.rtl ? ' dir="rtl"' : ""}>`],
    [`<link rel="canonical" href="${ORIGIN}/" />`, `<link rel="canonical" href="${url}" />`],
    [`<meta property="og:url" content="${ORIGIN}/" />`, `<meta property="og:url" content="${url}" />`],
    ['<meta property="og:locale" content="en_US" />', `<meta property="og:locale" content="${language.locale}" />`],
    [' hreflang="en" aria-current="page">', ' hreflang="en">'],
    [
      `lang="${language.code}" hreflang="${language.code}">`,
      `lang="${language.code}" hreflang="${language.code}" aria-current="page">`,
    ],
    [
      '<script src="/assets/browser.js"></script>',
      `<script type="application/json" id="strings">${JSON.stringify(strings).replaceAll("</", "<\\/")}</script>\n<script src="/assets/browser.js"></script>`,
    ],
    // it offers these pages to visitors of the English one
    ['<script src="/assets/language.js"></script>\n', ""],
  ];
  return swaps.reduce((result, [from, to]) => {
    if (result.split(from).length !== 2) throw new Error(`Expected once in the page: ${from}`);
    return result.replace(from, () => to);
  }, html);
}

if (import.meta.main) {
  const page = englishPage();
  const texts = textsOf(page);
  if (process.argv.includes("--texts")) console.log(JSON.stringify(texts, null, 2));
  else {
    for (const language of LANGUAGES) {
      const translations = translationsOf(language);
      mkdirSync(join(SITE, language.path), { recursive: true });
      writeFileSync(pagePath(language), translatePage(page, language, translations));
      const missing = texts.filter((text) => !(text in translations));
      const unused = Object.keys(translations).filter((text) => !texts.includes(text));
      console.log(`${language.path}: ${texts.length - missing.length} of ${texts.length} texts translated`);
      for (const text of missing) console.log(`  not translated: ${text}`);
      for (const text of unused) console.log(`  not used anymore: ${text}`);
    }
  }
}
