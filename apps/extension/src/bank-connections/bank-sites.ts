// The sites a bank's logins may be saved for, from what a service showed about it
// (docs/bank-connections.md#name-to-sites). Shared by every service. Only hints: the popup lists a
// site only if an account has logins saved for it.

import { getDomain, getPublicSuffix } from "tldts";
import type { BankReport } from "./types.ts";

/** At most this many sites are looked up for a bank: each is one question to each account. */
export const MAX_BANK_SITES = 8;

/**
 * The sites to look up for `bank`, most likely first. `pageHostname`: the page the service's window
 * is on, whose ending ("de") is tried after ".com" for a bank known only by its name.
 */
export function bankSites(bank: BankReport, pageHostname: string | undefined): string[] {
  const sites: string[] = [];
  const add = (site: string | null | undefined) => {
    if (site && !sites.includes(site) && sites.length < MAX_BANK_SITES) sites.push(site);
  };
  if (bank.website) {
    add(bank.website);
    add(getDomain(bank.website));
    return sites;
  }
  const pageEnding = pageHostname ? getPublicSuffix(pageHostname) : null;
  const endings = ["com", ...(pageEnding && pageEnding !== "com" ? [pageEnding] : [])];
  for (const label of nameLabels(bank.name)) {
    for (const ending of endings) add(`${label}.${ending}`);
  }
  return sites;
}

/**
 * Hostname labels a bank's name may stand for: "Bank of America" gives "bankofamerica" and
 * "bank-of-america"; "Huntington Bank - Personal" tries "Huntington Bank" first; a country tag
 * ("ING (DE)") is dropped.
 */
export function nameLabels(name: string): string[] {
  const base = name.replace(/\s*\([^)]*\)\s*$/, "").trim();
  // the brand before a dash first ("Huntington Bank - Personal & Business"); what follows a dash is
  // never tried alone, as it's often no bank at all ("Business", "OAuth")
  const [brand] = base.split(" - ");
  const parts = [...(brand && brand !== base ? [brand] : []), base];
  const labels: string[] = [];
  for (const part of parts) {
    // letters and digits only, so "U.S. Bank" is "us bank"; accents dropped ("Société" is "societe")
    const words = part
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[.'’&]/g, "")
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    if (words.length === 0) continue;
    for (const label of [words.join(""), words.join("-")]) {
      if (label.length <= 63 && !labels.includes(label)) labels.push(label);
    }
  }
  return labels;
}
