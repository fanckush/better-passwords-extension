// Saving logins and cards, the same way for every account: this is where the user is asked, or
// not. Where a save goes is decided by the plan (see plan.ts); who asks depends on the account: a
// provider that asks itself (macOS, for Apple Passwords) gets the item straight away, the others get
// our save card on the page (see SaveCards), which shows the plan and runs it.

import type { SaveKind } from "../accounts/save-to.ts";
import type { SaveOutcome, SettledSave, Tab } from "../accounts/types.ts";
import { cardBrand } from "../cards/number.ts";
import { t } from "../i18n.ts";
import {
  type AllPlan,
  asksAbout,
  type Destination,
  type PlanOptions,
  type SaveItem,
  type SavePlan,
  type Saving,
  type WriteResult,
  withOffers,
} from "./plan.ts";

/** What the user is asked to save, as the save card shows it. */
export type SaveSubject =
  /** As it would be saved: a saved login's own spelling. */
  | { kind: "login"; username: string }
  /** `title`: the saved card's name, or for a new one its network. */
  | { kind: "card"; title: string; last4: string }
  /** Who the site saves it for. */
  | { kind: "passkey"; username: string };

/** A plan the user is asked about. */
export type AskPlan = Extract<SavePlan, { step: "new" | "update" }>;

/** A save the user is asked about on the page: the plan, which it can work out again, and the write. */
export interface SaveFlow {
  kind: SaveKind;
  hostname: string;
  subject(plan: SavePlan): SaveSubject;
  plan(options?: PlanOptions): Promise<SavePlan>;
  write(account: string, expect: "new" | "update"): Promise<WriteResult>;
  /**
   * Saving it somewhere we don't (the browser's own passkey prompt): offered on the card as "Save
   * Another Way", for items something else can save. The card ends, nothing saved by us.
   */
  elsewhere?(): void;
  /**
   * A login's password as the page sent it, for the card to copy where the account can't change
   * a saved one (see Destination.updates): the user pastes it in the provider's app.
   */
  password?(): string;
  /** The user asked for this save (the popup's Save): "Never for This Site" doesn't apply. */
  asked?: true;
}

/** Asks the user on the page and runs what they choose. Resolves with how it came out. */
export type SavePrompt = (flow: SaveFlow, plan: AskPlan | AllPlan) => Promise<SaveOutcome>;

export const NOT_SAVED: SettledSave = { status: "not-saved" };

function flowFor(
  saving: Saving,
  item: SaveItem,
  hostname: string,
  tab: Tab,
  filledFrom?: string,
  elsewhere?: () => void,
  asked = false,
  offers?: Offers,
): SaveFlow {
  return {
    kind: item.kind,
    hostname,
    subject: (plan) => {
      const named =
        plan.step === "all"
          ? plan.rows.find((row) => row.name !== undefined)?.name
          : plan.step === "update" || plan.step === "saved"
            ? plan.name
            : undefined;
      if (item.kind === "login") return { kind: "login", username: named ?? item.login.username };
      if (item.kind === "passkey") return { kind: "passkey", username: item.passkey.userName };
      const digits = item.card.number.replace(/\D/g, "");
      return { kind: "card", title: named || (cardBrand(digits) ?? t("card")), last4: digits.slice(-4) };
    },
    // (worked out again while the card is open: what's turned off stays out of it)
    plan: async (options) => {
      const plan = await saving.plan(item, { filledFrom, ...options });
      return plan.step === "all" && offers ? withOffers(plan, offers) : plan;
    },
    write: (account, expect) => saving.write(account, item, expect, tab),
    ...(elsewhere ? { elsewhere } : {}),
    ...(asked ? { asked: true as const } : {}),
    ...(item.kind === "login" ? { password: () => item.login.password } : {}),
  };
}

/** A save that ends without the user's page card: how it came out. */
function outcomeOf(result: WriteResult, to: Destination): SaveOutcome {
  if (result.status === "locked") {
    throw new Error(
      to.state === "unavailable"
        ? t("error_save_unavailable", { account: to.name })
        : t("error_unlock_to_save", { account: to.name }),
    );
  }
  if (result.status === "written") return result.outcome;
  return { status: "saved", username: result.name, confirmed: true };
}

/**
 * Saving to all accounts (see AllPlan). With something to ask, that's the card's, which lists
 * them. With every account having it, only those that can't tell if the password is the same get
 * it: the provider asks if it isn't (macOS does, and says nothing about an identical one).
 */
async function offerAll(flow: SaveFlow, plan: AllPlan, prompt: SavePrompt | undefined): Promise<SaveOutcome> {
  if (plan.rows.some(asksAbout)) return prompt ? prompt(flow, plan) : NOT_SAVED;
  let outcome: SaveOutcome | undefined;
  let failed: unknown;
  for (const { to, check } of plan.rows) {
    if (check !== "unsure") continue;
    try {
      outcome = outcomeOf(await flow.write(to.account, "update"), to);
    } catch (error) {
      failed = error;
    }
  }
  if (failed !== undefined) throw failed;
  const name = plan.rows.find((row) => row.name !== undefined)?.name ?? "";
  return outcome ?? { status: "saved", username: name, confirmed: true };
}

/** Whether the user wants to be asked to save new items, and to update saved ones (the settings). */
export interface Offers {
  new: boolean;
  update: boolean;
}

/**
 * Offers to save `item` (see plan.ts for where it goes): nothing to ask if an account has it as
 * is, or none can take it. Without `prompt`, the user chose to save already (the popup's Save): it
 * goes where the plan says, if that account is unlocked. A provider that asks itself gets it
 * straight away when it's unlocked and nothing else is to be chosen.
 */
export async function offerSave(
  saving: Saving,
  item: SaveItem,
  {
    hostname,
    tab,
    prompt,
    filledFrom,
    elsewhere,
    asked,
    offers,
  }: {
    hostname: string;
    tab: Tab;
    prompt?: SavePrompt | undefined;
    filledFrom?: string | undefined;
    /** See SaveFlow.elsewhere. */
    elsewhere?: (() => void) | undefined;
    /** See SaveFlow.asked. */
    asked?: boolean | undefined;
    /** Which of these the user wants to be asked about; one turned off is neither asked nor saved. */
    offers?: Offers | undefined;
  },
): Promise<SaveOutcome> {
  const flow = flowFor(saving, item, hostname, tab, filledFrom, elsewhere, asked, offers);
  const plan = await flow.plan();
  if (plan.step === "none") return NOT_SAVED;
  if (plan.step === "all") return offerAll(flow, plan, prompt);
  if (plan.step === "saved") return { status: "saved", username: plan.name, confirmed: true };
  if (offers && !offers[plan.step]) return NOT_SAVED;
  // the user said save, in the popup: an update included, as that's this password they chose
  if (!prompt) return outcomeOf(await flow.write(plan.to.account, "update"), plan.to);
  if (plan.to.state === "ready" && plan.to.asksFirst)
    return outcomeOf(await flow.write(plan.to.account, plan.step), plan.to);
  return prompt(flow, plan);
}

/** How a save came out once known: waits while the provider asks the user. */
export function settled(outcome: SaveOutcome): Promise<SettledSave> {
  return outcome.status === "asking" ? outcome.settle() : Promise.resolve(outcome);
}
