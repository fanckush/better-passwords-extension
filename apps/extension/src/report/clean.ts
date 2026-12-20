// The copy of a page's forms that a report carries: what field detection reads (src/autofill/), and
// nothing a person typed. Everything is left out unless a rule here keeps it:
// - elements: the forms with fields in them, or around fields outside any form the part of the page
//   holding them; of the rest, only the headings and the links to reset a password
// - attributes: the ones listed below; never a value, except a button's own words
// - text: what labels, buttons, links and headings say, and other text only where it's a short
//   hint in words we know ("Password"). With an email address in it, only that there is one.
// - authenticator setups: the links to them, and the keys sites show for typing in
// - email addresses, numbers of five digits and up, and random ids are replaced everywhere

import { ATTRIBUTE_ORIGINAL, isReadOnly } from "../autofill/browser-lists.ts";
import { monthNames } from "../autofill/card-fields.ts";
import { PASSWORD_RESET_URL } from "../autofill/fields.ts";
import {
  CARD_CODE,
  CARD_EXPIRY,
  CARD_HOLDER,
  CARD_NUMBER,
  EMAIL,
  MAYBE_CODE,
  MONTH,
  ONE_TIME_CODE,
  PASSWORD,
  PASSWORD_RESET,
  SIGN_IN,
  SIGN_UP,
  USERNAME,
  YEAR,
} from "../autofill/lexicon/index.ts";
import { composedParent, deepContains, deepQueryAll, formOf } from "../autofill/shadow.ts";
import { isLocalHost } from "../url-policy.ts";

/** What people type into, as the copy numbers them. */
export type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** A frame's copy is at most about this long, and what's outside its forms about this much of it. */
const MAX_HTML = 24_000;
const MAX_OUTSIDE = 4_000;
/** Text longer than this isn't a label. */
const MAX_TEXT = 120;
const MAX_HINT = 60;
const MAX_OPTIONS = 40;

const EMAIL_ADDRESS = /[^\s@"'<>()]+@[^\s@"'<>()]+\.[^\s@"'<>()]+/g;
const ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** A run of letters and digits too long to be words, with digits throughout. */
const TOKEN = /(?=[A-Za-z]*\d[A-Za-z]*\d[A-Za-z]*\d)[A-Za-z0-9]{20,}/g;
/**
 * An authenticator's setup key, as sites show it for typing in: base32, often in groups of four. With
 * a digit in it or all in capitals, which four-letter words in a row aren't.
 */
const SETUP_KEY =
  /\b(?=[a-z -]*[2-7])(?:[a-z2-7]{4}[ -]?){3,}[a-z2-7]{1,4}\b|\b(?:[A-Z2-7]{4}[ -]?){3,}[A-Z2-7]{1,4}\b/g;
const LONG_NUMBER = /\d(?:[ .\-/]?\d){4,}/g;
/** In what the page says, a shorter one too, unless it's a year: "Visa ending in 4242". */
const SHORT_NUMBER = /(?<!\d)(?!(?:19|20)\d\d(?!\d))\d{4}(?!\d)/g;

/** Replaces what may be personal, the same thing always by the same, so labels still find their fields. */
export class Mask {
  readonly #seen = new Map<string, number>();

  #number(of: string): number {
    const known = this.#seen.get(of);
    if (known !== undefined) return known;
    this.#seen.set(of, this.#seen.size + 1);
    return this.#seen.size;
  }

  /** As long as it was, digits where digits were. */
  #digits(of: string): string {
    const count = of.replace(/\D/g, "").length;
    const digits = String(this.#number(of)).padStart(count, "0").slice(-count);
    let at = 0;
    return of.replace(/\d/g, () => digits[at++] ?? "0");
  }

  /** For names, ids and addresses' paths. */
  name(text: string): string {
    return text
      .replace(EMAIL_ADDRESS, "name@example.com")
      .replace(ID, (id) => `id${this.#number(id)}`)
      .replace(SETUP_KEY, (key) => `key${this.#number(key)}`)
      .replace(TOKEN, (token) => `token${this.#number(token)}`)
      .replace(LONG_NUMBER, (number) => this.#digits(number));
  }

  /** For what the page says to people. */
  text(text: string): string {
    return this.name(text).replace(SHORT_NUMBER, (number) => this.#digits(number));
  }
}

const hasEmail = (text: string) => text.search(EMAIL_ADDRESS) >= 0;

/** This computer, a local network's name or address, or any plain IP address: nobody else's business. */
function isPrivate(hostname: string): boolean {
  return isLocalHost(hostname) || hostname === "localhost" || hostname.startsWith("[") || /^[\d.]+$/.test(hostname);
}

/** A page's address as a report has it: no query, and nothing at all for a private address. */
export function reportedAddress(raw: string | undefined, mask = new Mask()): string {
  let url: URL;
  try {
    url = new URL(raw ?? "");
  } catch {
    return "";
  }
  if (!/^https?:$/.test(url.protocol) || isPrivate(url.hostname)) return "";
  return url.origin + maskedPath(url, mask);
}

function maskedPath(url: URL, mask: Mask): string {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // not text as a URL has it: masked as it is
  }
  return path
    .split("/")
    .map((part) => encodeURIComponent(mask.text(part)))
    .join("/");
}

