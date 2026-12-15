// The sites a Bitwarden account's server answers from, as the browser grants access to them: the
// user can take that away site by site, and signing in or syncing then fails.

import { type Server, serversFor } from "@app/bitwarden";
import { sitePattern } from "../../url-policy.ts";

/** Match patterns for the server's identity, API and web vault addresses (one for a self-hosted server). */
export function serverSites(server: Server): string[] {
  return [...new Set(Object.values(serversFor(server)).map((address) => sitePattern(new URL(address))))];
}
