// Bitwarden's errors (packages/bitwarden) in the user's language. Each page that talks to Bitwarden
// or checks a server's address calls localizeBitwarden once, before it does.

import { setWords, type WordsId } from "@app/bitwarden";
import { t } from "../../i18n.ts";

const IN_LANGUAGE: Record<WordsId, (values: Record<string, string>) => string> = {
  "not-a-server-address": () => t("bw_error_not_server"),
  "no-server": () => t("bw_error_no_server"),
  "unsupported-key-settings": () => t("bw_error_key_settings"),
  "no-master-password": () => t("bw_error_no_master_password"),
  "argon2-unavailable": () => t("bw_error_argon2"),
  "wrong-code": () => t("bw_error_wrong_code"),
  "wrong-password": () => t("bw_error_wrong_password"),
  "sign-in-refused": () => t("bw_error_sign_in_refused"),
  "signed-out": () => t("bw_error_signed_out"),
  "sign-in-again": () => t("bw_error_sign_in_again"),
  "no-tokens": () => t("bw_error_no_tokens"),
  "rate-limited": () => t("bw_error_rate_limited"),
  "server-status": ({ status }) => t("bw_error_server_status", { status: status ?? "" }),
  "server-problem": ({ status }) => t("bw_error_server_problem", { status: status ?? "" }),
  "unreachable-cloud": () => t("bw_error_unreachable_cloud"),
  "unreachable-server": () => t("bw_error_unreachable_server"),
};

export function localizeBitwarden(): void {
  setWords((id, values) => IN_LANGUAGE[id](values));
}
