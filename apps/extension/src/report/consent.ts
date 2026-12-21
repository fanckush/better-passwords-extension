// Firefox asks the user before an extension sends a page's content anywhere: on their first report.
// Elsewhere, sending it is the user's click on Send. A report without the page doesn't ask: what it
// says (the site's address, and the user's own words) is allowed since the extension was installed.

const NEEDED = { data_collection: ["websiteContent"] };

// WXT's browser types don't yet expose Firefox's data_collection permission field.
interface Permissions {
  contains(permissions: typeof NEEDED): Promise<boolean>;
  request(permissions: typeof NEEDED): Promise<boolean>;
}
const permissions = () => browser.permissions as unknown as Permissions;

/** Call directly from a user event, before awaiting anything else. */
export async function requestReportConsent(): Promise<boolean> {
  return import.meta.env.FIREFOX ? permissions().request(NEEDED) : true;
}

/** Whether the browser will ask before a report with the page goes out, for the screen to say so first. */
export async function reportWillAsk(): Promise<boolean> {
  return import.meta.env.FIREFOX && !(await permissions().contains(NEEDED));
}

const ANSWER_MS = 60_000;
let latest = 0;

/**
 * For the background, which sends the report: Firefox may close the popup as its prompt opens, so
 * the popup hands the report over first and this waits for the answer. False if it isn't allowed
 * within a minute, or another report was asked for meanwhile (declined, then Send again). "now": it
 * was asked for this report.
 */
export async function reportConsent(): Promise<"already" | "now" | false> {
  if (!import.meta.env.FIREFOX || (await permissions().contains(NEEDED))) return "already";
  const mine = ++latest;
  return new Promise((resolve) => {
    const answer = (allowed: boolean) => {
      browser.permissions.onAdded.removeListener(added);
      clearTimeout(timer);
      resolve(allowed && mine === latest ? "now" : false);
    };
    const added = () => {
      void permissions()
        .contains(NEEDED)
        .then((allowed) => allowed && answer(true));
    };
    const timer = setTimeout(() => answer(false), ANSWER_MS);
    browser.permissions.onAdded.addListener(added);
  });
}
