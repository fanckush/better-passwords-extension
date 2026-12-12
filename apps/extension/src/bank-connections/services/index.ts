// The services the extension knows (docs/bank-connections.md). A new one is a file next to this
// and a line below; nothing else names a service.

import type { BankConnectionService } from "../types.ts";
import { plaid } from "./plaid.ts";

export const SERVICES: readonly BankConnectionService[] = [plaid];

/** The service whose frames load from `origin`, if any: the origin must match exactly. */
export function serviceAt(origin: string): BankConnectionService | undefined {
  return SERVICES.find((service) => service.origins.includes(origin));
}

/** Where the content script that watches their frames runs. */
export const SERVICE_MATCHES: string[] = SERVICES.flatMap((service) => service.origins.map((origin) => `${origin}/*`));
