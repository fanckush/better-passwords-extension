// Signing in to Bitwarden, on the setup page: server, email and master password, then the code
// Bitwarden asks for, if any (two-step login, or a new device). The master password stays in this
// page between steps, and is sent only to the background, which signs in.

import "./setup.css";
import { selfHostedUrl, serversFor } from "@app/bitwarden";
import { t } from "../i18n.ts";
import type { BitwardenServer, BitwardenSignIn, BitwardenSignInStep, SignInFor } from "../messages.ts";
import { send } from "../messages.ts";
import { bindCodeInput } from "./code-input.ts";
import { h } from "./h.ts";
import { providerTile } from "./providers.ts";
import { revealable } from "./reveal.ts";
import { offerSignInCodes, offerSignInLogins } from "./sign-in-fill.ts";

export interface BitwardenSignInOptions {
  /** Signing in again to an account that Bitwarden signed out: its id, email and server. */
  account?: { id: string; email?: string; server?: BitwardenServer };
  /** Once signed in, with the account's id: what shows next. */
  done: (account: string) => void;
}

const AUTHENTICATOR = 0;
const EMAIL = 1;

/** The sign-in, and its way back a step: from a code to the form (false: at the first step already). */
export interface SignInFlow {
  element: HTMLElement;
  back(): boolean;
}

/** The request the code step was for, to go back to the form with it filled in. */
const codeSteps = new WeakMap<HTMLElement, BitwardenSignIn>();

export function bitwardenSignIn(options: BitwardenSignInOptions): SignInFlow {
  const root = h("div", { class: "setup sign-in" });
  showForm(root, options);
  return {
    element: root,
    back() {
      const request = codeSteps.get(root);
      if (!request) return false;
      showForm(root, options, undefined, request);
      return true;
    },
  };
}

function field(label: string, input: HTMLElement) {
  return h("label", { class: "field" }, h("span", { textContent: label }), input);
}

function errorLine() {
  return h("p", { class: "error", hidden: true, attrs: { role: "alert" } });
}

function showError(line: HTMLElement, error: unknown) {
  line.textContent = error instanceof Error ? error.message : String(error);
  line.hidden = false;
}

/**
 * Where a login for this sign-in is saved, in the user's other password managers: the server's web
 * vault (see docs/sign-in-fill.md). Signing in again, the account itself is left out.
 */
function signInFor(server: BitwardenServer, options: BitwardenSignInOptions): SignInFor {
  return { site: serversFor(server).vault, ...(options.account ? { account: options.account.id } : {}) };
}

/** Pages the browser lets the extension reach already: any https site, and this computer. */
const reachable = (url: URL) =>
  url.protocol === "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1";

function showForm(root: HTMLElement, options: BitwardenSignInOptions, error?: unknown, filled?: BitwardenSignIn) {
  codeSteps.delete(root);
  const server = h(
    "select",
    { name: "server" },
    h("option", { value: "us", textContent: "bitwarden.com" }),
    h("option", { value: "eu", textContent: "bitwarden.eu" }),
    h("option", { value: "self-hosted", textContent: t("bw_self_hosted") }),
  );
  const address = h("input", {
    type: "text",
    name: "url",
    inputMode: "url",
    attrs: { autocomplete: "url" },
    spellcheck: false,
    placeholder: "vault.example.com",
  });
  const email = h("input", {
    type: "email",
    name: "email",
    required: true,
    autocomplete: "username",
    value: filled?.email ?? options.account?.email ?? "",
  });
  const password = h("input", {
    type: "password",
    name: "password",
    required: true,
    autocomplete: "current-password",
    value: filled?.password ?? "",
  });
  const chosen = filled?.server ?? options.account?.server;
  if (typeof chosen === "object") {
    server.value = "self-hosted";
    address.value = chosen.url;
  } else if (chosen) server.value = chosen;
  const submit = h("button", { class: "button primary", type: "submit", textContent: t("sign_in") });
  const problem = errorLine();
  if (error) showError(problem, error);

  const addressField = field(t("bw_server_address"), address);
  const showAddress = () => {
    const selfHosted = server.value === "self-hosted";
    addressField.hidden = !selfHosted;
    address.required = selfHosted;
  };
  showAddress();
  server.addEventListener("change", () => {
    showAddress();
    if (!addressField.hidden) address.focus();
  });
  const fields = [server, address, email, password, submit];
  offerSignInLogins(
    { username: email, password },
    {
      for: () => {
        try {
          const chosen = server.value === "self-hosted" ? { url: selfHostedUrl(address.value) } : server.value;
          return signInFor(chosen as BitwardenServer, options);
        } catch {
          // a self-hosted address not typed in full: nowhere to look yet
          return undefined;
        }
      },
      prefer: () => options.account?.email,
      onError: (e) => showError(problem, e),
    },
  );

  const form = h(
    "form",
    { class: "form" },
    field(t("bw_server"), server),
    addressField,
    field(t("bw_email"), email),
    field(t("master_password"), revealable(password)),
    problem,
    submit,
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    problem.hidden = true;
    let chosen: BitwardenServer;
    // asked for at once: the browser shows its prompt only while handling the click
    let allowed: Promise<boolean> = Promise.resolve(true);
    try {
      if (server.value === "self-hosted") {
        const url = selfHostedUrl(address.value);
        address.value = url;
        chosen = { url };
        const origin = new URL(url);
        if (!reachable(origin)) allowed = browser.permissions.request({ origins: [`${origin.origin}/*`] });
      } else chosen = server.value as BitwardenServer;
    } catch (e) {
      showError(problem, e);
      address.select();
      return;
    }
    for (const input of fields) input.disabled = true;
    submit.textContent = t("bw_signing_in");
    const request: BitwardenSignIn = { server: chosen, email: email.value.trim(), password: password.value };
    try {
      if (!(await allowed)) throw new Error(t("bw_allow_server"));
      await next(root, options, request, await signIn(options, request));
    } catch (e) {
      showError(problem, e);
      for (const input of fields) input.disabled = false;
      submit.textContent = t("sign_in");
      password.select();
    }
  });

  root.replaceChildren(
    providerTile("bitwarden", "large"),
    h("h1", { textContent: options.account ? t("bw_sign_in_again") : t("bw_sign_in") }),
    form,
    // said up front, so nobody has to find it out by going offline
    h("p", {
      class: "note",
      textContent: t("bw_vault_offline"),
    }),
  );
  // once on the page (the first form is drawn before the setup page shows it), unless the user
  // went to a field already
  const first = options.account?.email || filled ? password : email;
  const unfocused = () => !form.contains(document.activeElement);
  if (root.isConnected) first.focus();
  else requestAnimationFrame(() => unfocused() && first.focus());
}

