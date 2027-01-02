import { type ChildProcess, execSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type BrowserContext,
  test as base,
  chromium,
  expect,
  type Frame,
  type Locator,
  type Page,
} from "@playwright/test";
import type { VaultEntry } from "../../../../packages/fake-helper/src/fake-helper.ts";
import type { FakeStrongboxOptions } from "../../../../packages/fake-strongbox/src/fake-strongbox.ts";
import { BRIDGE_HOST, COMPANION_HOST, EXTENSION_ID, STRONGBOX_HOST } from "../../src/config.ts";

// lets tests intercept the extension background's own requests (a fake iCloud for Hide My Email)
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";

export const PAIRING_CODE = "246810";
const extensionPath = resolve(import.meta.dirname, "../../.output/chrome-mv3");

/**
 * A copy of the built extension in `dir` that takes this computer for a Mac, so what it offers only
 * there (Apple's setup, the companion app, Strongbox) is tested on CI's Linux runners too: the
 * browser's answer about the platform is replaced in the built scripts. With `privacyAllowed`, the
 * optional "privacy" permission is given from the start: the browser's own question about it is a
 * native window, which Playwright can't answer.
 */
function extensionCopy(dir: string, privacyAllowed: boolean): string {
  const copy = join(dir, "extension");
  cpSync(extensionPath, copy, { recursive: true });
  let patched = 0;
  for (const name of readdirSync(copy, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".js")) continue;
    const script = readFileSync(join(copy, name), "utf8");
    const onMac = script.replace(/[\w$]+\.runtime\.getPlatformInfo\(\)/g, 'Promise.resolve({os:"mac"})');
    if (onMac === script) continue;
    writeFileSync(join(copy, name), onMac);
    patched++;
  }
  // the background and the pages each ask
  if (patched < 2) throw new Error("the built extension no longer asks for the platform as extensionCopy expects");
  if (privacyAllowed) {
    const manifest = JSON.parse(readFileSync(join(copy, "manifest.json"), "utf8"));
    manifest.permissions.push("privacy");
    manifest.optional_permissions = manifest.optional_permissions.filter((p: string) => p !== "privacy");
    writeFileSync(join(copy, "manifest.json"), JSON.stringify(manifest));
  }
  return copy;
}

const fakeHelper = resolve(import.meta.dirname, "../../../../packages/fake-helper/src/main.ts");
const fakeCompanion = resolve(import.meta.dirname, "../../../../packages/fake-helper/src/companion-main.ts");
const fakeAfproxy = resolve(import.meta.dirname, "../../../../packages/fake-strongbox/src/afproxy.ts");
const fakeStrongboxApp = resolve(import.meta.dirname, "../../../../packages/fake-strongbox/src/app-main.ts");

/**
 * Strongbox on the Mac, as the fake companion app finds it when linking (`link`, default "linked")
 * and the fake app runs it: its databases, whether it's open, how unlocking goes.
 */
export type StrongboxSetup = FakeStrongboxOptions & { link?: "linked" | "not-installed" | "autofill-off" };

/**
 * How the fake Touch ID companion behaves; "none" leaves it uninstalled, "no-touch-id" is a Mac without
 * it, "quiet" enters the code without asking once confirmed, "update" has an update out (9.9.9).
 */
export type CompanionMode = "none" | "ok" | "no-touch-id" | "quiet" | "update" | "cancelled" | "needs-accessibility";

const COMPANION_RESULTS: Partial<Record<CompanionMode, string>> = {
  "no-touch-id": "ok FAKE_COMPANION_CHECK=password",
  quiet: "ok FAKE_COMPANION_QUIET=1",
  update: "ok FAKE_COMPANION_UPDATE=9.9.9",
};

function writeHost(dir: string, name: string, script: string) {
  const path = join(dir, `${name}.sh`);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
  writeFileSync(
    join(dir, "profile", "NativeMessagingHosts", `${name}.json`),
    JSON.stringify({
      name,
      description: "test double for e2e tests",
      path,
      type: "stdio",
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    }),
  );
}