/**
 * Where a link or form goes: its path, with its host only when that's another, public one. Of the
 * query just the word that says it resets a password, which detection looks for.
 */
function cleanLink(raw: string, base: string, mask: Mask): string | undefined {
  let url: URL;
  let page: URL;
  try {
    page = new URL(base);
    url = new URL(raw, page);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol)) return undefined;
  const host = url.origin === page.origin || isPrivate(url.hostname) ? "" : url.origin;
  const reset = PASSWORD_RESET_URL.test(url.pathname) ? undefined : PASSWORD_RESET_URL.exec(url.search)?.[0];
  return `${host}${maskedPath(url, mask)}${reset ? `?${encodeURIComponent(reset)}` : ""}`;
}

const FOR_ALL = ["id", "role", "aria-label", "aria-labelledby"];
const FOR_FIELDS = [
  ...["name", "class", "form", "inputmode", "maxlength", "minlength", "size", "pattern", "placeholder", "title"],
  ...["required", "disabled", "multiple"],
];
/** A component's own, which say what its field is for (see componentOf). */
const FOR_COMPONENTS = ["name", "type", "label", "placeholder", "autocomplete"];
const FOR_TAG: Record<string, string[]> = {
  form: ["name", "class", "method", "autocomplete"],
  label: ["for"],
  button: ["type", "name", "form"],
  input: ["type", ...FOR_FIELDS],
  select: ["autocomplete", ...FOR_FIELDS],
  textarea: ["autocomplete", ...FOR_FIELDS],
};
/** Attributes whose words are for people. */
const SPOKEN = new Set(["aria-label", "placeholder", "title", "label", "value"]);

const DROPPED =
  "script, style, noscript, template, svg, img, picture, video, audio, canvas, object, embed, iframe, link, meta, math";
const CONTROLS = "input, select, textarea";
const BUTTON = "button, [role=button]";
/** Elements whose text is kept. */
const SPEAKS = `label, ${BUTTON}, a, legend, h1, h2, h3, h4, h5, h6, [role=heading]`;

const HINTS = [
  ...[USERNAME, EMAIL, PASSWORD, ONE_TIME_CODE, MAYBE_CODE, PASSWORD_RESET, SIGN_IN, SIGN_UP],
  ...[CARD_NUMBER, CARD_CODE, CARD_EXPIRY, CARD_HOLDER, MONTH, YEAR],
];

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const squeezed = (text: string) => text.replace(/\s+/g, " ");

/** A field people use: not the form's own hidden ones, or its buttons. */
export function isControl(el: Element): el is Control {
  return (
    el.matches(CONTROLS) &&
    !(el instanceof HTMLInputElement && ["hidden", "submit", "button", "reset", "image"].includes(el.type))
  );
}

/** Not shown, by its own style: the one thing about a field's looks that detection asks. */
function isHidden(el: Element): boolean {
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return el.hasAttribute("hidden") || style?.display === "none" || style?.visibility === "hidden";
}

/** How far up from a lone field outside any form the part of the page around it goes. */
const AROUND = 6;

