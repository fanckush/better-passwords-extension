import { FakeStrongbox, type FakeStrongboxOptions } from "@app/fake-strongbox";
import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import { box, StrongboxClient, StrongboxError } from "../../src/index.ts";

const PERSONAL = "6E1D2A0C-0000-4000-8000-000000000001";
const WORK = "6E1D2A0C-0000-4000-8000-000000000002";

function setUp(options: Partial<FakeStrongboxOptions> = {}) {
  const app = new FakeStrongbox({
    databases: [
      {
        uuid: PERSONAL,
        nickName: "Personal",
        locked: false,
        entries: [
          { title: "Example", username: "alice", password: "hunter2", url: "https://example.com/login" },
          {
            title: "Example 2FA",
            username: "bob",
            password: "pw",
            url: "example.com",
            totp: "otpauth://totp/Example:bob?secret=JBSWY3DPEHPK3PXP&issuer=Example",
          },
        ],
      },
      { uuid: WORK, nickName: "Work", entries: [{ username: "ops", password: "w", url: "https://example.com" }] },
    ],
    ...options,
  });
  const sent: unknown[] = [];
  const client = new StrongboxClient(async (message) => {
    sent.push(message);
    return app.afproxy(message);
  });
  return { app, client, sent };
}

describe("crypto_box, as libsodium seals it", () => {
  // libsodium's test/default/box.c: Alice's secret key, Bob's public key, the nonce and message,
  // and the 16-byte MAC at the start of the box it expects (box.exp)
  const aliceSecret = new Uint8Array([
    0x77, 0x07, 0x6d, 0x0a, 0x73, 0x18, 0xa5, 0x7d, 0x3c, 0x16, 0xc1, 0x72, 0x51, 0xb2, 0x66, 0x45, 0xdf, 0x4c, 0x2f,
    0x87, 0xeb, 0xc0, 0x99, 0x2a, 0xb1, 0x77, 0xfb, 0xa5, 0x1d, 0xb9, 0x2c, 0x2a,
  ]);
  const bobPublic = new Uint8Array([
    0xde, 0x9e, 0xdb, 0x7d, 0x7b, 0x7d, 0xc1, 0xb4, 0xd3, 0x5b, 0x61, 0xc2, 0xec, 0xe4, 0x35, 0x37, 0x3f, 0x83, 0x43,
    0xc8, 0x5b, 0x78, 0x67, 0x4d, 0xad, 0xfc, 0x7e, 0x14, 0x6f, 0x88, 0x2b, 0x4f,
  ]);
  const nonce = new Uint8Array([
    0x69, 0x69, 0x6e, 0xe9, 0x55, 0xb6, 0x2b, 0x73, 0xcd, 0x62, 0xbd, 0xa8, 0x75, 0xfc, 0x73, 0xd6, 0x82, 0x19, 0xe0,
    0x03, 0x6b, 0x7a, 0x0b, 0x37,
  ]);
  const message = new Uint8Array([
    0xbe, 0x07, 0x5f, 0xc5, 0x3c, 0x81, 0xf2, 0xd5, 0xcf, 0x14, 0x13, 0x16, 0xeb, 0xeb, 0x0c, 0x7b, 0x52, 0x28, 0xc5,
    0x2a, 0x4c, 0x62, 0xcb, 0xd4, 0x4b, 0x66, 0x84, 0x9b, 0x64, 0x24, 0x4f, 0xfc, 0xe5, 0xec, 0xba, 0xaf, 0x33, 0xbd,
    0x75, 0x1a, 0x1a, 0xc7, 0x28, 0xd4, 0x5e, 0x6c, 0x61, 0x29, 0x6c, 0xdc, 0x3c, 0x01, 0x23, 0x35, 0x61, 0xf4, 0x1d,
    0xb6, 0x6c, 0xce, 0x31, 0x4a, 0xdb, 0x31, 0x0e, 0x3b, 0xe8, 0x25, 0x0c, 0x46, 0xf0, 0x6d, 0xce, 0xea, 0x3a, 0x7f,
    0xa1, 0x34, 0x80, 0x57, 0xe2, 0xf6, 0x55, 0x6a, 0xd6, 0xb1, 0x31, 0x8a, 0x02, 0x4a, 0x83, 0x8f, 0x21, 0xaf, 0x1f,
    0xde, 0x04, 0x89, 0x77, 0xeb, 0x48, 0xf5, 0x9f, 0xfd, 0x49, 0x24, 0xca, 0x1c, 0x60, 0x90, 0x2e, 0x52, 0xf0, 0xa0,
    0x89, 0xbc, 0x76, 0x89, 0x70, 0x40, 0xe0, 0x82, 0xf9, 0x37, 0x76, 0x38, 0x48, 0x64, 0x5e, 0x07, 0x05,
  ]);
  const mac = [0xf3, 0xff, 0xc7, 0x70, 0x3f, 0x94, 0x00, 0xe5, 0x2a, 0x7d, 0xfb, 0x4b, 0x3d, 0x33, 0x05, 0xd9];

  it("gives the box libsodium expects", () => {
    const sealed = nacl.box(message, nonce, bobPublic, aliceSecret);
    expect(Array.from(sealed.subarray(0, 16))).toEqual(mac);
    expect(sealed.length).toBe(message.length + 16);
  });

  it("opens what it sealed, as text, and nothing else", () => {
    const alice = box.keyPair();
    const bob = box.keyPair();
    const n = box.nonce();
    const sealed = box.seal('{"url":"https://example.com/ü"}', n, bob.publicKey, alice.secretKey);
    expect(box.open(sealed, n, alice.publicKey, bob.secretKey)).toBe('{"url":"https://example.com/ü"}');
    expect(box.open(sealed, box.nonce(), alice.publicKey, bob.secretKey)).toBeUndefined();
    expect(box.open("bm90IGEga2V5", n, "c2hvcnQ=", bob.secretKey)).toBeUndefined();
  });
});