// browsers start native hosts with a minimal PATH, so call bun by absolute path
const bun = () => execSync("command -v bun", { encoding: "utf8" }).trim();

/** What the setup script does, for the fake helper: registers it in the profile at `dir`. */
export function registerFakeHelper(dir: string, declineSaves = false): void {
  const vault = join(dir, "vault.json");
  const log = join(dir, "helper.log");
  writeHost(
    dir,
    BRIDGE_HOST,
    `#!/bin/sh\nexport FAKE_HELPER_CODE=${PAIRING_CODE} FAKE_HELPER_VAULT="${vault}" FAKE_HELPER_LOG="${log}"${declineSaves ? " FAKE_HELPER_SAVE=decline" : ""}\nexec "${bun()}" "${fakeHelper}"\n`,
  );
}

/**
 * The setup in a browser macOS blocks: the registration is there, but the helper dies before it
 * answers, as when macOS kills it at launch. Each launch is logged, to count them.
 */
export function registerBlockedHelper(dir: string): void {
  // dd reads what the browser sent: quitting with that unread, Chromium on Linux sometimes reports
  // a communication error where on a Mac it says the host has exited
  writeHost(
    dir,
    BRIDGE_HOST,
    `#!/bin/sh\necho launch >> "${join(dir, "launches.log")}"\ndd bs=65536 count=1 >/dev/null 2>&1\nexit 0\n`,
  );
}

/**
 * Registers the fake helper (and optionally the fake companion) inside a fresh profile. Without
 * `setUp`, the profile is like a browser before the setup script ran.
 */
export function profileWithFakeHelper(
  companion: CompanionMode,
  declineSaves: boolean,
  companionEmails: string,
  vaultEntries: VaultEntry[] = [{ hostname: "localhost", username: "e2e-user", password: "e2e-pass" }],
  setUp = true,
  strongbox?: StrongboxSetup,
  sheet = false,
): string {
  const dir = mkdtempSync(join(tmpdir(), "app-e2e-"));
  writeFileSync(join(dir, "vault.json"), JSON.stringify(vaultEntries));
  mkdirSync(join(dir, "profile", "NativeMessagingHosts"), { recursive: true });
  if (setUp) registerFakeHelper(dir, declineSaves);
  if (companion !== "none") {
    writeHost(
      dir,
      COMPANION_HOST,
      `#!/bin/sh\nexport FAKE_COMPANION_CODE=${PAIRING_CODE} FAKE_COMPANION_RESULT=${COMPANION_RESULTS[companion] ?? companion} FAKE_COMPANION_EMAILS="${companionEmails}" FAKE_COMPANION_KEYS="${join(dir, "unlock-keys.json")}"${strongbox ? strongboxCompanionEnv(dir, strongbox) : ""}${sheet ? ` FAKE_COMPANION_SHEET="${dir}"` : ""}\nexec "${bun()}" "${fakeCompanion}"\n`,
    );
  }
  return dir;
}

/** The fake Strongbox's files in a test's folder: its socket, what it starts with, its log. */
const strongboxFiles = (dir: string) => ({
  socket: join(dir, "sb.sock"),
  state: join(dir, "strongbox.json"),
  log: join(dir, "strongbox.log"),
  afproxy: join(dir, "afproxy.sh"),
  launch: join(dir, "strongbox-launch.log"),
});

