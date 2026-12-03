/**
 * Whether a login the helper says is for `site` may answer a request made for `hostname`.
 *
 * Password replies carry no request id, so a late answer to a replaced read can arrive for a newer
 * one in the same tab. Apple's helper matches logins by domain, so `www.` or another subdomain of
 * the saved site is fine; an unrelated domain is not. Siblings sharing only a parent
 * (`alice.github.io` and `mallory.github.io`) don't match, so shared hosting stays apart without a
 * public suffix list.
 */
export function isSameSite(site: string, hostname: string): boolean {
  const a = normalize(site);
  const b = normalize(hostname);
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** Whether two saved sites (bare hosts or URLs) name the same host. */
export function isSameHost(a: string, b: string): boolean {
  const host = normalize(a);
  return host !== "" && host === normalize(b);
}

/** A saved site's hostname, lowercase, for showing: the helper may send a bare host or a URL. */
export function siteHost(site: string): string {
  return normalize(site);
}

/** Lowercase hostname without a port or trailing dot; accepts a bare host ("nas.lan:8123") or a URL. */
function normalize(value: string): string {
  const site = value.trim().toLowerCase();
  if (!site) return "";
  try {
    return new URL(site.includes("://") ? site : `https://${site}`).hostname.replace(/\.$/, "");
  } catch {
    return "";
  }
}
