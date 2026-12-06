// The words pages use for what their fields and forms are for, in every language we know. Field
// detection trusts the page's markup first (`autocomplete`, input types, how many password fields a
// form has); these words are for what markup leaves unsaid: a sign-in button's label, a code
// field's placeholder.
//
// One file per language, each filling in what it knows of `Lexicon`. Every language is matched on
// every page, whatever the page or the browser says its language is: pages often don't say, or say
// wrong, and mix languages (English names and ids, translated labels).
//
// These are words read on pages, not the extension's own copy: they never go in `_locales`.

import { ar } from "./ar.ts";
import { de } from "./de.ts";
import { en } from "./en.ts";
import { es } from "./es.ts";
import { fa } from "./fa.ts";
import { fr } from "./fr.ts";
import { he } from "./he.ts";
import { hi } from "./hi.ts";
import { id } from "./id.ts";
import { it } from "./it.ts";
import { ja } from "./ja.ts";
import { ko } from "./ko.ts";
import { nl } from "./nl.ts";
import { pl } from "./pl.ts";
import { pt } from "./pt.ts";
import { ru } from "./ru.ts";
import { th } from "./th.ts";
import { tr } from "./tr.ts";
import { uk } from "./uk.ts";
import { vi } from "./vi.ts";
import { zh } from "./zh.ts";

/**
 * What a language's pages say, by meaning. Each entry is a regular expression's source, matched
 * anywhere in the page's text. Both are folded first (see `fold`), so "Créer un compte" also
 * matches "CREER UN COMPTE", and an entry needs no capitals or accents. A space stands for any
 * spaces, `_` or `-`, or none, so "sign up" matches "Sign up", "signup" and "sign_up".
 *
 * Keep entries specific: a word that also means something else turns features off (or on) where
 * they shouldn't be. A phrase is safer than a single word, and a test with the page's real wording
 * is better still.
 */
export interface Lexicon {
  /** A username or account name, or the account's email or phone, as a sign-in field's label. */
  username?: string[];
  /** An email address. */
  email?: string[];
  /** A password, as a field's label. */
  password?: string[];
  /** Creating an account: a sign-up form's button, or its name. */
  signUp?: string[];
  /** Signing in: a sign-in form's button, or its name. Sign-up wording that holds these doesn't count. */
  signIn?: string[];
  /** A field that may be left empty. */
  optional?: string[];
  /** The person's own name (only sign-ups ask for it), never a username. */
  personName?: string[];
  /** A newsletter, or subscribing to one. */
  newsletter?: string[];
  /** A link to reset a forgotten password. */
  passwordReset?: string[];
  /** A search box. */
  search?: string[];
  /** A sign-in's verification code, whatever the field looks like. */
  oneTimeCode?: string[];
  /** A code of some kind, which is a verification code if the field takes a short number. */
  maybeCode?: string[];
  /** Codes and numbers that aren't a sign-in's: card, postal, phone, coupon, captcha, recovery. */
  notCode?: string[];
  /** A payment card's number. */
  cardNumber?: string[];
  /** A payment card's security code (CVC). */
  cardCode?: string[];
  /** A payment card's expiry date. */
  cardExpiry?: string[];
  /** A month (a card's expiry month). */
  month?: string[];
  /** A year (a card's expiry year). */
  year?: string[];
  /** The name on a payment card. */
  cardHolder?: string[];
  /** A date of birth: a date that isn't a card's. */
  birthDate?: string[];
}

export const LEXICONS: Readonly<Record<string, Lexicon>> = {
  en,
  de,
  fr,
  es,
  it,
  pt,
  nl,
  pl,
  tr,
  ru,
  uk,
  zh,
  ja,
  ko,
  ar,
  fa,
  he,
  hi,
  id,
  th,
  vi,
};

/** Arabic and Persian letters written more than one way, as one. */
const ARABIC_VARIANTS: Record<string, string> = {
  "\u0649": "\u064a", // alef maksura: yeh
  "\u06cc": "\u064a", // Persian yeh: yeh
  "\u06a9": "\u0643", // Persian keheh: kaf
  "\u0629": "\u0647", // teh marbuta: heh
};

/**
 * Text as it's matched: compatibility forms unified (full-width Latin, half-width katakana,
 * Arabic presentation forms), accents on Latin letters dropped ("é", "ü", "ç", "ğ", "ậ"), Arabic
 * vowel marks, hamza seats and tatweel dropped, Hebrew points dropped, invisible joiners dropped
 * (Persian's "ثبت‌نام"), lowercase. Other marks are part of their letter and stay: Cyrillic "й"
 * and "ё", Japanese dakuten, Hangul, Devanagari and Thai vowel signs.
 */
export function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/([a-z])[\u0300-\u036f]+/gi, "$1")
    .replace(/[\u064b-\u065f\u0670\u0640\u0591-\u05c7\u200b-\u200d\u00ad]/g, "")
    .replace(/[\u0649\u06cc\u06a9\u0629]/g, (letter) => ARABIC_VARIANTS[letter] ?? letter)
    .normalize("NFC")
    .toLowerCase();
}

/** One meaning's entries in every language, matched as one. */
export class Words {
  readonly #pattern: RegExp;
  readonly #all: RegExp;

  constructor(entries: string[]) {
    const source = entries.map((entry) => `(?:${fold(entry).replaceAll(" ", "[\\s_-]*")})`).join("|");
    this.#pattern = new RegExp(source, "u");
    this.#all = new RegExp(source, "gu");
  }

  /** Says it anywhere in `text`. */
  test(text: string): boolean {
    return this.#pattern.test(fold(text));
  }

  /** `text`, folded, without what says it. */
  erase(text: string): string {
    return fold(text).replace(this.#all, " ");
  }
}

function words(meaning: keyof Lexicon): Words {
  return new Words(Object.values(LEXICONS).flatMap((lexicon) => lexicon[meaning] ?? []));
}

export const USERNAME = words("username");
export const EMAIL = words("email");
export const PASSWORD = words("password");
export const SIGN_UP = words("signUp");
const SIGN_IN_WORDS = words("signIn");
export const OPTIONAL = words("optional");
export const PERSON_NAME = words("personName");
export const NEWSLETTER = words("newsletter");
export const PASSWORD_RESET = words("passwordReset");
export const SEARCH = words("search");
export const ONE_TIME_CODE = words("oneTimeCode");
export const MAYBE_CODE = words("maybeCode");
export const NOT_CODE = words("notCode");
export const CARD_NUMBER = words("cardNumber");
export const CARD_CODE = words("cardCode");
export const CARD_EXPIRY = words("cardExpiry");
export const MONTH = words("month");
export const YEAR = words("year");
export const CARD_HOLDER = words("cardHolder");
export const BIRTH_DATE = words("birthDate");

/**
 * Says it signs in, other than as part of signing up: German's and Dutch's word for signing in
 * also signs up ("Kostenlos anmelden"), and "Already registered? Log in" still signs in.
 */
export const SIGN_IN = {
  test: (text: string): boolean => SIGN_IN_WORDS.test(SIGN_UP.erase(text)),
};