describe("StrongboxClient", () => {
  it("learns the databases, sending status unsealed with every key Swift needs", async () => {
    const { client, sent } = setUp();
    const status = await client.status();
    expect(status.databases.map((db) => [db.nickName, db.locked, db.autoFillEnabled])).toEqual([
      ["Personal", false, true],
      ["Work", true, true],
    ]);
    expect(sent[0]).toMatchObject({ message: "", messageType: 0 });
    expect(Object.keys(sent[0] as object).sort()).toEqual(["clientPublicKey", "message", "messageType", "nonce"]);
  });

  it("asks for the app's key first, then seals requests for it", async () => {
    const { client, sent } = setUp();
    const { results, unlockedDatabaseCount } = await client.credentialsForUrl({ url: "https://example.com/login" });
    expect(results.map((r) => [r.username, r.password])).toEqual([
      ["alice", "hunter2"],
      ["bob", "pw"],
    ]);
    expect(unlockedDatabaseCount).toBe(1);
    expect(sent.map((m) => (m as { messageType: number }).messageType)).toEqual([0, 2]);
    expect((sent[1] as { message: string }).message).not.toContain("example.com");
  });

  it("gets the app's key again when the app restarted, and sends the request once more", async () => {
    const { app, client, sent } = setUp();
    await client.status();
    app.restart();
    await app.afproxy({ launch: true });
    await expect(client.credentialsForUrl({ url: "https://example.com" })).resolves.toMatchObject({ results: [] });
    expect(sent.map((m) => (m as { messageType: number }).messageType)).toEqual([0, 2, 0, 2]);
  });

  it("says the app isn't running when afproxy can't reach it, and opens it", async () => {
    const { app, client } = setUp({ running: false });
    await expect(client.status()).rejects.toMatchObject({ code: "not-running" });
    await client.launch();
    expect(app.launches).toBe(1);
    await expect(client.status()).resolves.toBeDefined();
  });

  it("can't open it while its Browser AutoFill is off", async () => {
    const { client } = setUp({ running: false, autoFillOn: false });
    await client.launch();
    await expect(client.status()).rejects.toMatchObject({ code: "not-running" });
  });

  it("tells a host that isn't set up from one that failed", async () => {
    const missing = new StrongboxClient(async () => {
      throw new Error("Specified native messaging host not found.");
    });
    await expect(missing.status()).rejects.toMatchObject({ code: "no-host" });
    const firefox = new StrongboxClient(async () => {
      throw new Error("No such native application com.example.strongbox");
    });
    await expect(firefox.status()).rejects.toMatchObject({ code: "no-host" });
    const exited = new StrongboxClient(async () => {
      throw new Error("Native host has exited.");
    });
    await expect(exited.status()).rejects.toMatchObject({ code: "host-failed" });
  });

  it("finds entries anywhere, by text", async () => {
    const { client } = setUp();
    const { results } = await client.search({ query: "2fa" });
    expect(results.map((r) => r.username)).toEqual(["bob"]);
    expect(results[0]?.totp).toMatch(/^otpauth:/);
  });

  it("unlocks through the app's window, or says it didn't", async () => {
    const { app, client } = setUp({ unlock: "late" });
    expect(await client.unlock(WORK)).toBe(false);
    app.finishUnlock(WORK);
    expect((await client.status()).databases.find((db) => db.uuid === WORK)?.locked).toBe(false);
  });

  it("locks a database", async () => {
    const { client } = setUp();
    await client.lock(PERSONAL);
    expect((await client.status()).databases.find((db) => db.uuid === PERSONAL)?.locked).toBe(true);
  });

  it("passes on the app's refusals", async () => {
    const { client } = setUp();
    // afproxy's own error stands in for the app's, which has an emoji
    await expect(client.lock("NO-SUCH-DATABASE")).rejects.toMatchObject({ code: "not-running" });
    const { app, client: other } = setUp();
    app.unlockBehaviour = "unlock";
    await expect(other.unlock("NO-SUCH-DATABASE")).rejects.toEqual(
      new StrongboxError("refused", "Can't find AutoFillEnabled database to Unlock"),
    );
  });

  it("adds an entry, or says why it couldn't", async () => {
    const { app, client } = setUp();
    const added = await client.createEntry({
      databaseId: PERSONAL,
      title: "new.example",
      username: "carol",
      password: "s3cret",
      url: "https://new.example/",
    });
    expect(added.uuid).toMatch(/^[0-9A-F-]{36}$/);
    expect(app.created).toHaveLength(1);
    expect((await client.createEntry({ databaseId: WORK, username: "x" })).error).toMatch(/Can't find/);
  });
});
