import { newKey, toBase64Url } from "@app/webauthn";
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { describe, expect, it, vi } from "vitest";
import { Accounts, type AccountsStore, type StoredAccount } from "../../src/accounts/registry.ts";
import type { Account, AccountSettings } from "../../src/accounts/types.ts";
import type { CardHandle, PasskeyCards, SignInPrompt } from "../../src/passkeys/cards.ts";
import { type PasskeyCaller, PasskeyRequests, type PasskeyRequestsDeps } from "../../src/passkeys/requests.ts";
import type { PasskeyReply, PasskeyRequestMessage } from "../../src/passkeys/types.ts";
import type { SavePrompt } from "../../src/saving/offer-save.ts";
import { Saving } from "../../src/saving/plan.ts";
import { MemoryAccount, type MemoryPasskey } from "../support/memory-account.ts";

const DEFAULTS: AccountSettings = { lockOnScreenLock: false, touchId: true, lockAfterMinutes: 0, passkeys: true };
const ORIGIN = "https://example.com";
const TOP: PasskeyCaller = { tabId: 1, frameId: 0, url: `${ORIGIN}/login` };
const CHALLENGE = "c2l0ZS1jaGFsbGVuZ2U";
const ID = toBase64Url(new Uint8Array(16).fill(7));

function store(): AccountsStore {
  let saved: StoredAccount[] | undefined;
  return {
    load: async () => saved,
    save: async (accounts) => {
      saved = accounts;
    },
    legacy: async () => ({}),
  };
}

async function passkey(overrides: Partial<MemoryPasskey> = {}) {
  const key = await newKey();
  const memory: MemoryPasskey = {
    id: "k1",
    rpId: "example.com",
    credentialId: ID,
    username: "alice",
    userHandle: "dXNlci0x",
    privateKey: key.privateKey,
    ...overrides,
  };
  return { memory, publicKey: key.cosePublicKey };
}

/** The card as PasskeyRequests uses it: what it was asked to show, and what it was told. */
function fakeCards() {
  const shown: { tabId: number; prompt: SignInPrompt; closed: boolean }[] = [];
  const notices: { hostname: string; name: string }[] = [];
  const cards = {
    signIn: async (tabId: number, prompt: SignInPrompt): Promise<CardHandle> => {
      const card = { tabId, prompt, closed: false };
      shown.push(card);
      return {
        close: () => {
          card.closed = true;
        },
      };
    },
    notice: (_tabId: number, hostname: string, { name }: { name: string }) => {
      notices.push({ hostname, name });
    },
  } as unknown as PasskeyCards;
  return { cards, shown, notices };
}

async function setUp(
  options: {
    passkeys?: MemoryPasskey[];
    locked?: boolean;
    passkeysOn?: boolean;
    savePrompt?: (signal: AbortSignal) => SavePrompt;
    verifyUser?: (account: Account) => Promise<boolean>;
    neverSave?: boolean;
  } = {},
) {
  const account = new MemoryAccount("bw", "Bitwarden", []).keepPasskeys(options.passkeys ?? []);
  const accounts = new Accounts([{ account, defaults: async () => DEFAULTS }], store());
  await accounts.ready;
  if (options.passkeysOn === false) await accounts.setSettings("bw", { passkeys: false });
  if (!options.locked) await account.unlock.unlock("secret");
  const saving = new Saving(
    accounts,
    async () => undefined,
    async (a, kind) => kind !== "passkey" || (await accounts.settings(a.id)).passkeys,
  );
  const { cards, shown, notices } = fakeCards();
  const replies: { id: string; reply: PasskeyReply }[] = [];
  const verifyUser = vi.fn(options.verifyUser ?? (async () => true));
  const deps: PasskeyRequestsDeps = {
    accounts,
    saving,
    savePrompt: (_tabId, signal) =>
      options.savePrompt?.(signal) ??
      // the user says save
      (async (flow, plan) =>
        plan.step !== "all" && (await flow.write(plan.to.account, plan.step)).status === "written"
          ? { status: "saved", username: "", confirmed: true }
          : { status: "not-saved" }),
    cards,
    reply: (_tabId, _frameId, id, reply) => replies.push({ id, reply }),
    verifyUser,
    neverSave: async () => options.neverSave === true,
    unlockable: () => true,
    name: (a) => a.label,
  };
  return { account, requests: new PasskeyRequests(deps), shown, notices, replies, verifyUser };
}

