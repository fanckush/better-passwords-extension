// Services that connect a bank to a site in their own frame, such as Plaid (docs/bank-connections.md).
// Each service is one file in services/, and only that file knows its frames' origins and markup.

/** The bank a service's frame is signing in to, as that frame shows it. */
export interface BankReport {
  /** As the service names it: "PayPal", "ING (DE)". */
  name: string;
  /** The bank's website, when the service showed it: "www.paypal.com". */
  website?: string;
}

/** What follows the user's choice of bank in a service's frame. */
export interface BankWatch {
  /** The bank whose sign-in the frame shows now, if any. */
  current(): BankReport | undefined;
  stop(): void;
}

export interface BankConnectionService {
  /** As the popup names it: "Plaid". A brand, so never translated. */
  name: string;
  /** The exact origins its frames load from: HTTPS, no wildcards. */
  origins: readonly string[];
  /**
   * The smallest side of its empty sign-in fields, in pixels, when its design shrinks them under their
   * labels. Fields that small are otherwise taken for hidden ones and never filled (see fillCredentials).
   */
  smallestField?: number;
  /** Runs in one of its frames, from the frame's start. */
  watch(document: Document): BankWatch;
}
