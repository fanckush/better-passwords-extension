// Passkey keys: ECDSA over P-256 with SHA-256 (COSE algorithm -7, "ES256"), the one every site
// accepts and the only one Bitwarden keeps. Private keys travel as PKCS #8, public ones to sites
// as COSE (in the attestation) and SPKI (getPublicKey()).

import { type Bytes, concat, fromBase64Url } from "./bytes.ts";
import { encodeCbor } from "./cbor.ts";

/** COSE's number for ES256. */
export const ES256 = -7;

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const;

export interface NewKey {
  /** PKCS #8, to keep. */
  privateKey: Bytes;
  /** COSE_Key, for the attestation. */
  cosePublicKey: Bytes;
  /** SubjectPublicKeyInfo (DER), for the page's getPublicKey(). */
  spkiPublicKey: Bytes;
}

export async function newKey(): Promise<NewKey> {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const [privateKey, spki, jwk] = await Promise.all([
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
    crypto.subtle.exportKey("spki", pair.publicKey),
    crypto.subtle.exportKey("jwk", pair.publicKey),
  ]);
  return { privateKey: new Uint8Array(privateKey), cosePublicKey: coseKey(jwk), spkiPublicKey: new Uint8Array(spki) };
}

/** The public half of a kept private key, as newKey gives it. */
export async function publicKeys(privateKey: Bytes): Promise<Omit<NewKey, "privateKey">> {
  const key = await crypto.subtle.importKey("pkcs8", privateKey, ALGORITHM, true, ["sign"]);
  const { d: _, key_ops: __, ...jwk } = await crypto.subtle.exportKey("jwk", key);
  const publicKey = await crypto.subtle.importKey("jwk", { ...jwk, key_ops: ["verify"] }, ALGORITHM, true, ["verify"]);
  return {
    cosePublicKey: coseKey(jwk),
    spkiPublicKey: new Uint8Array(await crypto.subtle.exportKey("spki", publicKey)),
  };
}

/** An EC2 COSE_Key: kty 2, alg -7, crv 1 (P-256), x, y. */
function coseKey(jwk: JsonWebKey): Bytes {
  if (!jwk.x || !jwk.y) throw new TypeError("not an EC public key");
  return encodeCbor(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, ES256],
      [-1, 1],
      [-2, fromBase64Url(jwk.x)],
      [-3, fromBase64Url(jwk.y)],
    ]),
  );
}

/** Signs `data` with a PKCS #8 private key: the DER signature WebAuthn wants. */
export async function sign(privateKey: Bytes, data: Bytes): Promise<Bytes> {
  const key = await crypto.subtle.importKey("pkcs8", privateKey, ALGORITHM, false, ["sign"]);
  return derSignature(new Uint8Array(await crypto.subtle.sign(SIGN, key, data)));
}

/** Web Crypto's signature (r and s, 32 bytes each) as ASN.1 DER, as WebAuthn sends ES256 signatures. */
export function derSignature(raw: Uint8Array): Bytes {
  if (raw.length !== 64) throw new TypeError("not a P-256 signature");
  const integer = (half: Uint8Array) => {
    let start = 0;
    while (start < half.length - 1 && half[start] === 0) start++;
    let bytes = half.slice(start);
    // a leading 1 bit would read as negative
    if ((bytes[0] as number) & 0x80) bytes = concat(Uint8Array.of(0), bytes);
    return concat(Uint8Array.of(0x02, bytes.length), bytes);
  };
  const body = concat(integer(raw.subarray(0, 32)), integer(raw.subarray(32)));
  return concat(Uint8Array.of(0x30, body.length), body);
}