function get(options: Record<string, unknown> = {}, conditional = false): PasskeyRequestMessage {
  return { id: "r1", kind: "get", conditional, options: { challenge: CHALLENGE, rpId: "example.com", ...options } };
}

function create(options: Record<string, unknown> = {}): PasskeyRequestMessage {
  return {
    id: "c1",
    kind: "create",
    conditional: false,
    options: {
      rp: { id: "example.com", name: "Example" },
      user: { id: "dXNlci0x", name: "alice@example.com", displayName: "Alice" },
      challenge: CHALLENGE,
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      ...options,
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("PasskeyRequests, signing in", () => {
  it("hands off when no account has a passkey for the site", async () => {
    const { requests, shown } = await setUp();
    expect(await requests.request(TOP, get())).toEqual({ kind: "handoff" });
    expect(shown).toEqual([]);
  });

  it("hands off requests from frames, and from pages that can't use passkeys", async () => {
    const { memory } = await passkey();
    const { requests, shown } = await setUp({ passkeys: [memory] });
    expect(await requests.request({ ...TOP, frameId: 3 }, get())).toEqual({ kind: "handoff" });
    expect(await requests.request({ ...TOP, url: "http://example.com/" }, get())).toEqual({ kind: "handoff" });
    expect(shown).toEqual([]);
  });

  it("hands off a request for another site's passkeys, and options it can't read", async () => {
    const { memory } = await passkey();
    const { requests } = await setUp({ passkeys: [memory] });
    expect(await requests.request(TOP, get({ rpId: "other.com" }))).toEqual({ kind: "handoff" });
    expect(await requests.request(TOP, get({ challenge: 42 }))).toEqual({ kind: "handoff" });
  });

  it("hands off when the site names only security keys or phones", async () => {
    const { memory } = await passkey();
    const { requests } = await setUp({ passkeys: [memory] });
    const allow = [{ id: ID, type: "public-key", transports: ["usb", "nfc"] }];
    expect(await requests.request(TOP, get({ allowCredentials: allow }))).toEqual({ kind: "handoff" });
  });

  it("hands off when the account's passkeys are turned off", async () => {
    const { memory } = await passkey();
    const { requests } = await setUp({ passkeys: [memory], passkeysOn: false });
    expect(await requests.request(TOP, get())).toEqual({ kind: "handoff" });
  });

  it("offers only the passkeys the site names, else only discoverable ones", async () => {
    const { memory } = await passkey();
    const { memory: other } = await passkey({ id: "k2", credentialId: "AAAA", username: "bob", discoverable: false });
    const { requests, shown } = await setUp({ passkeys: [memory, other] });
    await requests.request(TOP, get());
    expect((await shown[0]?.prompt.options())?.passkeys.map((p) => p.username)).toEqual(["alice"]);
    await requests.request(TOP, { ...get({ allowCredentials: [{ id: "AAAA", type: "public-key" }] }), id: "r2" });
    expect((await shown[1]?.prompt.options())?.passkeys.map((p) => p.username)).toEqual(["bob"]);
  });

  it("signs in with the passkey chosen on the card, as a server checks it", async () => {
    const { memory, publicKey } = await passkey();
    const { requests, shown, replies } = await setUp({ passkeys: [memory] });
    expect(await requests.request(TOP, get())).toEqual({ kind: "pending" });
    const card = shown[0];
    const [choice] = (await card?.prompt.options())?.passkeys ?? [];
    await card?.prompt.use(choice?.ref ?? "");
    expect(card?.closed).toBe(true);
    const reply = replies[0]?.reply;
    if (reply?.kind !== "credential") throw new Error(`no credential: ${JSON.stringify(reply)}`);
    const verified = await verifyAuthenticationResponse({
      response: reply.credential as never,
      expectedChallenge: CHALLENGE,
      expectedOrigin: ORIGIN,
      expectedRPID: "example.com",
      credential: { id: ID, publicKey: new Uint8Array(publicKey), counter: 0 },
      requireUserVerification: false,
    });
    expect(verified.verified).toBe(true);
  });

  it("answers Use Another Passkey with a hand-off, and the card's close with the browser's refusal", async () => {
    const { memory } = await passkey();
    const { requests, shown, replies } = await setUp({ passkeys: [memory] });
    await requests.request(TOP, get());
    shown[0]?.prompt.elsewhere();
    await requests.request(TOP, { ...get(), id: "r2" });
    shown[1]?.prompt.dismiss();
    expect(replies).toEqual([
      { id: "r1", reply: { kind: "handoff" } },
      { id: "r2", reply: expect.objectContaining({ kind: "error", name: "NotAllowedError" }) },
    ]);
  });

  it("closes the card when the page gives up, and answers nothing", async () => {
    const { memory } = await passkey();
    const { requests, shown, replies } = await setUp({ passkeys: [memory] });
    await requests.request(TOP, get());
    requests.done(TOP, "r1");
    expect(shown[0]?.closed).toBe(true);
    shown[0]?.prompt.dismiss();
    expect(replies).toEqual([]);
  });

  it("closes the card when the tab moves on", async () => {
    const { memory } = await passkey();
    const { requests, shown } = await setUp({ passkeys: [memory] });
    await requests.request(TOP, get());
    requests.tabGone(TOP.tabId);
    expect(shown[0]?.closed).toBe(true);
  });

  it("offers to unlock a locked account with passkeys saved", async () => {
    const { memory } = await passkey();
    const { requests, shown } = await setUp({ passkeys: [memory], locked: true });
    expect(await requests.request(TOP, get())).toEqual({ kind: "pending" });
    expect(await shown[0]?.prompt.options()).toEqual({
      passkeys: [],
      unlock: [{ account: "bw", name: "Bitwarden", provider: "memory" }],
    });
  });

  it("hands off when a locked account has no passkeys at all", async () => {
    const { requests } = await setUp({ locked: true });
    expect(await requests.request(TOP, get())).toEqual({ kind: "handoff" });
  });

  it("checks it's the user when the site requires it, and keeps the card when they cancel", async () => {
    const { memory } = await passkey();
    let ok = false;
    const { requests, shown, replies, verifyUser } = await setUp({ passkeys: [memory], verifyUser: async () => ok });
    await requests.request(TOP, get({ userVerification: "required" }));
    const [choice] = (await shown[0]?.prompt.options())?.passkeys ?? [];
    await expect(shown[0]?.prompt.use(choice?.ref ?? "")).rejects.toThrow();
    expect(replies).toEqual([]);
    ok = true;
    await shown[0]?.prompt.use(choice?.ref ?? "");
    expect(verifyUser).toHaveBeenCalledTimes(2);
    const reply = replies[0]?.reply;
    if (reply?.kind !== "credential") throw new Error("no credential");
    // the flags byte: user present and verified, backed up and synced
    const flags = Buffer.from(reply.credential.response.authenticatorData, "base64url")[32] ?? 0;
    expect(flags & 0b11101).toBe(0b11101);
  });

  it("doesn't check the user when the site only prefers it", async () => {
    const { memory } = await passkey();
    const { requests, shown, verifyUser } = await setUp({ passkeys: [memory] });
    await requests.request(TOP, get({ userVerification: "preferred" }));
    const [choice] = (await shown[0]?.prompt.options())?.passkeys ?? [];
    await shown[0]?.prompt.use(choice?.ref ?? "");
    expect(verifyUser).not.toHaveBeenCalled();
  });
});

describe("PasskeyRequests, the passkey list of a username field", () => {
  it("waits, offering its passkeys to the inline menu until one is picked there", async () => {
    const { memory } = await passkey();
    const { requests, replies } = await setUp({ passkeys: [memory] });
    expect(await requests.request(TOP, get({}, true))).toEqual({ kind: "pending" });
    const [offered] = await requests.menuPasskeys(TOP.tabId);
    expect(offered).toMatchObject({ username: "alice", account: "bw" });
    await requests.useFromMenu(TOP.tabId, offered?.ref ?? "");
    expect(replies).toEqual([{ id: "r1", reply: expect.objectContaining({ kind: "credential" }) }]);
    expect(await requests.menuPasskeys(TOP.tabId)).toEqual([]);
  });

  it("offers nothing once the page's request ended", async () => {
    const { memory } = await passkey();
    const { requests } = await setUp({ passkeys: [memory] });
    await requests.request(TOP, get({}, true));
    const [offered] = await requests.menuPasskeys(TOP.tabId);
    requests.done(TOP, "r1");
    expect(await requests.menuPasskeys(TOP.tabId)).toEqual([]);
    await expect(requests.useFromMenu(TOP.tabId, offered?.ref ?? "")).rejects.toThrow();
  });

  it("refuses a passkey the request doesn't offer", async () => {
    const { memory } = await passkey({ rpId: "other.com" });
    const { requests } = await setUp({ passkeys: [memory] });
    await requests.request(TOP, get({}, true));
    await expect(requests.useFromMenu(TOP.tabId, JSON.stringify(["bw", "k1"]))).rejects.toThrow();
  });
});

describe("PasskeyRequests, saving", () => {
  it("saves a new passkey where the user says, and gives the site its credential", async () => {
    const { account, requests, replies } = await setUp();
    expect(await requests.request(TOP, create())).toEqual({ kind: "pending" });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]?.reply).toMatchObject({ kind: "credential", credential: { type: "public-key" } });
    expect(account.savedPasskeys).toMatchObject([
      { rpId: "example.com", userName: "alice@example.com", origin: ORIGIN, rpName: "Example" },
    ]);
    const reply = replies[0]?.reply;
    if (reply?.kind !== "credential") throw new Error("no credential");
    expect(reply.credential.id).toBe(account.savedPasskeys[0]?.credentialId);
  });

  it("tells the site a passkey it lists is saved already, with a notice for the user", async () => {
    const { memory } = await passkey();
    const { requests, notices } = await setUp({ passkeys: [memory] });
    const answer = await requests.request(TOP, create({ excludeCredentials: [{ id: ID, type: "public-key" }] }));
    expect(answer).toMatchObject({ kind: "error", name: "InvalidStateError" });
    expect(notices).toEqual([{ hostname: "example.com", name: "Bitwarden" }]);
  });

  it("hands off what it can't or shouldn't save", async () => {
    const { requests } = await setUp();
    const security = create({ authenticatorSelection: { authenticatorAttachment: "cross-platform" } });
    expect(await requests.request(TOP, security)).toEqual({ kind: "handoff" });
    expect(await requests.request(TOP, create({ pubKeyCredParams: [{ type: "public-key", alg: -257 }] }))).toEqual({
      kind: "handoff",
    });
    const never = await setUp({ neverSave: true });
    expect(await never.requests.request(TOP, create())).toEqual({ kind: "handoff" });
    const off = await setUp({ passkeysOn: false });
    expect(await off.requests.request(TOP, create())).toEqual({ kind: "handoff" });
  });

  it("hands off when the user picks Save Another Way", async () => {
    const { account, requests, replies } = await setUp({
      savePrompt: () => async (flow) => {
        flow.elsewhere?.();
        return { status: "not-saved" };
      },
    });
    await requests.request(TOP, create());
    await vi.waitFor(() => expect(replies).toEqual([{ id: "c1", reply: { kind: "handoff" } }]));
    expect(account.savedPasskeys).toEqual([]);
  });

  it("refuses like the browser when the user says not now", async () => {
    const { requests, replies } = await setUp({ savePrompt: () => async () => ({ status: "not-saved" }) });
    await requests.request(TOP, create());
    await vi.waitFor(() => expect(replies[0]?.reply).toMatchObject({ kind: "error", name: "NotAllowedError" }));
  });

  it("closes the save card when the page gives up, and answers nothing", async () => {
    let signal: AbortSignal | undefined;
    const { requests, replies } = await setUp({
      savePrompt: (s) => {
        signal = s;
        return () => new Promise((resolve) => s.addEventListener("abort", () => resolve({ status: "not-saved" })));
      },
    });
    await requests.request(TOP, create());
    await settle();
    requests.done(TOP, "c1");
    expect(signal?.aborted).toBe(true);
    await settle();
    expect(replies).toEqual([]);
  });

  it("checks it's the user before saving when the site requires it", async () => {
    const { account, requests, replies, verifyUser } = await setUp({ verifyUser: async () => false });
    await requests.request(TOP, create({ authenticatorSelection: { userVerification: "required" } }));
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(verifyUser).toHaveBeenCalled();
    expect(account.savedPasskeys).toEqual([]);
    expect(replies[0]?.reply).toMatchObject({ kind: "error", name: "NotAllowedError" });
  });
});
