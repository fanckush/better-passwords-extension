// Which site a passkey request is for (its "relying party ID"), checked against where the request
// came from, as browsers check it: the page's host, or a parent domain of it that is a site of its
// own (not a public suffix such as "co.uk" or "github.io"). An IP address can only be itself.
// Related origins (a site naming others in /.well-known/webauthn) aren't followed: such requests
// are left to the browser.

import { getDomain, parse } from "tldts";

/** Origins a passkey may be used from: https, and http on this computer. */
export function isPasskeyOrigin(origin: URL): boolean {
  if (origin.protocol === "https:") return true;
  return origin.protocol === "http:" && (origin.hostname === "localhost" || origin.hostname.endsWith(".localhost"));
}

/**
 * The relying party ID for a request from `origin` asking for `requested` (none: the page's host),
 * or undefined when the page may not ask for it.
 */
export function relyingPartyId(origin: URL, requested?: string): string | undefined {
  if (!isPasskeyOrigin(origin)) return undefined;
  const host = origin.hostname.toLowerCase();
  if (requested === undefined) return host;
  const rpId = requested.toLowerCase();
  if (rpId === host) return rpId;
  if (parse(host).isIp || host === "localhost") return undefined;
  if (!host.endsWith(`.${rpId}`)) return undefined;
  // a parent domain must be a site itself: "example.co.uk", never "co.uk"
  const site = getDomain(host, { allowPrivateDomains: true });
  return site !== null && (rpId === site || rpId.endsWith(`.${site}`)) ? rpId : undefined;
}
