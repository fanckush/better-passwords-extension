import { describe, expect, it } from "vitest";
import { OVERDUE_MS, PendingUpdate } from "../../src/updates.ts";

function setup(busy: boolean) {
  const state = { busy, comesBack: false, restarts: 0, resumes: 0, now: 0 };
  const update = new PendingUpdate({
    busy: () => state.busy,
    comesBack: async () => state.comesBack,
    restart: (resume) => {
      state.restarts++;
      if (resume) state.resumes++;
    },
    now: () => state.now,
  });
  return { state, update };
}

describe("PendingUpdate", () => {
  it("installs right away when nothing would be lost", () => {
    const { state, update } = setup(false);
    update.available("2.0.0");
    expect(state.restarts).toBe(1);
  });

  it("waits while unlocked, then installs once the session ends", () => {
    const { state, update } = setup(true);
    update.available("2.0.0");
    expect(state.restarts).toBe(0);
    expect(update.version).toBe("2.0.0");
    expect(update.applyIfHarmless()).toBe(false);
    state.busy = false;
    expect(update.applyIfHarmless()).toBe(true);
    expect(state.restarts).toBe(1);
  });

  it("installs when the user asks, even while unlocked", async () => {
    const { state, update } = setup(true);
    update.available("2.0.0");
    await update.apply();
    expect(state).toMatchObject({ restarts: 1, resumes: 0 });
  });

  it("brings back what comes back by itself, when the user asks", async () => {
    const { state, update } = setup(true);
    state.comesBack = true;
    update.available("2.0.0");
    await update.apply();
    expect(state).toMatchObject({ restarts: 1, resumes: 1 });
  });

  it("installs unseen only if everything unlocked comes back", async () => {
    const { state, update } = setup(true);
    expect(await update.applyUnseen()).toBe(false);
    update.available("2.0.0");
    expect(await update.applyUnseen()).toBe(false);
    expect(state.restarts).toBe(0);
    state.comesBack = true;
    expect(await update.applyUnseen()).toBe(true);
    expect(state).toMatchObject({ restarts: 1, resumes: 1 });
  });

  it("does nothing without a waiting version", async () => {
    const { state, update } = setup(false);
    expect(update.applyIfHarmless()).toBe(false);
    await update.apply();
    expect(state.restarts).toBe(0);
  });

  it("is overdue after a day of waiting, counted from the first version seen", () => {
    const { state, update } = setup(true);
    update.available("2.0.0");
    state.now = OVERDUE_MS - 1;
    update.available("2.0.1");
    expect(update.overdue).toBe(false);
    state.now = OVERDUE_MS;
    expect(update.overdue).toBe(true);
    expect(update.version).toBe("2.0.1");
  });
});
