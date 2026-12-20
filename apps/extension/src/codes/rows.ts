// What the menu and the popup list for an authenticator setup a page shows: a row for each thing
// that can be done with it (docs/adding-codes.md). Drawn by each in its own way.

import type { AccountView } from "../accounts/types.ts";
import { t } from "../i18n.ts";
import type { CodeSetupView, CodeTarget } from "../messages.ts";
import { COPY, LOCK, OPEN, PLUS, REFRESH, TIMER } from "../ui/icons.ts";

/**
 * - "add": saves it in the login `ref`, or a new one. "replace": the same, after asking.
 * - "open": opens the account's app to add it. "copy": copies its key. "fill": fills its digits.
 * - "unlock": unlocks the account. "show-app": opens the app, for the user to change something there.
 */
export type SetupAction =
  | { do: "add" | "open"; ref?: string }
  | { do: "replace"; ref: string; username: string }
  | { do: "copy" | "fill" | "unlock" | "show-app" };

export interface SetupRow {
  setup: string;
  account: AccountView;
  glyph: string;
  title: string;
  detail: string;
  /** The detail is a sentence of ours, read whole, not a username. */
  says?: true;
  action: SetupAction;
  /** Said above it. */
  ask?: string;
}

/** The setup's own name, to tell several on a page apart. */
export function setupName({ issuer, username }: CodeSetupView): string {
  return [issuer, username].filter(Boolean).join(" · ");
}

/** A setup that's in a login already needs no row: its code is among the saved ones. */
export function isAdded({ targets }: CodeSetupView): boolean {
  return targets.some(({ kind }) => kind === "added");
}

export function setupRows(setup: CodeSetupView, accounts: readonly AccountView[]): SetupRow[] {
  return setup.targets.flatMap((target) => {
    const account = accounts.find((a) => a.id === target.account);
    if (!account) return [];
    return targetRows(setup, target, account).map((row) => ({ ...row, setup: setup.id, account }));
  });
}

type Row = Omit<SetupRow, "setup" | "account">;

function targetRows(setup: CodeSetupView, target: CodeTarget, view: AccountView): Row[] {
  const account = view.label;
  const inApp = view.capabilities.addCodes === "in-app";
  switch (target.kind) {
    case "added":
      return [];
    case "new":
      return [{ glyph: PLUS, title: t("code_new_login", { account }), detail: setup.username, action: { do: "add" } }];
    case "hand-over":
      return [{ glyph: PLUS, title: t("code_add_in", { account }), detail: setup.username, action: { do: "open" } }];
    case "unlock":
      return [{ glyph: LOCK, title: t("code_unlock_to_add", { account }), detail: "", action: { do: "unlock" } }];
    case "copy":
      return [
        {
          glyph: COPY,
          title: t("code_copy_key"),
          detail: t("code_paste_in", { account }),
          says: true,
          action: { do: "copy" },
        },
      ];
    case "handed-over":
      return [
        {
          ask: t("code_added_in", { account }),
          glyph: TIMER,
          title: t("code_fill"),
          detail: "",
          action: { do: "fill" },
        },
        inApp
          ? { glyph: OPEN, title: t("code_open_again", { account }), detail: "", action: { do: "open" } }
          : { glyph: COPY, title: t("code_copy_again"), detail: "", action: { do: "copy" } },
      ];
  }
  const { ref } = target;
  const username = target.username || t("no_username");
  const detail = target.site ? `${username} · ${target.site}` : username;
  switch (target.kind) {
    case "add":
      return [
        inApp
          ? { glyph: PLUS, title: t("code_add_in", { account }), detail, action: { do: "open", ref } }
          : { glyph: PLUS, title: t("code_add"), detail, action: { do: "add", ref } },
      ];
    case "replace":
      return [{ glyph: REFRESH, title: t("code_replace"), detail, action: { do: "replace", ref, username } }];
    case "has-code":
      return [
        {
          glyph: OPEN,
          title: t("code_remove_first", { account }),
          detail: t("code_has_already", { username }),
          says: true,
          action: { do: "show-app" },
        },
      ];
    case "reprompt":
      return [
        {
          glyph: COPY,
          title: t("code_copy_key"),
          detail: t("code_reprompt", { username, account }),
          says: true,
          action: { do: "copy" },
        },
      ];
  }
}
