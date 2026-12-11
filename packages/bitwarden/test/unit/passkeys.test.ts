import { describe, expect, it } from "vitest";
import type { CipherData, SyncData } from "../../src/client.ts";
import { decryptText, encryptText, symmetricKey } from "../../src/crypto.ts";
import {
  countPasskeys,
  decryptPasskey,
  encryptPasskey,
  passkeyIdBytes,
  type VaultPasskey,
} from "../../src/passkeys.ts";
import { decryptVault, newPasskeyLoginRequest, passkeyRequest, passkeysFor } from "../../src/vault.ts";

const key = symmetricKey(crypto.getRandomValues(new Uint8Array(64)));
const keys = { user: key, organizations: new Map() };

const PASSKEY: VaultPasskey = {
  credentialId: "3ba3f7f1-6e6e-4b5a-9ae5-2a8f9c1c0f11",
  keyValue: "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg",
  rpId: "example.com",
  userHandle: "dXNlci0x",
  userName: "alice@example.com",
  userDisplayName: "Alice",
  rpName: "Example",
  counter: 0,
  discoverable: true,
  creationDate: "2026-12-01T10:00:00.000Z",
};

async function loginCipher(fields: Partial<NonNullable<CipherData["login"]>>, id = "1"): Promise<CipherData> {
  return {
    id,
    type: 1,
    organizationId: null,
    folderId: null,
    favorite: false,
    reprompt: 0,
    name: await encryptText("Example", key),
    notes: null,
    key: null,
    revisionDate: "2026-12-01T10:00:00.000Z",
    deletedDate: null,
    passwordHistory: null,
    login: { username: await encryptText("alice", key), password: null, totp: null, uris: null, ...fields },
  };
}

const sync = (ciphers: CipherData[]): SyncData => ({
  profile: { id: "u", email: "a@example.com", key: "", privateKey: null, organizations: [] },
  ciphers,
});

describe("passkeys in the vault", () => {
  it("decrypt to what was saved, as Bitwarden's apps write them", async () => {
    const encrypted = await encryptPasskey(PASSKEY, key);
    // every field but the date is encrypted, the counter and the flag as text
    expect(encrypted.creationDate).toBe(PASSKEY.creationDate);
    expect(await decryptText(encrypted.counter, key)).toBe("0");
    expect(await decryptText(encrypted.discoverable, key)).toBe("true");
    expect(await decryptText(encrypted.keyCurve, key)).toBe("P-256");
    expect(await decryptPasskey([encrypted], key)).toEqual(PASSKEY);
  });

  it("leave out a passkey of another kind of key, which can't sign here", async () => {
    const encrypted = { ...(await encryptPasskey(PASSKEY, key)), keyCurve: await encryptText("P-384", key) };
    expect(await decryptPasskey([encrypted], key)).toBeUndefined();
    expect(await decryptPasskey([], key)).toBeUndefined();
    expect(await decryptPasskey(null, key)).toBeUndefined();
  });

  it("come with their login, which stays usable when the passkey won't decrypt", async () => {
    const good = await loginCipher({ fido2Credentials: [await encryptPasskey(PASSKEY, key)] }, "1");
    const broken = await loginCipher(
      { fido2Credentials: [{ ...(await encryptPasskey(PASSKEY, key)), keyValue: "2.broken|broken|broken" }] },
      "2",
    );
    const vault = await decryptVault(sync([good, broken]), key);
    expect(vault.unreadable).toBe(0);
    expect(vault.logins.map((login) => login.passkey?.rpId)).toEqual(["example.com", undefined]);
    expect(passkeysFor(vault, "EXAMPLE.com").map((login) => login.id)).toEqual(["1"]);
    expect(passkeysFor(vault, "login.example.com")).toEqual([]);
  });

  it("are counted while locked, deleted items left out", async () => {
    const passkey = { fido2Credentials: [await encryptPasskey(PASSKEY, key)] };
    const ciphers = [
      await loginCipher(passkey, "1"),
      { ...(await loginCipher(passkey, "2")), deletedDate: "2026-12-02T00:00:00.000Z" },
      await loginCipher({}, "3"),
      await loginCipher({ fido2Credentials: [] }, "4"),
    ];
    expect(countPasskeys(ciphers)).toBe(1);
  });
});

describe("saving passkeys", () => {
  it("makes a login holding only the passkey", async () => {
    const request = await newPasskeyLoginRequest(
      { name: "example.com", username: "alice@example.com", uri: "https://example.com", passkey: PASSKEY },
      keys,
    );
    expect(request.login?.password).toBeNull();
    const cipher = { ...(await loginCipher({})), ...request, login: request.login } as CipherData;
    const vault = await decryptVault(sync([cipher]), key);
    expect(vault.logins[0]).toMatchObject({ username: "alice@example.com", passkey: PASSKEY });
  });

  it("adds a passkey to a saved login, keeping the rest of it", async () => {
    const uris = [{ uri: await encryptText("https://example.com/login", key), match: 3 }];
    const cipher = await loginCipher({ password: await encryptText("hunter2", key), uris });
    const request = await passkeyRequest(cipher, PASSKEY, keys);
    expect(request.lastKnownRevisionDate).toBe(cipher.revisionDate);
    expect(request.login).toMatchObject({ password: cipher.login?.password, uris });
    const vault = await decryptVault(sync([{ ...cipher, login: request.login as CipherData["login"] }]), key);
    expect(vault.logins[0]).toMatchObject({ username: "alice", password: "hunter2", passkey: PASSKEY });
  });

  it("gives a login without a username the passkey's", async () => {
    const cipher = await loginCipher({ username: null });
    const request = await passkeyRequest(cipher, PASSKEY, keys);
    expect(await decryptText(request.login?.username as string, key)).toBe("alice@example.com");
  });
});

describe("passkeyIdBytes", () => {
  it("reads Bitwarden's UUIDs as their 16 bytes", () => {
    expect(passkeyIdBytes("00112233-4455-6677-8899-aabbccddeeff")).toEqual(
      Uint8Array.from([0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]),
    );
  });

  it("reads imported IDs, of any length", () => {
    expect(passkeyIdBytes("b64.AQIDBAU")).toEqual(Uint8Array.from([1, 2, 3, 4, 5]));
  });

  it("refuses anything else", () => {
    expect(passkeyIdBytes("not-an-id")).toBeUndefined();
  });
});