/** The parts of the page copied whole: each form with a field, and what holds the fields outside any. */
function regionsOf(controls: Control[], doc: Document): Element[] {
  const regions = new Set<Element>();
  const loose: Control[] = [];
  for (const control of controls) {
    const form = control instanceof HTMLTextAreaElement ? control.form : formOf(control);
    if (form) regions.add(form);
    else loose.push(control);
  }
  const [first, ...rest] = loose;
  if (first) {
    let region: Element = first;
    for (let up = composedParent(first), depth = 0; up && up !== doc.documentElement; up = composedParent(up)) {
      const holdsAll = rest.every((el) => deepContains(region, el));
      if (holdsAll && (depth >= AROUND || region === doc.body)) break;
      region = up;
      depth++;
    }
    regions.add(region);
  }
  return [...regions];
}

export interface CleanCopy {
  html: string;
  /** The fields, by their `data-field` (counted from 1). */
  controls: Control[];
  cut: boolean;
}

class Copier {
  readonly controls: Control[] = [];
  cut = false;
  #left = MAX_HTML;
  #outside = MAX_OUTSIDE;

  constructor(
    readonly doc: Document,
    readonly regions: Element[],
    readonly mask: Mask,
  ) {}

  html(): string {
    const { doc } = this;
    const lang = doc.documentElement.lang;
    const body = doc.body ? this.#element(doc.body, false) : "";
    const title = escaped(this.mask.text(squeezed(doc.title)).slice(0, MAX_TEXT));
    return `<html${/^[\w-]{2,12}$/.test(lang) ? ` lang="${lang}"` : ""}><head><title>${title}</title></head>${
      body || "<body></body>"
    }</html>`;
  }

