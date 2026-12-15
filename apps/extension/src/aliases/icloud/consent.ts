// What Hide My Email needs the user to allow: access to icloud.com, which every browser lets the
// user take back site by site, and in Firefox, sending an email alias and site label to Apple using
// iCloud session cookies. Site information is already declared for the core native password lookup
// in Firefox.
export const HME_DATA_PERMISSIONS = ["personallyIdentifyingInfo", "websiteContent"];

/** iCloud's web service, where its addresses are made (see hide-my-email.ts). */
export const HME_ORIGINS = ["https://*.icloud.com/*"];

/** The port the popup holds open while it asks for these permissions (Firefox only). */
export const HME_CONSENT_PORT = "hide-my-email-consent";

interface Permissions {
  origins: string[];
  data_collection?: string[];
}

interface ConsentPermissions {
  contains(permissions: Permissions): Promise<boolean>;
  request(permissions: Permissions): Promise<boolean>;
}

// WXT's browser types don't yet expose Firefox's data_collection permission field.
function permissions(): ConsentPermissions {
  return browser.permissions as unknown as ConsentPermissions;
}

function needed(): Permissions {
  return import.meta.env.FIREFOX
    ? { origins: HME_ORIGINS, data_collection: HME_DATA_PERMISSIONS }
    : { origins: HME_ORIGINS };
}

export function hasHideMyEmailConsent(): Promise<boolean> {
  return permissions().contains(needed());
}

/**
 * Call directly from a user event, before awaiting anything else. Asks only for what's missing:
 * with all of it allowed already, the browser answers without asking.
 */
export function requestHideMyEmailConsent(): Promise<boolean> {
  return permissions().request(needed());
}
