// The vault, decrypted: logins and cards as the extension fills them, which sites each one matches (Bitwarden's
// own rules, per URI), and the requests that save a new login or a new password. Decrypted data only
// ever lives in memory; what's stored is /sync's answer as it came, still encrypted.

import { getDomain } from "tldts";
import type { CipherData, CipherRequest, SyncData } from "./client.ts";
import {
  decrypt,
  decryptRsa,
  decryptText,
  encryptText,
  importPrivateKey,
  type SymmetricKey,
  stretch,
  symmetricKey,
} from "./crypto.ts";
import { decryptPasskey, encryptPasskey, type VaultPasskey } from "./passkeys.ts";

/** The kinds of items, by Bitwarden's numbers. Stored unencrypted, so known while locked too. */
export const CipherType = { Login: 1, SecureNote: 2, Card: 3, Identity: 4, SshKey: 5 } as const;

/** How a saved URI matches a page, by Bitwarden's numbers. Null on a URI means the default. */
export const UriMatch = { Domain: 0, Host: 1, StartsWith: 2, Exact: 3, RegularExpression: 4, Never: 5 } as const;

export interface VaultLogin {
  id: string;
  organizationId: string | null;
  name: string;
  username: string;
  password: string;
  /** The authenticator setup, as saved (a secret, otpauth:// or steam://). */
  totp: string | null;
  uris: { uri: string; match: number | null }[];
  /** Its passkey, if it has one Bitwarden's apps could use. */
  passkey?: VaultPasskey;
  /** The user asked to type the master password again before this login is used. */
  reprompt: boolean;
  revisionDate: string;
}

export interface VaultCard {
  id: string;
  organizationId: string | null;
  name: string;
  holder: string;
  /** As saved ("Visa", "Mastercard"…), or empty. */
  brand: string;
  number: string;
  /** Left out when the month or year isn't saved, or isn't one. */
  expiry?: { month: number; year: number };
  code: string;
  /** The user asked to type the master password again before this card is used. */
  reprompt: boolean;
  revisionDate: string;
}

/** The keys a vault opens with: the user's, and each organization's shared with them. */
export interface VaultKeys {
  user: SymmetricKey;
  organizations: Map<string, SymmetricKey>;
}

export interface Vault {
  keys: VaultKeys;
  logins: VaultLogin[];
  cards: VaultCard[];
  /** Items that couldn't be decrypted (a key we don't have): left out, but counted. */
  unreadable: number;
}

/** Opens the user key with the master key. Fails ("wrong key") on a wrong master password. */
export async function openUserKey(protectedUserKey: string, masterKey: Uint8Array<ArrayBuffer>): Promise<SymmetricKey> {
  return symmetricKey(await decrypt(protectedUserKey, await stretch(masterKey)));
}

export async function decryptVault(sync: SyncData, user: SymmetricKey): Promise<Vault> {
  const keys: VaultKeys = { user, organizations: new Map() };
  const orgs = sync.profile.organizations.filter((org) => org.key && org.enabled !== false);
  if (orgs.length > 0 && sync.profile.privateKey) {
    const privateKey = await importPrivateKey(await decrypt(sync.profile.privateKey, user));
    for (const org of orgs) {
      try {
        keys.organizations.set(org.id, symmetricKey(await decryptRsa(org.key as string, privateKey)));
      } catch {
        // an organization whose key won't open: its items are counted as unreadable below
      }
    }
  }
  const logins: VaultLogin[] = [];
  const cards: VaultCard[] = [];
  let unreadable = 0;
  for (const cipher of sync.ciphers) {
    if (cipher.deletedDate) continue;
    try {
      if (cipher.type === CipherType.Login && cipher.login) logins.push(await decryptLogin(cipher, keys));
      else if (cipher.type === CipherType.Card && cipher.card) cards.push(await decryptCard(cipher, keys));
    } catch {
      unreadable++;
    }
  }
  return { keys, logins, cards, unreadable };
}

