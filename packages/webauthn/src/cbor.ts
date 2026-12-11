// The CBOR an authenticator writes: the attestation object and COSE public keys. Only what those
// need (integers, byte and text strings, maps), in CTAP2's canonical form: map keys sorted by their
// encoding, shorter first.

import { type Bytes, concat, utf8 } from "./bytes.ts";

export type CborValue = number | string | Uint8Array | CborMap;
export type CborMap = Map<number | string, CborValue>;

function head(major: number, length: number): Bytes {
  const type = major << 5;
  if (length < 24) return Uint8Array.of(type | length);
  if (length < 0x100) return Uint8Array.of(type | 24, length);
  if (length < 0x10000) return Uint8Array.of(type | 25, length >> 8, length & 0xff);
  if (length < 0x100000000) {
    return Uint8Array.of(type | 26, (length >>> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff);
  }
  throw new RangeError("too long for CBOR here");
}

export function encodeCbor(value: CborValue): Bytes {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new TypeError("only integers");
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = utf8(value);
    return concat(head(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  const entries = [...value].map(([key, item]) => [encodeCbor(key), encodeCbor(item)] as const);
  entries.sort(([a], [b]) => compareKeys(a, b));
  return concat(head(5, entries.length), ...entries.flat());
}

/** CTAP2's canonical order: shorter encodings first, then byte by byte. */
function compareKeys(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  }
  return 0;
}
