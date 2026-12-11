import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { describe, expect, it } from "vitest";
import {
  assertion,
  clientData,
  derSignature,
  encodeCbor,
  fromBase64Url,
  newKey,
  publicKeys,
  registration,
  toBase64Url,
  uuidBytes,
  uuidText,
} from "../../src/index.ts";

// What a site checks, done by a server library that knows nothing of this package
// (@simplewebauthn/server): whatever it accepts, real sites accept too.

const ORIGIN = "https://shop.example.com";
const RP_ID = "example.com";
const AAGUID = uuidBytes("d548826e-79b4-db40-a3d8-11116f7e8349");
const challenge = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

async function register(options: { userVerified?: boolean; credProps?: boolean } = {}) {
  const key = await newKey();
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  const expectedChallenge = challenge();
  const response = await registration({
    rpId: RP_ID,
    challenge: expectedChallenge,
    from: { origin: ORIGIN },
    aaguid: AAGUID,
    credentialId,
    cosePublicKey: key.cosePublicKey,
    spkiPublicKey: key.spkiPublicKey,
    userVerified: options.userVerified ?? true,
    synced: true,
    ...(options.credProps ? { credProps: true } : {}),
  });
  return { key, credentialId, expectedChallenge, response };
}

describe("registration", () => {
  it("is accepted as a new passkey, with no attestation", async () => {
    const { response, expectedChallenge, credentialId } = await register();
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      requireUserVerification: true,
    });
    expect(result.verified).toBe(true);
    const info = result.registrationInfo;
    expect(info?.fmt).toBe("none");
    expect(info?.aaguid).toBe("d548826e-79b4-db40-a3d8-11116f7e8349");
    expect(info?.credential.id).toBe(toBase64Url(credentialId));
    expect(info?.credentialDeviceType).toBe("multiDevice");
    expect(info?.credentialBackedUp).toBe(true);
    expect(info?.credential.counter).toBe(0);
  });

  it("is refused where the site requires a verified user and the user wasn't verified", async () => {
    const { response, expectedChallenge } = await register({ userVerified: false });
    await expect(
      verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: ORIGIN,
        expectedRPID: RP_ID,
        requireUserVerification: true,
      }),
    ).rejects.toThrow(/verif/i);
  });

  it("answers credProps only when asked", async () => {
    expect((await register({ credProps: true })).response.clientExtensionResults).toEqual({ credProps: { rk: true } });
    expect((await register()).response.clientExtensionResults).toEqual({});
  });

  it("gives the same public keys from the kept private key", async () => {
    const key = await newKey();
    expect(await publicKeys(key.privateKey)).toEqual({
      cosePublicKey: key.cosePublicKey,
      spkiPublicKey: key.spkiPublicKey,
    });
  });
});

describe("assertion", () => {
  async function signIn(counter: number, options: { from?: { origin: string; topOrigin?: string } } = {}) {
    const { key, credentialId, response } = await register();
    const registered = await verifyRegistrationResponse({
      response,
      expectedChallenge: () => true,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
    });
    const userHandle = crypto.getRandomValues(new Uint8Array(16));
    const expectedChallenge = challenge();
    const signed = await assertion({
      rpId: RP_ID,
      challenge: expectedChallenge,
      from: options.from ?? { origin: ORIGIN },
      credentialId,
      userHandle,
      privateKey: key.privateKey,
      counter,
      userVerified: true,
      synced: true,
    });
    const credential = registered.registrationInfo?.credential;
    if (!credential) throw new Error("not registered");
    return { signed, expectedChallenge, credential, userHandle };
  }

  it("signs in with the saved passkey", async () => {
    const { signed, expectedChallenge, credential, userHandle } = await signIn(0);
    const result = await verifyAuthenticationResponse({
      response: signed,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential,
      requireUserVerification: true,
    });
    expect(result.verified).toBe(true);
    expect(signed.response.userHandle).toBe(toBase64Url(userHandle));
  });

  it("carries a counter above 0, which the site checks only goes up", async () => {
    const { signed, expectedChallenge, credential } = await signIn(7);
    const result = await verifyAuthenticationResponse({
      response: signed,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential: { ...credential, counter: 6 },
    });
    expect(result.authenticationInfo.newCounter).toBe(7);
    await expect(
      verifyAuthenticationResponse({
        response: signed,
        expectedChallenge,
        expectedOrigin: ORIGIN,
        expectedRPID: RP_ID,
        credential: { ...credential, counter: 7 },
      }),
    ).rejects.toThrow(/counter/i);
  });

  it("is refused for another origin or site", async () => {
    const { signed, expectedChallenge, credential } = await signIn(0);
    const check = (expectedOrigin: string, expectedRPID: string) =>
      verifyAuthenticationResponse({ response: signed, expectedChallenge, expectedOrigin, expectedRPID, credential });
    await expect(check("https://evil.example.net", RP_ID)).rejects.toThrow();
    await expect(check(ORIGIN, "example.net")).rejects.toThrow();
  });

  it("says when it comes from a frame of another site", async () => {
    const { signed } = await signIn(0, { from: { origin: ORIGIN, topOrigin: "https://embedder.example" } });
    const data = JSON.parse(new TextDecoder().decode(fromBase64Url(signed.response.clientDataJSON)));
    expect(data).toMatchObject({ crossOrigin: true, topOrigin: "https://embedder.example" });
  });
});

describe("client data", () => {
  it("is in the spec's order, with crossOrigin", () => {
    const json = new TextDecoder().decode(clientData("webauthn.get", "abc", { origin: ORIGIN }));
    expect(json).toBe(`{"type":"webauthn.get","challenge":"abc","origin":"${ORIGIN}","crossOrigin":false}`);
  });
});

describe("encoding", () => {
  it("writes DER signatures with the sign bit kept clear", () => {
    const raw = new Uint8Array(64);
    raw[0] = 0x80; // r would read as negative without a leading zero
    raw[63] = 0x01; // s is all leading zeros but the last byte
    expect([...derSignature(raw)].slice(0, 6)).toEqual([0x30, 0x26, 0x02, 0x21, 0x00, 0x80]);
    expect([...derSignature(raw)].slice(-3)).toEqual([0x02, 0x01, 0x01]);
  });

  it("sorts CBOR map keys canonically: shorter encodings first", () => {
    const map = new Map<string | number, number>([
      ["authData", 1],
      ["fmt", 2],
      [-1, 3],
      [1, 4],
    ]);
    // 1 (0x01), -1 (0x20), "fmt", "authData"
    expect([...encodeCbor(map)].slice(0, 5)).toEqual([0xa4, 0x01, 0x04, 0x20, 0x03]);
  });

  it("round-trips UUIDs", () => {
    const text = "d548826e-79b4-db40-a3d8-11116f7e8349";
    expect(uuidText(uuidBytes(text))).toBe(text);
    expect(() => uuidBytes("nope")).toThrow();
  });
});