/** The key a cipher's fields are encrypted with: its own, else its organization's or the user's. */
export async function cipherKey(
  cipher: Pick<CipherData, "organizationId" | "key">,
  keys: VaultKeys,
): Promise<SymmetricKey> {
  const owner = cipher.organizationId ? keys.organizations.get(cipher.organizationId) : keys.user;
  if (!owner) throw new Error("no key for this item's organization");
  return cipher.key ? symmetricKey(await decrypt(cipher.key, owner)) : owner;
}

async function decryptLogin(cipher: CipherData, keys: VaultKeys): Promise<VaultLogin> {
  const key = await cipherKey(cipher, keys);
  const text = async (value: string | null | undefined) => (value ? decryptText(value, key) : "");
  const login = cipher.login as NonNullable<CipherData["login"]>;
  const uris: VaultLogin["uris"] = [];
  for (const entry of login.uris ?? []) {
    if (entry.uri) uris.push({ uri: await text(entry.uri), match: entry.match });
  }
  // a passkey that won't decrypt leaves the login usable for its password
  const passkey = await decryptPasskey(login.fido2Credentials, key).catch(() => undefined);
  return {
    id: cipher.id,
    organizationId: cipher.organizationId,
    name: await text(cipher.name),
    username: await text(login.username),
    password: await text(login.password),
    totp: login.totp ? await text(login.totp) : null,
    uris,
    ...(passkey ? { passkey } : {}),
    reprompt: cipher.reprompt === 1,
    revisionDate: cipher.revisionDate,
  };
}

async function decryptCard(cipher: CipherData, keys: VaultKeys): Promise<VaultCard> {
  const key = await cipherKey(cipher, keys);
  const text = async (value: string | null | undefined) => (value ? decryptText(value, key) : "");
  const card = cipher.card as NonNullable<CipherData["card"]>;
  const expiry = cardExpiry(await text(card.expMonth), await text(card.expYear));
  return {
    id: cipher.id,
    organizationId: cipher.organizationId,
    name: await text(cipher.name),
    holder: await text(card.cardholderName),
    brand: await text(card.brand),
    number: await text(card.number),
    ...(expiry ? { expiry } : {}),
    code: await text(card.code),
    reprompt: cipher.reprompt === 1,
    revisionDate: cipher.revisionDate,
  };
}

/** A card's expiry from what Bitwarden keeps: the month as "1" to "12", the year as typed ("2027", or "27"). */
export function cardExpiry(month: string, year: string): { month: number; year: number } | undefined {
  const m = Number.parseInt(month.trim(), 10);
  let y = Number.parseInt(year.trim(), 10);
  if (!(m >= 1 && m <= 12) || !(y >= 0)) return undefined;
  if (year.trim().length <= 2) y += 2000;
  if (y < 2000 || y > 2999) return undefined;
  return { month: m, year: y };
}

/** A saved URI as a URL: Bitwarden lets people save "example.com" without a scheme. */
function asUrl(uri: string): URL | undefined {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(uri) ? uri : `https://${uri}`);
  } catch {
    return undefined;
  }
}

/** The registrable domain ("example.co.uk"), or the host itself for IPs and local names. */
function baseDomain(hostname: string): string {
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}

/** Whether a saved URI matches the page at `url`, by its own rule or `defaultMatch`. */
export function uriMatches(
  saved: VaultLogin["uris"][number],
  url: URL,
  defaultMatch: number = UriMatch.Domain,
): boolean {
  const rule = saved.match ?? defaultMatch;
  if (rule === UriMatch.Never) return false;
  if (rule === UriMatch.RegularExpression) {
    try {
      return new RegExp(saved.uri, "i").test(url.href);
    } catch {
      return false;
    }
  }
  if (rule === UriMatch.Exact) return saved.uri === url.href;
  if (rule === UriMatch.StartsWith) return url.href.startsWith(saved.uri);
  const target = asUrl(saved.uri);
  if (!target || !/^https?:$/.test(target.protocol)) return false;
  if (rule === UriMatch.Host) return target.host.toLowerCase() === url.host.toLowerCase();
  return baseDomain(target.hostname.toLowerCase()) === baseDomain(url.hostname.toLowerCase());
}

