// Passkeys as Bitwarden keeps them: on a login, in `login.fido2Credentials` (one at most, as
// Bitwarden's apps write it), every field an EncString but the creation date. Written the way
// Bitwarden's own clients write them, so either side can use a passkey the other saved:
//
// - credentialId: a UUID, which sites get as its 16 bytes; one imported from elsewhere (any
//   length) is "b64." and its base64url
// - keyValue: the private key, PKCS #8 in base64url; keyType "public-key", keyAlgorithm "ECDSA",
//   keyCurve "P-256"
// - userHandle: base64url; counter: decimal; discoverable: "true" or "false"

import { decryptText, encryptText, type SymmetricKey } from "./crypto.ts";

/** A passkey's fields as /sync gives them. */
export interface Fido2CredentialData {
  credentialId: string;
  keyType: string;
  keyAlgorithm: string;
  keyCurve: string;
  keyValue: string;
  rpId: string;
  userHandle: string | null;
  userName: string | null;
  counter: string;
  rpName: string | null;
  userDisplayName: string | null;
  discoverable: string;
  creationDate: string;
}

/** A passkey, decrypted. */
export interface VaultPasskey {
  /** As Bitwarden keeps it: a UUID, or "b64." and the ID (see passkeyIdBytes). */
  credentialId: string;
  /** The private key: PKCS #8, base64url. */
  keyValue: string;
  rpId: string;
  /** base64url, if saved. */
  userHandle?: string;
  userName?: string;
  userDisplayName?: string;
  rpName?: string;
  counter: number;
  /** Offered without the site naming it (a resident key): every passkey we save is. */
  discoverable: boolean;
  creationDate: string;
}

/** The algorithm Bitwarden's passkeys use (and the only one it makes). */
export const PASSKEY_KEY = { keyType: "public-key", keyAlgorithm: "ECDSA", keyCurve: "P-256" } as const;

/**
 * Bitwarden's AAGUID, the "maker" a new passkey names: sites show where a passkey is kept by it
 * ("Bitwarden"), and a passkey we save is kept in Bitwarden.
 */
export const BITWARDEN_AAGUID = "d548826e-79b4-db40-a3d8-11116f7e8349";

/** A login's passkey, decrypted, if it has one Bitwarden's apps could use (P-256, ECDSA). */
export async function decryptPasskey(credentials: unknown, key: SymmetricKey): Promise<VaultPasskey | undefined> {
  if (!Array.isArray(credentials) || credentials.length === 0) return undefined;
  const data = credentials[0] as Fido2CredentialData;
  const text = (value: string | null | undefined) => (value ? decryptText(value, key) : Promise.resolve(""));
  const [keyType, keyAlgorithm, keyCurve] = await Promise.all([
    text(data.keyType),
    text(data.keyAlgorithm),
    text(data.keyCurve),
  ]);
  if (
    keyType !== PASSKEY_KEY.keyType ||
    keyAlgorithm !== PASSKEY_KEY.keyAlgorithm ||
    keyCurve !== PASSKEY_KEY.keyCurve
  ) {
    return undefined;
  }
  const [credentialId, keyValue, rpId, userHandle, userName, userDisplayName, rpName, counter, discoverable] =
    await Promise.all([
      text(data.credentialId),
      text(data.keyValue),
      text(data.rpId),
      text(data.userHandle),
      text(data.userName),
      text(data.userDisplayName),
      text(data.rpName),
      text(data.counter),
      text(data.discoverable),
    ]);
  if (!credentialId || !keyValue || !rpId) return undefined;
  const count = Number.parseInt(counter, 10);
  return {
    credentialId,
    keyValue,
    rpId,
    ...(userHandle ? { userHandle } : {}),
    ...(userName ? { userName } : {}),
    ...(userDisplayName ? { userDisplayName } : {}),
    ...(rpName ? { rpName } : {}),
    counter: Number.isFinite(count) && count > 0 ? count : 0,
    discoverable: discoverable.toLowerCase() === "true",
    creationDate: data.creationDate,
  };
}

/** A passkey's fields encrypted with the item's key, as Bitwarden's apps send them. */
export async function encryptPasskey(passkey: VaultPasskey, key: SymmetricKey): Promise<Fido2CredentialData> {
  const text = (value: string) => encryptText(value, key);
  const optional = (value: string | undefined) => (value ? text(value) : Promise.resolve(null));
  const [keyType, keyAlgorithm, keyCurve, credentialId, keyValue, rpId, counter, discoverable] = await Promise.all([
    text(PASSKEY_KEY.keyType),
    text(PASSKEY_KEY.keyAlgorithm),
    text(PASSKEY_KEY.keyCurve),
    text(passkey.credentialId),
    text(passkey.keyValue),
    text(passkey.rpId),
    text(String(passkey.counter)),
    text(passkey.discoverable ? "true" : "false"),
  ]);
  const [userHandle, userName, userDisplayName, rpName] = await Promise.all([
    optional(passkey.userHandle),
    optional(passkey.userName),
    optional(passkey.userDisplayName),
    optional(passkey.rpName),
  ]);
  return {
    credentialId,
    keyType,
    keyAlgorithm,
    keyCurve,
    keyValue,
    rpId,
    userHandle,
    userName,
    counter,
    rpName,
    userDisplayName,
    discoverable,
    creationDate: passkey.creationDate,
  };
}

/** How many saved items carry a passkey: known while locked too, as which items do isn't encrypted. */
export function countPasskeys(
  ciphers: readonly { login?: { fido2Credentials?: unknown } | null; deletedDate?: string | null }[],
): number {
  return ciphers.filter(
    (cipher) =>
      !cipher.deletedDate && Array.isArray(cipher.login?.fido2Credentials) && cipher.login.fido2Credentials.length > 0,
  ).length;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A kept credential ID as the bytes sites know it by; undefined for one that isn't either form. */
export function passkeyIdBytes(credentialId: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    if (credentialId.startsWith("b64.")) {
      const base64 = credentialId.slice(4).replace(/-/g, "+").replace(/_/g, "/");
      const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "="));
      return Uint8Array.from(binary, (c) => c.charCodeAt(0));
    }
    if (!UUID.test(credentialId)) return undefined;
    const hex = credentialId.replace(/-/g, "");
    return Uint8Array.from({ length: 16 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
  } catch {
    return undefined;
  }
}
