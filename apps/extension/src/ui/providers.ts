// The password managers a user can add, as the setup page and the popup show them: a tile (an
// original glyph, not the provider's logo) and a name, in one list to pick from.

import "./tiles.css";
import { addable, type ProviderId } from "../accounts/providers.ts";
import { OTHER_PROVIDER_ISSUE_URL } from "../config.ts";
import { t } from "../i18n.ts";
import type { Platform } from "../platform.ts";
import { h } from "./h.ts";
import { CHEVRON_FORWARD, icon, KEY, MORE, OPEN, SAFE, SHIELD } from "./icons.ts";

/** How each provider looks: its name and its glyph. */
const LOOKS: Record<ProviderId, { name: string; glyph: string }> = {
  apple: { name: t("apple_passwords"), glyph: KEY },
  bitwarden: { name: "Bitwarden", glyph: SHIELD },
  strongbox: { name: "Strongbox", glyph: SAFE },
};

const glyphOf = (id: string) => LOOKS[id as ProviderId]?.glyph ?? KEY;

/** The provider's tile, as on the picker and at the top of its setup. */
export function providerTile(id: string, size: "small" | "large" = "small"): HTMLElement {
  const glyph = glyphOf(id);
  return h("span", { class: `tile tile-${id} ${size}`, attrs: { "aria-hidden": "true" } }, icon(glyph));
}

/** A login's source, as a small tile on its icon: named for screen readers and on hover. */
export function providerBadge(id: string, label: string): HTMLElement {
  const glyph = glyphOf(id);
  return h(
    "span",
    {
      class: `tile tile-${id} source`,
      title: t("from_account", { account: label }),
      attrs: { role: "img", "aria-label": label },
    },
    icon(glyph),
  );
}

/**
 * One grouped list, a row per password manager that can be added on `os` (not one added already
 * that's added once: see src/accounts/providers.ts), then "Other", which asks for one on GitHub.
 */
export function providerPicker(options: {
  os: Platform;
  accounts: readonly { provider: string }[];
  /** A line under a row's name. */
  details?: Partial<Record<ProviderId, string>>;
  choose: (id: ProviderId) => void;
}) {
  const rows = addable(options.os, options.accounts).map(({ id, beta }) => {
    const forward = icon(CHEVRON_FORWARD);
    forward.classList.add("chevron");
    const row = h(
      "button",
      { class: "provider", type: "button" },
      providerTile(id),
      h(
        "span",
        { class: "provider-text" },
        h(
          "span",
          { class: "name" },
          LOOKS[id].name,
          beta ? h("span", { class: "beta", textContent: t("beta") }) : null,
        ),
        options.details?.[id] ? h("span", { class: "provider-detail", textContent: options.details[id] }) : null,
      ),
      forward,
    );
    row.addEventListener("click", () => options.choose(id));
    return row;
  });
  const other = h(
    "a",
    { class: "provider", href: OTHER_PROVIDER_ISSUE_URL, target: "_blank", rel: "noopener" },
    h("span", { class: "tile tile-other small", attrs: { "aria-hidden": "true" } }, icon(MORE)),
    h(
      "span",
      { class: "provider-text" },
      h("span", { class: "name", textContent: t("provider_another") }),
      h("span", { class: "provider-detail", textContent: t("provider_another_detail") }),
    ),
    icon(OPEN),
  );
  return h("div", { class: "providers" }, ...rows, other);
}