  /** Counts `html` against what may still be added; nothing once that's used up. */
  #add(html: string, inside: boolean): string {
    if (html.length > this.#left || (!inside && html.length > this.#outside)) {
      this.cut = true;
      return "";
    }
    this.#left -= html.length;
    if (!inside) this.#outside -= html.length;
    return html;
  }

  /** `speaker`: the label, button, link or heading `el` is in, whose text is kept. */
  #element(el: Element, inside: boolean, speaker?: Element): string {
    if (el.matches(DROPPED)) return "";
    const region = inside || this.regions.includes(el);
    if (el.matches(CONTROLS)) return region || this.#belongs(el) ? this.#control(el as Control, region) : "";
    const speaks = el.matches(SPEAKS) && (region || this.#keptOutside(el));
    const contents = this.#contents(el, region, speaks ? el : speaker);
    const shadow = el.shadowRoot ? this.#contents(el.shadowRoot, region, undefined) : "";
    if (!contents && !shadow && !speaks) return "";
    const tag = el.tagName.toLowerCase();
    const own = this.#add(`<${tag}${this.#attributes(el)}></${tag}>`, region);
    // too long already: what it holds can't go without it
    if (!own) return contents + shadow;
    const open = own.slice(0, own.length - tag.length - 3);
    return `${open}${shadow ? `<template shadowrootmode="open">${shadow}</template>` : ""}${contents}</${tag}>`;
  }

  /** A field set apart from the form it's sent with (`<input form="login">`). */
  #belongs(el: Element): boolean {
    const form = isControl(el) ? (el as HTMLInputElement).form : null;
    return form !== null && this.regions.includes(form);
  }

  /** Outside the forms: the page's headings, what resets a password, and a field's own label. */
  #keptOutside(el: Element): boolean {
    if (el.matches("h1, h2, h3")) return true;
    if (el instanceof HTMLLabelElement) return el.control !== null && isControl(el.control);
    if (el instanceof HTMLAnchorElement) {
      return PASSWORD_RESET_URL.test(`${el.pathname}${el.search}`) || PASSWORD_RESET.test(el.textContent ?? "");
    }
    return el.matches(BUTTON) && PASSWORD_RESET.test(el.textContent ?? "");
  }

  #contents(of: Element | ShadowRoot, inside: boolean, speaker: Element | undefined): string {
    let html = "";
    for (const node of of.childNodes) {
      if (node instanceof Element) {
        // a button's spans and such are only its text; around a field, how deep it sits counts
        const onlyText =
          speaker && !node.matches(`${DROPPED}, ${CONTROLS}, ${SPEAKS}`) && !node.querySelector(CONTROLS);
        html +=
          onlyText && !node.shadowRoot ? this.#contents(node, inside, speaker) : this.#element(node, inside, speaker);
      } else if (node.nodeType === Node.TEXT_NODE) {
        html += this.#text(squeezed(node.textContent ?? ""), inside, speaker);
      }
    }
    return html;
  }

  #text(text: string, inside: boolean, speaker: Element | undefined): string {
    const said = text.trim();
    if (!said) return "";
    // an account to pick, or who's signed in: that there's an email address is all that counts
    if (hasEmail(speaker?.textContent ?? said)) {
      return hasEmail(said) && speaker ? this.#add("name@example.com", inside) : "";
    }
    if (!speaker && (!inside || said.length > MAX_HINT || !HINTS.some((words) => words.test(said)))) return "";
    return this.#add(escaped(this.mask.text(text).slice(0, MAX_TEXT)), inside);
  }

  #control(el: Control, inside: boolean): string {
    const tag = el.tagName.toLowerCase();
    let attributes = this.#attributes(el);
    if (el instanceof HTMLInputElement) {
      // the page's, where we changed it to keep the browser's lists away (see browser-lists.ts)
      const autocomplete = el.getAttribute(ATTRIBUTE_ORIGINAL) ?? el.getAttribute("autocomplete");
      if (autocomplete !== null) attributes += ` autocomplete="${escaped(this.mask.name(autocomplete))}"`;
      if (["submit", "button", "reset"].includes(el.type)) {
        const says = hasEmail(el.value) ? "name@example.com" : this.mask.text(el.value);
        attributes += ` value="${escaped(says.slice(0, MAX_TEXT))}"`;
      }
      if (isReadOnly(el)) attributes += " readonly";
    }
    if (isHidden(el)) attributes += " hidden";
    if (isControl(el)) attributes += ` data-field="${this.controls.length + 1}"`;
    const options = el instanceof HTMLSelectElement ? this.#options(el) : "";
    const html = this.#add(`<${tag}${attributes}>${options}${tag === "input" ? "" : `</${tag}>`}`, inside);
    if (html && isControl(el)) this.controls.push(el);
    return html;
  }

  /** A card's months and years are told by their options. Other lists may be the user's own: their addresses, say. */
  #options(el: HTMLSelectElement): string {
    const months = Array.from({ length: 12 }, (_, i) => monthNames(this.doc, i + 1)).flat();
    const kept = (text: string) => /^\d{0,4}$/.test(text) || months.includes(text.toLowerCase());
    return Array.from(el.options)
      .slice(0, MAX_OPTIONS)
      .map((option) => {
        const [value, text] = [option.value.trim(), option.text.trim()];
        return `<option value="${kept(value) ? escaped(value) : "other"}">${kept(text) ? escaped(text) : ""}</option>`;
      })
      .join("");
  }

  #attributes(el: Element): string {
    const tag = el.tagName.toLowerCase();
    const names = [...FOR_ALL, ...(FOR_TAG[tag] ?? (tag.includes("-") ? FOR_COMPONENTS : []))];
    let html = "";
    for (const name of names) {
      const value = el.getAttribute(name);
      if (value === null) continue;
      const said = hasEmail(value) && SPOKEN.has(name) ? "name@example.com" : value;
      const clean = SPOKEN.has(name) ? this.mask.text(said) : this.mask.name(said);
      html += ` ${name}="${escaped(clean.slice(0, MAX_TEXT))}"`;
    }
    const link = el.getAttribute(tag === "a" ? "href" : tag === "form" ? "action" : "");
    const goes = link === null ? undefined : cleanLink(link, this.doc.baseURI, this.mask);
    if (goes !== undefined) html += ` ${tag === "a" ? "href" : "action"}="${escaped(goes)}"`;
    return html;
  }
}

/** The cleaned copy of `doc`'s forms. Too long with all of them, it keeps to `focused`'s. */
export function cleanCopy(doc: Document, focused?: Element | null): CleanCopy {
  const controls = deepQueryAll(doc, CONTROLS).filter(isControl);
  const regions = regionsOf(controls, doc);
  const copy = (of: Element[]): CleanCopy => {
    const copier = new Copier(doc, of, new Mask());
    const html = copier.html();
    return { html, controls: copier.controls, cut: copier.cut };
  };
  const whole = copy(regions);
  const around = focused ? regions.find((region) => deepContains(region, focused)) : undefined;
  return whole.cut && around && regions.length > 1 ? { ...copy([around]), cut: true } : whole;
}