/** The logins for the page at `url`. */
export function loginsFor(vault: Pick<Vault, "logins">, url: URL, defaultMatch?: number): VaultLogin[] {
  return vault.logins.filter((login) => login.uris.some((uri) => uriMatches(uri, url, defaultMatch)));
}

/** The most logins searchLogins returns. */
export const SEARCH_LIMIT = 50;

/**
 * The logins whose name, username or a saved site contains `text`, case ignored: the most recently
 * changed first, at most SEARCH_LIMIT. Sites match by hostname, so "login" doesn't find every
 * `/login` page; a regular expression saved as a site is searched as written.
 */
export function searchLogins(vault: Pick<Vault, "logins">, text: string): VaultLogin[] {
  const query = text.trim().toLowerCase();
  if (!query) return [];
  const has = (value: string) => value.toLowerCase().includes(query);
  return vault.logins
    .filter(
      (login) =>
        has(login.name) ||
        has(login.username) ||
        login.uris.some(({ uri, match }) =>
          has(match === UriMatch.RegularExpression ? uri : (asUrl(uri)?.hostname ?? uri)),
        ),
    )
    .sort((a, b) => b.revisionDate.localeCompare(a.revisionDate))
    .slice(0, SEARCH_LIMIT);
}

/**
 * A new login, encrypted with the user key (personal vault, no folder). `totp`: an authenticator
 * setup, which may be all it holds (no `password`).
 */
export async function newLoginRequest(
  login: { name: string; username: string; password?: string; uri: string; totp?: string },
  keys: VaultKeys,
): Promise<CipherRequest> {
  const key = keys.user;
  return {
    type: 1,
    organizationId: null,
    folderId: null,
    favorite: false,
    reprompt: 0,
    key: null,
    notes: null,
    name: await encryptText(login.name, key),
    login: {
      username: login.username ? await encryptText(login.username, key) : null,
      password: login.password === undefined ? null : await encryptText(login.password, key),
      totp: login.totp === undefined ? null : await encryptText(login.totp, key),
      uris: [{ uri: await encryptText(login.uri, key), match: null }],
    },
  };
}

/** The logins whose passkey is for `rpId` (exactly: a passkey belongs to one relying party ID). */
export function passkeysFor(vault: Pick<Vault, "logins">, rpId: string): VaultLogin[] {
  const site = rpId.toLowerCase();
  return vault.logins.filter((login) => login.passkey?.rpId.toLowerCase() === site);
}

/** A new login holding only a passkey (no password), encrypted with the user key (personal vault, no folder). */
export async function newPasskeyLoginRequest(
  login: { name: string; username: string; uri: string; passkey: VaultPasskey },
  keys: VaultKeys,
): Promise<CipherRequest> {
  const key = keys.user;
  return {
    type: CipherType.Login,
    organizationId: null,
    folderId: null,
    favorite: false,
    reprompt: 0,
    key: null,
    notes: null,
    name: await encryptText(login.name, key),
    login: {
      username: login.username ? await encryptText(login.username, key) : null,
      password: null,
      totp: null,
      uris: [{ uri: await encryptText(login.uri, key), match: null }],
      fido2Credentials: [await encryptPasskey(login.passkey, key)],
    },
  };
}

/**
 * A saved login with `passkey` as its passkey (added, or its counter moved on), everything else
 * kept. A login without a username takes the passkey's, as Bitwarden's apps do.
 */
export async function passkeyRequest(
  cipher: CipherData,
  passkey: VaultPasskey,
  keys: VaultKeys,
): Promise<CipherRequest> {
  const key = await cipherKey(cipher, keys);
  const login = cipher.login ?? { username: null, password: null, totp: null, uris: null };
  const username = login.username ?? (passkey.userName ? await encryptText(passkey.userName, key) : null);
  return {
    type: CipherType.Login,
    organizationId: cipher.organizationId,
    folderId: cipher.folderId,
    favorite: cipher.favorite,
    reprompt: cipher.reprompt,
    key: cipher.key,
    name: cipher.name,
    notes: cipher.notes,
    fields: cipher.fields ?? null,
    login: { ...login, username, fido2Credentials: [await encryptPasskey(passkey, key)] },
    passwordHistory: cipher.passwordHistory ?? null,
    lastKnownRevisionDate: cipher.revisionDate,
  };
}