/** What the fake companion needs to link Strongbox: what it finds, and where it writes our manifest. */
function strongboxCompanionEnv(dir: string, strongbox: StrongboxSetup): string {
  const { link = "linked", ...options } = strongbox;
  const files = strongboxFiles(dir);
  writeFileSync(files.state, JSON.stringify(options));
  // Strongbox's afproxy, which only our manifest (written when linking) points the browser at
  writeFileSync(
    files.afproxy,
    `#!/bin/sh\nexport FAKE_STRONGBOX_SOCKET="${files.socket}" FAKE_STRONGBOX_STATE="${files.state}" FAKE_STRONGBOX_LOG="${files.log}" FAKE_STRONGBOX_LAUNCH="${files.launch}"\nexec "${bun()}" "${fakeAfproxy}"\n`,
  );
  chmodSync(files.afproxy, 0o755);
  const manifest = join(dir, "profile", "NativeMessagingHosts", `${STRONGBOX_HOST}.json`);
  return ` FAKE_COMPANION_STRONGBOX=${link} FAKE_COMPANION_STRONGBOX_MANIFEST="${manifest}" FAKE_COMPANION_STRONGBOX_HOST="${files.afproxy}" FAKE_COMPANION_EXTENSION_ID=${EXTENSION_ID}`;
}

/** Starts the fake Strongbox app. */
function spawnStrongbox(dir: string): ChildProcess {
  const files = strongboxFiles(dir);
  return spawn(bun(), [fakeStrongboxApp], {
    stdio: "ignore",
    env: {
      ...process.env,
      FAKE_STRONGBOX_SOCKET: files.socket,
      FAKE_STRONGBOX_STATE: files.state,
      FAKE_STRONGBOX_LOG: files.log,
    },
  });
}

/** Starts the fake Strongbox app (it's open), answering on its socket once this resolves. */
async function startStrongbox(dir: string): Promise<ChildProcess> {
  const app = spawnStrongbox(dir);
  for (let i = 0; i < 100 && !existsSync(strongboxFiles(dir).socket); i++) await new Promise((r) => setTimeout(r, 50));
  return app;
}

/** Requests the fake Strongbox app took, of one type (see MessageType's names). */
export function strongboxTaken(context: BrowserContext, type: string): Record<string, unknown>[] {
  let text = "";
  try {
    text = readFileSync(strongboxFiles(profileDirs.get(context) ?? "").log, "utf8");
  } catch {
    // nothing taken yet
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; body: Record<string, unknown> })
    .filter((entry) => entry.type === type)
    .map((entry) => entry.body);
}

/** The inline menu's frame. It sits in a closed shadow root, so find it among the page's frames. */
export async function menuFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 50; i++) {
    const frame = page.frames().find((f) => f.url().includes("/menu.html#") && !f.isDetached());
    // a menu can be replaced right after it appears (the field asked again); then look again
    const rendered = await frame?.waitForSelector("#menu > *", { timeout: 2_000 }).catch(() => undefined);
    if (frame && rendered && !frame.isDetached()) {
      // The menu ignores clicks during its first 300 ms on screen (clickjacking guard); a person
      // never clicks that fast, so neither does the test. The clock starts once it has rendered.
      await page.waitForTimeout(500);
      return frame;
    }
    await page.waitForTimeout(100);
  }
  throw new Error("the inline menu did not open");
}

const profileDirs = new WeakMap<BrowserContext, string>();

const launch = (dir: string, extension: string, browserArgs: string[]) =>
  chromium.launchPersistentContext(join(dir, "profile"), {
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, ...browserArgs],
  });

/**
 * Opens the profile again once the extension has restarted itself: Chromium doesn't bring back an
 * extension loaded from the command line, and may remember it as turned off. So the browser forgets
 * its settings, and the extension keeps what it stored. The caller closes the browser it gets.
 */
export async function reopened(context: BrowserContext): Promise<BrowserContext> {
  const dir = profileDirs.get(context) ?? "";
  await context.close();
  for (const file of ["Preferences", "Secure Preferences"])
    rmSync(join(dir, "profile", "Default", file), { force: true });
  const again = await launch(dir, join(dir, "extension"), []);
  await backgroundReady(again);
  return again;
}

