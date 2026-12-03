// How a login's saved sites relate to the page. Apple and Bitwarden both offer the logins of a whole
// domain: on home.example.com, the ones saved for files.example.com too, and Google's sign-in at
// accounts.google.com needs the one saved for myaccount.google.com. So all of them are listed, but
// those saved for this host (or a parent or subdomain of it) come first, each with its own site.

import { isSameHost, isSameSite, siteHost } from "@app/protocol";

export interface SiteMatch {
  /** The saved site to show for the login: this host, else a parent or subdomain of it, else another. */
  site?: string;
  /** Saved only for a sibling subdomain or a related domain, not this host or a parent or subdomain of it. */
  elsewhere: boolean;
}

/** Without sites (an account that doesn't say), a login counts as this site's. */
export function siteMatch(sites: readonly string[] | undefined, hostname: string): SiteMatch {
  const saved = (sites ?? []).filter((site) => siteHost(site) !== "");
  if (saved.length === 0) return { elsewhere: false };
  const best = saved.find((site) => isSameHost(site, hostname)) ?? saved.find((site) => isSameSite(site, hostname));
  if (best !== undefined) return { site: siteHost(best), elsewhere: false };
  return { site: siteHost(saved[0] as string), elsewhere: true };
}
