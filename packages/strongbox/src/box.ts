// libsodium's crypto_box_easy, as Strongbox seals each message (CryptoBoxHelper.m): X25519 keys,
// XSalsa20-Poly1305, every part base64 (standard alphabet, padded). tweetnacl's box is the same
// construction, byte for byte.

import nacl from "tweetnacl";

export interface KeyPair {
  publicKey: string;
  secretKey: string;
}

export function keyPair(): KeyPair {
  const pair = nacl.box.keyPair();
  return { publicKey: toBase64(pair.publicKey), secretKey: toBase64(pair.secretKey) };
}

export function nonce(): string {
  return toBase64(nacl.randomBytes(nacl.box.nonceLength));
}

/** Seals `text` (UTF-8) for `theirPublicKey`. */
export function seal(text: string, nonceB64: string, theirPublicKey: string, mySecretKey: string): string {
  const sealed = nacl.box(
    new TextEncoder().encode(text),
    fromBase64(nonceB64),
    fromBase64(theirPublicKey),
    fromBase64(mySecretKey),
  );
  return toBase64(sealed);
}

/** Opens what `theirPublicKey` sealed for us; undefined if it wasn't (or was changed). */
export function open(
  sealed: string,
  nonceB64: string,
  theirPublicKey: string,
  mySecretKey: string,
): string | undefined {
  try {
    const text = nacl.box.open(
      fromBase64(sealed),
      fromBase64(nonceB64),
      fromBase64(theirPublicKey),
      fromBase64(mySecretKey),
    );
    return text ? new TextDecoder("utf-8", { fatal: true }).decode(text) : undefined;
  } catch {
    // a key or nonce of the wrong size, or not UTF-8
    return undefined;
  }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