type Fixtures = {
  companion: CompanionMode;
  /** The user answers every "Save password?" prompt with Not Now. */
  declineSaves: boolean;
  /** The emails on the "Me" card the fake companion reports (comma-separated), or "needs-contacts". */
  companionEmails: string;
  /** Extra command-line switches for the browser. */
  browserArgs: string[];
  /** Whether the setup script has run for this browser; see `runSetup`. */
  setUp: boolean;
  /** The logins saved in the fake helper (one for localhost by default). */
  vaultEntries: VaultEntry[] | undefined;
  /** Strongbox on the Mac (needs the companion app to link it); none by default. */
  strongbox: StrongboxSetup | undefined;
  /** The companion app can show Apple's Hide My Email sheet (see sheetOf); it can't by default. */
  sheet: boolean;
  /** The optional "privacy" permission is given from the start (see extensionCopy); not by default. */
  privacyAllowed: boolean;
  /** Runs the setup (registers the fake helper) while the browser is open. */
  runSetup: () => void;
  /** Runs the setup in a browser macOS blocks; see registerBlockedHelper. */
  runBlockedSetup: () => void;
  /** How many times the blocked helper was launched. */
  blockedLaunches: () => number;
  context: BrowserContext;
  popupUrl: string;
  /** Search URLs of the requests to open the Passwords app that reached the fake helper. */
  passwordsAppLaunches: () => string[];
  /** The authenticator setups the Passwords app was asked to add. */
  codeSetups: () => string[];
  /** How many passwords the fake helper was asked for (each one may cost a Touch ID). */
  passwordReads: () => number;
  /** Logins the fake helper saved (after the simulated "Save password?" prompt). */
  helperSaves: () => { hostname: string; username: string; password: string }[];
};

/**
 * Clicks `target` in one of our frames (a menu, a card), where the click may close the frame. Playwright
 * then sometimes waits for the click's answer from the closed frame until the test times out, so the
 * frame closing counts as clicked; what the click did is for the test to check.
 */
export async function clickIn(frame: Frame, target: Locator): Promise<void> {
  const page = frame.page();
  let detached = (_: Frame) => {};
  const closed = new Promise<void>((done) => {
    detached = (gone) => gone === frame && done();
  });
  page.on("framedetached", detached);
  const click = target.click();
  // left waiting, it fails once the page closes
  click.catch(() => {});
  try {
    await Promise.race([click, closed]);
  } finally {
    page.off("framedetached", detached);
  }
}

/**
 * Clicks an item in the menu like a person would. The menu ignores clicks until it has been
 * visibly on screen for 300 ms (clickjacking guard), and that clock restarts when the menu
 * re-renders, e.g. after unlocking. The menu's tab comes to the front first, as a person would have
 * it: Chromium on Linux draws a covered tab once a second, so its menu isn't on screen long enough.
 */
export async function choose(menu: Frame, text: string): Promise<void> {
  await menu.page().bringToFront();
  const item = menu.getByText(text);
  await expect(item).toBeVisible();
  await menu.page().waitForTimeout(500);
  await clickIn(menu, item);
}

/**
 * What the menu sends when a login is chosen: as a browser without IntersectionObserver v2 would.
 * A refusal test passes as well when this message is wrong, so clickjacking.spec.ts checks that it
 * fills a menu nothing hides.
 */
export async function requestFill(menu: Frame, username = "e2e-user"): Promise<void> {
  // the login's ref, as list-logins gives it: its account, and its id there (Apple's: the username)
  const ref = JSON.stringify(["apple", username]);
  await menu.evaluate((ref) => {
    type Runtime = { runtime: { sendMessage(message: unknown): Promise<unknown> } };
    const { chrome } = globalThis as unknown as { chrome: Runtime };
    const nonce = new URLSearchParams(location.hash.slice(1)).get("nonce");
    void chrome.runtime.sendMessage({ type: "fill-from-menu", nonce, ref, menuNonce: nonce });
  }, ref);
}

