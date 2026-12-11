// What an authenticator answers (WebAuthn Level 3, §6): the client data the browser would collect,
// the authenticator data, and the signature or attestation over them. The client data is always
// built here, from where the request came from, never taken from the page.

import { type Bytes, concat, sha256, toBase64Url, utf8 } from "./bytes.ts";
import { type CborValue, encodeCbor } from "./cbor.ts";
import type { AssertionJSON, RegistrationJSON } from "./json.ts";
import { ES256, sign } from "./keys.ts";

const FLAG = { userPresent: 0x01, userVerified: 0x04, backupEligible: 0x08, backedUp: 0x10, attested: 0x40 };

/** Where a request came from, as the browser (not the page) says. */
export interface RequestOrigin {
  /** The frame's origin ("https://example.com"). */
  origin: string;
  /** The top page's origin, when the frame isn't of the same origin as every frame above it. */
  topOrigin?: string;
}

/** The client data JSON, in the order the spec's "limited verification" expects. */
export function clientData(type: "webauthn.get" | "webauthn.create", challenge: string, from: RequestOrigin): Bytes {
  const crossOrigin = from.topOrigin !== undefined;
  const data: Record<string, unknown> = { type, challenge, origin: from.origin, crossOrigin };
  if (from.topOrigin !== undefined) data.topOrigin = from.topOrigin;
  return utf8(JSON.stringify(data));
}

export interface AuthenticatorDataOptions {
  rpId: string;
  userVerified: boolean;
  /** Synced passkeys are backed up, and eligible for it. */
  synced: boolean;
  counter: number;
  /** For a new passkey: who made it (its AAGUID), its ID and public key. */
  attested?: { aaguid: Uint8Array; credentialId: Uint8Array; cosePublicKey: Uint8Array };
}

export async function authenticatorData(options: AuthenticatorDataOptions): Promise<Bytes> {
  const { rpId, userVerified, synced, counter, attested } = options;
  let flags = FLAG.userPresent;
  if (userVerified) flags |= FLAG.userVerified;
  if (synced) flags |= FLAG.backupEligible | FLAG.backedUp;
  if (attested) flags |= FLAG.attested;
  const count = new Uint8Array(4);
  new DataView(count.buffer).setUint32(0, counter >>> 0);
  const parts: Uint8Array[] = [await sha256(utf8(rpId)), Uint8Array.of(flags), count];
  if (attested) {
    if (attested.aaguid.length !== 16) throw new TypeError("an AAGUID has 16 bytes");
    const length = new Uint8Array(2);
    new DataView(length.buffer).setUint16(0, attested.credentialId.length);
    parts.push(attested.aaguid, length, attested.credentialId, attested.cosePublicKey);
  }
  return concat(...parts);
}

export interface AssertionOptions {
  rpId: string;
  challenge: string;
  from: RequestOrigin;
  credentialId: Uint8Array;
  /** The site's id for the user, as saved with the passkey (absent for some imported ones). */
  userHandle?: Uint8Array;
  /** PKCS #8. */
  privateKey: Bytes;
  counter: number;
  userVerified: boolean;
  synced: boolean;
}

/** A signed answer to a sign-in request. */
export async function assertion(options: AssertionOptions): Promise<AssertionJSON> {
  const data = clientData("webauthn.get", options.challenge, options.from);
  const authData = await authenticatorData(options);
  const signature = await sign(options.privateKey, concat(authData, await sha256(data)));
  const id = toBase64Url(options.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    authenticatorAttachment: "platform",
    response: {
      clientDataJSON: toBase64Url(data),
      authenticatorData: toBase64Url(authData),
      signature: toBase64Url(signature),
      ...(options.userHandle ? { userHandle: toBase64Url(options.userHandle) } : {}),
    },
    clientExtensionResults: {},
  };
}

export interface RegistrationOptions {
  rpId: string;
  challenge: string;
  from: RequestOrigin;
  aaguid: Uint8Array;
  credentialId: Uint8Array;
  cosePublicKey: Uint8Array;
  spkiPublicKey: Uint8Array;
  userVerified: boolean;
  synced: boolean;
  /** The site asked whether the passkey is discoverable (the credProps extension). */
  credProps?: boolean;
}

/** The answer to a request to save a new passkey: no attestation ("none"), as synced passkeys give. */
export async function registration(options: RegistrationOptions): Promise<RegistrationJSON> {
  const data = clientData("webauthn.create", options.challenge, options.from);
  const authData = await authenticatorData({
    ...options,
    counter: 0,
    attested: { aaguid: options.aaguid, credentialId: options.credentialId, cosePublicKey: options.cosePublicKey },
  });
  const attestation = encodeCbor(
    new Map<string, CborValue>([
      ["fmt", "none"],
      ["attStmt", new Map()],
      ["authData", authData],
    ]),
  );
  const id = toBase64Url(options.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    authenticatorAttachment: "platform",
    response: {
      clientDataJSON: toBase64Url(data),
      attestationObject: toBase64Url(attestation),
      authenticatorData: toBase64Url(authData),
      transports: ["hybrid", "internal"],
      publicKey: toBase64Url(options.spkiPublicKey),
      publicKeyAlgorithm: ES256,
    },
    clientExtensionResults: options.credProps ? { credProps: { rk: true } } : {},
  };
}