/** A card's fields as typed, to save. Empty ones are left out of the item. */
export interface CardFields {
  holder: string;
  brand: string;
  number: string;
  expiry?: { month: number; year: number };
  code: string;
}

async function encryptCard(card: CardFields, key: SymmetricKey): Promise<NonNullable<CipherData["card"]>> {
  const text = (value: string) => (value ? encryptText(value, key) : Promise.resolve(null));
  return {
    cardholderName: await text(card.holder),
    brand: await text(card.brand),
    number: await text(card.number),
    // as Bitwarden's apps save them: the month without a leading zero, the year with four digits
    expMonth: await text(card.expiry ? String(card.expiry.month) : ""),
    expYear: await text(card.expiry ? String(card.expiry.year) : ""),
    code: await text(card.code),
  };
}

/** A new card named `name`, encrypted with the user key (personal vault, no folder). */
export async function newCardRequest(name: string, card: CardFields, keys: VaultKeys): Promise<CipherRequest> {
  const key = keys.user;
  return {
    type: CipherType.Card,
    organizationId: null,
    folderId: null,
    favorite: false,
    reprompt: 0,
    key: null,
    notes: null,
    name: await encryptText(name, key),
    card: await encryptCard(card, key),
  };
}

/** A saved card with new fields, everything else about it kept. */
export async function cardUpdateRequest(cipher: CipherData, card: CardFields, keys: VaultKeys): Promise<CipherRequest> {
  return {
    type: CipherType.Card,
    organizationId: cipher.organizationId,
    folderId: cipher.folderId,
    favorite: cipher.favorite,
    reprompt: cipher.reprompt,
    key: cipher.key,
    name: cipher.name,
    notes: cipher.notes,
    fields: cipher.fields ?? null,
    card: await encryptCard(card, await cipherKey(cipher, keys)),
    lastKnownRevisionDate: cipher.revisionDate,
  };
}

/** A saved login with a new password; the old one goes into its password history, as Bitwarden does. */
export async function newPasswordRequest(
  cipher: CipherData,
  password: string,
  keys: VaultKeys,
): Promise<CipherRequest> {
  const key = await cipherKey(cipher, keys);
  const login = cipher.login ?? { username: null, password: null, totp: null, uris: null };
  const history = [...(cipher.passwordHistory ?? [])];
  if (login.password) history.unshift({ password: login.password, lastUsedDate: new Date().toISOString() });
  return {
    type: 1,
    organizationId: cipher.organizationId,
    folderId: cipher.folderId,
    favorite: cipher.favorite,
    reprompt: cipher.reprompt,
    key: cipher.key,
    name: cipher.name,
    notes: cipher.notes,
    fields: cipher.fields ?? null,
    login: { ...login, password: await encryptText(password, key) },
    // Bitwarden keeps the last five
    passwordHistory: history.slice(0, 5),
    lastKnownRevisionDate: cipher.revisionDate,
  };
}

/** A saved login with `totp` as its authenticator setup, everything else kept. */
export async function totpRequest(cipher: CipherData, totp: string, keys: VaultKeys): Promise<CipherRequest> {
  const key = await cipherKey(cipher, keys);
  const login = cipher.login ?? { username: null, password: null, totp: null, uris: null };
  return {
    type: CipherType.Login,
    organizationId: cipher.organizationId,
    folderId: cipher.folderId,
    favorite: cipher.favorite,
    reprompt: cipher.reprompt,
    key: cipher.key,
    name: cipher.name,
    notes: cipher.notes,
    fields: cipher.fields ?? null,
    login: { ...login, totp: await encryptText(totp, key) },
    passwordHistory: cipher.passwordHistory ?? null,
    lastKnownRevisionDate: cipher.revisionDate,
  };
}
