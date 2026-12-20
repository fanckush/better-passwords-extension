// A site's authenticator setup, as its QR code or "Open in your authenticator app" link gives it:
// an otpauth:// link with the secret key the codes are worked out from (docs/adding-codes.md). The
// key is worth as much as the password: it's never shown, logged or written to disk.

import { base32Decode, type OtpSetup, parseOtp } from "@app/otp";

export interface CodeSetup {
  /** The link, as the site gave it (or made from a key the user pasted). */
  uri: string;
  otp: OtpSetup;
  /** Who it says it's from, and for which account: the site's own words, for telling setups apart. */
  issuer: string;
  username: string;
}

/** Names from a page are shown: kept to one short line. */
const MAX_NAME = 80;
const name = (text: string) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that's what is taken out
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME);

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/**
 * Reads an otpauth://totp/ link. Undefined for anything else: another QR code, a counter-based
 * setup (hotp), an export of several (otpauth-migration), or one no code can be worked out from.
 */
export function readSetup(uri: string): CodeSetup | undefined {
  const text = uri.trim();
  if (!/^otpauth:\/\/totp\//i.test(text) || text.length > 2000) return undefined;
  const otp = parseOtp(text);
  if (!otp || !usable(otp)) return undefined;
  const url = new URL(text);
  const label = decoded(url.pathname.replace(/^\//, ""));
  const colon = label.indexOf(":");
  return {
    uri: text,
    otp,
    issuer: name(url.searchParams.get("issuer") || (colon < 0 ? "" : label.slice(0, colon))),
    username: name(colon < 0 ? label : label.slice(colon + 1)),
  };
}

function usable({ secret, digits, period }: OtpSetup): boolean {
  try {
    if (base32Decode(secret).length < 5) return false;
  } catch {
    return false;
  }
  return Number.isInteger(digits) && digits >= 4 && digits <= 10 && Number.isInteger(period) && period > 0;
}

/** What the user pasted: the link itself, or the key sites show for typing in. */
export function readPastedSetup(text: string): CodeSetup | undefined {
  const trimmed = text.trim();
  if (/^otpauth:/i.test(trimmed)) return readSetup(trimmed);
  // sites write the key in groups, with spaces or dashes
  const key = cleanKey(trimmed);
  if (key.length < 16 || !/^[A-Z2-7]+$/.test(key)) return undefined;
  return readSetup(`otpauth://totp/?secret=${key}`);
}

const cleanKey = (secret: string) => secret.replace(/[\s=-]/g, "").toUpperCase();

/** Whether two setups give the same codes: the same key, whatever the link says around it. */
export function sameSetup(a: OtpSetup, b: OtpSetup): boolean {
  return cleanKey(a.secret) === cleanKey(b.secret) && a.digits === b.digits && a.period === b.period;
}

/**
 * The link with `site` as its issuer: Apple Passwords suggests the logins of the site its issuer
 * names, and nothing for most names sites give themselves (docs/adding-codes.md).
 */
export function withIssuer({ uri }: CodeSetup, site: string): string {
  const url = new URL(uri);
  const params = [...url.searchParams].filter(([key]) => key.toLowerCase() !== "issuer");
  const query = [...params, ["issuer", site]].map(([key, value]) => `${key}=${encodeURIComponent(value ?? "")}`);
  return `${uri.split("?")[0]}?${query.join("&")}`;
}

/** What to copy for pasting elsewhere: the key alone, or the whole link where the key isn't all of it. */
export function copyableSetup({ uri, otp }: CodeSetup): string {
  const usual = otp.kind === "totp" && otp.digits === 6 && otp.period === 30 && otp.algorithm === "SHA-1";
  return usual ? cleanKey(otp.secret) : uri;
}
