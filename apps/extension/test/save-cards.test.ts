import { describe, expect, it, vi } from "vitest";
import type { Account, SaveOutcome } from "../src/accounts/types.ts";
import type { ContentMessage } from "../src/messages.ts";
import type { SaveAsk } from "../src/saving/offer-save.ts";
import { SaveCards } from "../src/saving/save-cards.ts";

const TAB = 7;
const ACCOUNT = { label: "Vault", provider: "memory" } as Account;
const SAVED: SaveOutcome = { status: "saved", username: "bob", confirmed: true };

function setUp({ loaded = async () => true }: { loaded?: (tabId: number) => Promise<boolean> } = {}) {
  const told: { tabId: number; message: ContentMessage }[] = [];
  const never: string[] = [];
  const cards = new SaveCards({
    tell: async (tabId, message) => {
      told.push({ tabId, message });
    },
    loaded,
    neverSites: {
      get: async () => [...never],
      add: async (hostname) => {
        never.push(hostname);
      },
    },
    timing: { answerMs: 50, loadMs: 50, pollMs: 1, doneMs: 1 },
  });
  /** The nonce of the card last shown. */
  const shown = async () => {
    await vi.waitFor(() => expect(told.some((t) => t.message.type === "show-save-card")).toBe(true));
    const show = told.findLast((t) => t.message.type === "show-save-card")?.message;
    return show && "nonce" in show ? show.nonce : "";
  };
  const closed = (nonce: string) => told.some((t) => t.message.type === "save-card-close" && t.message.nonce === nonce);
  return { cards, told, never, shown, closed };
}

function ask(save: () => Promise<SaveOutcome> = async () => SAVED): SaveAsk {
  return { account: ACCOUNT, hostname: "example.com", username: "bob", change: "new", save };
}

describe("SaveCards", () => {
  it("shows a card in the tab, and saves when the user says so", async () => {
    const { cards, shown, closed } = setUp();
    const save = vi.fn(async () => SAVED);
    const outcome = cards.prompt(TAB)(ask(save));
    const nonce = await shown();
    expect(cards.details(TAB, nonce)).toEqual({
      hostname: "example.com",
      username: "bob",
      update: false,
      account: "Vault",
      provider: "memory",
    });
    expect(save).not.toHaveBeenCalled();
    expect(await cards.answer(TAB, nonce, "save")).toEqual({ saved: true });
    expect(await outcome).toEqual(SAVED);
    // it still resizes as it says "Saved", then closes
    await cards.resize(TAB, nonce, 100);
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
  });

  it("answers only its own tab's card page", async () => {
    const { cards, shown } = setUp();
    void cards.prompt(TAB)(ask());
    const nonce = await shown();
    expect(() => cards.details(TAB + 1, nonce)).toThrow("not allowed");
    expect(() => cards.details(undefined, nonce)).toThrow("not allowed");
    await expect(cards.answer(TAB + 1, nonce, "save")).rejects.toThrow("not allowed");
    expect(() => cards.details(TAB, "made-up")).toThrow("not allowed");
  });

  it("doesn't save on Not Now", async () => {
    const { cards, shown, closed } = setUp();
    const save = vi.fn(async () => SAVED);
    const outcome = cards.prompt(TAB)(ask(save));
    const nonce = await shown();
    expect(await cards.answer(TAB, nonce, "not-now")).toEqual({ saved: false });
    expect(await outcome).toEqual({ status: "not-saved" });
    expect(save).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(closed(nonce)).toBe(true));
  });

  it("never asks again for a site the user said never to", async () => {
    const { cards, told, never, shown } = setUp();
    const outcome = cards.prompt(TAB)(ask());
    await cards.answer(TAB, await shown(), "never");
    expect(await outcome).toEqual({ status: "not-saved" });
    expect(never).toEqual(["example.com"]);
    told.length = 0;
    expect(await cards.prompt(TAB)(ask())).toEqual({ status: "not-saved" });
    expect(told).toEqual([]);
  });

  it("gives up on a card left unanswered", async () => {
    const { cards, shown, closed } = setUp();
    const outcome = cards.prompt(TAB)(ask());
    const nonce = await shown();
    expect(await outcome).toEqual({ status: "not-saved" });
    expect(closed(nonce)).toBe(true);
    await expect(cards.answer(TAB, nonce, "save")).rejects.toThrow("not allowed");
  });

  it("keeps the card to try again when saving fails", async () => {
    const { cards, shown } = setUp();
    let fail = true;
    const outcome = cards.prompt(TAB)(
      ask(async () => {
        if (fail) throw new Error("offline");
        return SAVED;
      }),
    );
    const nonce = await shown();
    await expect(cards.answer(TAB, nonce, "save")).rejects.toThrow("offline");
    fail = false;
    expect(await cards.answer(TAB, nonce, "save")).toEqual({ saved: true });
    expect(await outcome).toEqual(SAVED);
  });

  it("waits for the page to load before showing the card", async () => {
    let loaded = false;
    const { cards, told, shown } = setUp({ loaded: async () => loaded });
    void cards.prompt(TAB)(ask());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(told).toEqual([]);
    loaded = true;
    expect(await shown()).not.toBe("");
  });

  it("gives up on a page that never loads", async () => {
    const { cards, told } = setUp({ loaded: async () => false });
    expect(await cards.prompt(TAB)(ask())).toEqual({ status: "not-saved" });
    expect(told.filter((t) => t.message.type === "show-save-card")).toEqual([]);
  });
});