function signIn(options: BitwardenSignInOptions, request: BitwardenSignIn): Promise<BitwardenSignInStep> {
  return send({
    type: "bitwarden-sign-in",
    ...(options.account ? { account: options.account.id } : {}),
    ...request,
  });
}

async function next(
  root: HTMLElement,
  options: BitwardenSignInOptions,
  request: BitwardenSignIn,
  step: BitwardenSignInStep,
): Promise<void> {
  if (step.status === "signed-in") {
    codeSteps.delete(root);
    return options.done(step.account);
  }
  if (step.status === "new-device") {
    return showCode(root, options, request, {
      title: t("bw_check_email"),
      lead: t("bw_new_device"),
      send: (code) => ({ ...request, newDeviceCode: code }),
    });
  }
  const { providers } = step;
  if (providers.includes(AUTHENTICATOR)) {
    return showCode(root, options, request, {
      title: t("bw_enter_code"),
      lead: t("bw_from_authenticator"),
      send: (code) => ({ ...request, twoFactor: { provider: AUTHENTICATOR, code } }),
      saved: true,
      ...(providers.includes(EMAIL)
        ? { other: { label: t("bw_email_code_instead"), run: () => emailCode(step.email) } }
        : {}),
    });
  }
  if (providers.includes(EMAIL)) return emailCode(step.email);
  throw new Error(t("bw_two_step_unsupported"));

  async function emailCode(address: string | undefined) {
    await send({
      type: "bitwarden-send-email-code",
      server: request.server,
      email: request.email,
      password: request.password,
    });
    return showCode(root, options, request, {
      title: t("bw_check_email"),
      lead: address ? t("bw_emailed_to", { address }) : t("bw_emailed"),
      send: (code) => ({ ...request, twoFactor: { provider: EMAIL, code } }),
    });
  }
}

interface CodeStep {
  title: string;
  lead: string;
  send: (code: string) => BitwardenSignIn;
  /** A code the user's other password managers may keep (an authenticator's, not an emailed one). */
  saved?: boolean;
  other?: { label: string; run: () => Promise<void> };
}

function showCode(root: HTMLElement, options: BitwardenSignInOptions, request: BitwardenSignIn, step: CodeStep) {
  const input = h("input", {
    class: "code",
    inputMode: "numeric",
    autocomplete: "one-time-code",
    ariaLabel: t("verification_code_field"),
  });
  const problem = errorLine();
  const busy = h("p", { class: "waiting", hidden: true }, h("span", { class: "spinner" }), t("bw_signing_in_wait"));
  bindCodeInput(input, async (code) => {
    input.disabled = true;
    busy.hidden = false;
    problem.hidden = true;
    try {
      await next(root, options, request, await signIn(options, step.send(code)));
    } catch (e) {
      showError(problem, e);
      busy.hidden = true;
      input.disabled = false;
      input.value = "";
      input.focus();
    }
  });
  if (step.saved) {
    offerSignInCodes(input, {
      for: () => signInFor(request.server, options),
      onError: (e) => showError(problem, e),
    });
  }
  const other = step.other ? h("button", { class: "link", type: "button", textContent: step.other.label }) : null;
  other?.addEventListener("click", () => {
    void step.other?.run().catch((e) => showError(problem, e));
  });
  root.replaceChildren(
    providerTile("bitwarden", "large"),
    h("h1", { textContent: step.title }),
    h("p", { class: "lead", textContent: step.lead }),
    input,
    busy,
    problem,
    ...(other ? [h("div", { class: "links" }, other)] : []),
  );
  codeSteps.set(root, request);
  input.focus();
}