/** Saves the extension's settings directly, as the popup would. */
export async function saveSettings(context: BrowserContext, settings: Record<string, boolean>): Promise<void> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  type Storage = { storage: { local: { set(items: object): Promise<void>; get(key: string): Promise<object> } } };
  const saved = await worker.evaluate(async (settings) => {
    const { chrome } = globalThis as unknown as { chrome: Storage };
    await chrome.storage.local.set({ settings });
    return chrome.storage.local.get("settings");
  }, settings);
  expect(saved).toEqual({ settings });
}

/** The background's reply to one of our pages: the answer, or why it refused. */
export type Envelope = { ok: boolean; value?: unknown; error?: string };

/**
 * One of our pages in a tab, to send the background what our pages send. The companion app's page,
 * which only reads the status as it opens: not the popup, whose own start-up (a fresh code for a
 * locked account, say) would run alongside the test.
 */
export async function extensionPage(context: BrowserContext) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${EXTENSION_ID}/companion.html`);
  /** The reply as it comes, refusals included. */
  const ask = (message: Record<string, unknown>) =>
    page.evaluate(async (message) => {
      type Runtime = { runtime: { sendMessage(message: unknown): Promise<Envelope> } };
      const { chrome } = globalThis as unknown as { chrome: Runtime };
      return chrome.runtime.sendMessage(message);
    }, message);
  /** The answer; a refusal throws. */
  const send = async (message: Record<string, unknown>): Promise<unknown> => {
    const reply = await ask(message);
    if (!reply.ok) throw new Error(reply.error);
    return reply.value;
  };
  return { page, ask, send };
}

/** Sets some of the user's settings, as the popup's switches do. */
export async function setSettings(context: BrowserContext, settings: Record<string, unknown>): Promise<void> {
  const { page, send } = await extensionPage(context);
  await send({ type: "set-settings", settings });
  await page.close();
}

/** Entries of one type from the fake helper's log. */
function helperLog(context: BrowserContext, type: string): Record<string, unknown>[] {
  let text = "";
  try {
    text = readFileSync(join(profileDirs.get(context) ?? "", "helper.log"), "utf8");
  } catch {
    // nothing logged yet
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.type === type);
}

/**
 * Waits until the extension's background listens. The browser is handed over before that, and on a
 * cold CI Mac the rest of its start outlasts the wait for a menu (the first click there is answered
 * only once it's up). A person never gets to a login form that soon after the browser starts.
 */
async function backgroundReady(context: BrowserContext): Promise<void> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const listens = () =>
    worker.evaluate(() => {
      type Runtime = { runtime?: { onMessage: { hasListeners(): boolean } } };
      return (globalThis as unknown as { chrome: Runtime }).chrome.runtime?.onMessage.hasListeners() ?? false;
    });
  await expect.poll(listens, { message: "the extension's background did not start", timeout: 30_000 }).toBe(true);
}

/**
 * The companion app's connection to this browser, as its manifest: taken away, the browser can't
 * start it (as before the app connects this browser), and put back, as its link does.
 */
export function companionConnection(context: BrowserContext) {
  const manifest = join(profileDirs.get(context) ?? "", "profile", "NativeMessagingHosts", `${COMPANION_HOST}.json`);
  return {
    remove: () => renameSync(manifest, `${manifest}.away`),
    restore: () => renameSync(`${manifest}.away`, manifest),
  };
}

/** Apple's Hide My Email sheet, as the fake companion app shows it: waits until a test answers it. */
export function sheetOf(context: BrowserContext) {
  const dir = profileDirs.get(context) ?? "";
  const open = join(dir, "sheet-open");
  return {
    /** Waits for it to open, for this site. */
    async opened(hostname: string): Promise<void> {
      await expect.poll(() => (existsSync(open) ? readFileSync(open, "utf8") : undefined)).toBe(hostname);
    },
    async answer(outcome: { address: string } | { error: string }): Promise<void> {
      writeFileSync(join(dir, "sheet-answer.new"), JSON.stringify(outcome));
      renameSync(join(dir, "sheet-answer.new"), join(dir, "sheet-answer"));
      await expect.poll(() => existsSync(open)).toBe(false);
    },
  };
}

export const test = base.extend<Fixtures, { siteUrl: string }>({
  // a tiny static server for the test pages, on http://localhost (which the extension allows)
  siteUrl: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature
    async ({}, use) => {
      const pages = resolve(import.meta.dirname, "pages");
      const server = createServer((req, res) => {
        const name = (req.url ?? "/").split("?")[0]?.replace(/[^a-z0-9.-]/gi, "") || "login.html";
        let body: Buffer;
        try {
          body = readFileSync(join(pages, name));
        } catch {
          res.writeHead(404).end();
          return;
        }
        const type = name.endsWith(".js") ? "text/javascript" : "text/html";
        res.writeHead(200, { "content-type": type }).end(body);
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      await use(`http://localhost:${(server.address() as AddressInfo).port}`);
      server.close();
    },
    { scope: "worker" },
  ],
  companion: ["none", { option: true }],
  declineSaves: [false, { option: true }],
  companionEmails: ["jane@example.com,jane.work@example.com", { option: true }],
  browserArgs: [[], { option: true }],
  setUp: [true, { option: true }],
  vaultEntries: [undefined, { option: true }],
  strongbox: [undefined, { option: true }],
  sheet: [false, { option: true }],
  privacyAllowed: [false, { option: true }],
  context: async (
    { companion, declineSaves, companionEmails, browserArgs, setUp, vaultEntries, strongbox, sheet, privacyAllowed },
    use,
  ) => {
    const dir = profileWithFakeHelper(companion, declineSaves, companionEmails, vaultEntries, setUp, strongbox, sheet);
    let app = strongbox && strongbox.running !== false ? await startStrongbox(dir) : undefined;
    // afproxy asked to open Strongbox: opened as Launch Services would, not as afproxy's child
    const launches = strongbox
      ? setInterval(() => {
          if (app || !existsSync(strongboxFiles(dir).launch)) return;
          app = spawnStrongbox(dir);
        }, 100)
      : undefined;
    const extension = extensionCopy(dir, privacyAllowed);
    const context = await launch(dir, extension, browserArgs);
    profileDirs.set(context, dir);
    await backgroundReady(context);
    await use(context);
    await context.close();
    clearInterval(launches);
    app?.kill();
    rmSync(dir, { recursive: true, force: true });
  },
  runSetup: async ({ context, declineSaves }, use) => {
    await use(() => registerFakeHelper(profileDirs.get(context) ?? "", declineSaves));
  },
  runBlockedSetup: async ({ context }, use) => {
    await use(() => registerBlockedHelper(profileDirs.get(context) ?? ""));
  },
  blockedLaunches: async ({ context }, use) => {
    await use(() => {
      try {
        return readFileSync(join(profileDirs.get(context) ?? "", "launches.log"), "utf8")
          .split("\n")
          .filter(Boolean).length;
      } catch {
        return 0;
      }
    });
  },
  passwordsAppLaunches: async ({ context }, use) => {
    await use(() => helperLog(context, "launch").map((entry) => entry.url as string));
  },
  codeSetups: async ({ context }, use) => {
    await use(() => helperLog(context, "code-setup").map((entry) => entry.uri as string));
  },
  passwordReads: async ({ context }, use) => {
    await use(() => helperLog(context, "password-read").length);
  },
  helperSaves: async ({ context }, use) => {
    await use(() =>
      helperLog(context, "save").map(({ hostname, username, password }) => ({
        hostname: hostname as string,
        username: username as string,
        password: password as string,
      })),
    );
  },
  popupUrl: async ({ context }, use) => {
    if (context.serviceWorkers().length === 0) await context.waitForEvent("serviceworker");
    await use(`chrome-extension://${EXTENSION_ID}/popup.html`);
  },
});

export { expect } from "@playwright/test";
