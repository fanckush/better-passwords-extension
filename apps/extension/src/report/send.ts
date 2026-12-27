// Sends a report of the page ("Report this page" in the popup): asks each of the tab's frames for its
// part, and hands the whole to the site's Worker, which files it (docs/reports.md). Runs in the
// background, so it goes out even if the popup closes. Nothing is sent but on the user's click.

import type { ScriptPublicPath } from "wxt/utils/inject-script";
import { SITE_URL } from "../config.ts";
import { Mask, reportedAddress } from "./clean.ts";
import {
  type LastFill,
  MAX_NOTE,
  type PageReport,
  type Problem,
  type ReportDetails,
  type ReportedFrame,
  type SessionEnd,
  type TabEvent,
} from "./types.ts";

export const REPORT_URL = `${SITE_URL}/report`;
/** The script each frame runs for its part (entrypoints/report-frame.ts). */
export const REPORT_FRAME_SCRIPT = "/report-frame.js" as ScriptPublicPath;

/** The Worker takes a little more (MAX_REPORT in apps/site/reports.js), and a GitHub issue 65,536. */
const MAX_REPORT = 55_000;
const MAX_FRAMES = 8;
const TIMEOUT_MS = 20_000;

/** The frames worth sending: the page, then those with fields, as many as fit. */
export function fittingFrames(frames: ReportedFrame[], room: number): ReportedFrame[] {
  const focused = (frame: ReportedFrame) => frame.fields.some((field) => field.focused);
  const ranked = frames
    .filter((frame) => frame.top || frame.fields.length > 0)
    .sort((a, b) => Number(focused(b)) - Number(focused(a)) || Number(b.top ?? false) - Number(a.top ?? false));
  const sent: ReportedFrame[] = [];
  let left = room;
  for (const frame of ranked.slice(0, MAX_FRAMES)) {
    const whole = JSON.stringify(frame).length;
    const kept: ReportedFrame = whole <= left ? frame : { ...frame, html: "", cut: true };
    const size = Math.min(whole, JSON.stringify(kept).length);
    if (size > left) continue;
    left -= size;
    sent.push(kept);
  }
  return sent.sort((a, b) => Number(b.top ?? false) - Number(a.top ?? false));
}

export interface ReportDeps {
  /** The tab's address. */
  address(tabId: number): Promise<string | undefined>;
  /** Each frame's part; fails, or gives none, where the page can't be read. */
  frames(tabId: number): Promise<ReportedFrame[]>;
  /** Whether suggestions could show: a setting turned off isn't the page's fault. */
  state(): Promise<Pick<PageReport, "suggestions" | "unlocked">>;
  /** The tab's last fill on the page at `address` (see LastFills.forReport). */
  lastFill(tabId: number, address: string | undefined): Promise<LastFill | undefined>;
  /** What we did on the page at `address` in the tab (see TabEvents.forReport). */
  events(tabId: number, address: string | undefined): Promise<TabEvent[]>;
  /** How the last sessions ended (see SessionEnds.forReport). */
  sessions(of: { times: boolean }): Promise<SessionEnd[]>;
  post(url: string, body: string, signal: AbortSignal): Promise<{ ok: boolean; status: number; answer: string }>;
}

/**
 * The user's note as it's sent: email addresses, ids and numbers replaced as in the page's copy
 * (see Mask), cut to MAX_NOTE. A password can't be told from words, so the screen asks for none.
 */
export function cleanNote(note: string | undefined): string | undefined {
  const text = new Mask()
    .text((note ?? "").trim())
    .slice(0, MAX_NOTE)
    .trim();
  return text === "" ? undefined : text;
}

/** What the user chose to send. */
export interface ReportAsk {
  tabId: number;
  problem: Problem;
  note?: string | undefined;
  details: ReportDetails;
  /** The page's copy, as the user was shown it (see previewFrames). None: they kept the page out. */
  frames?: ReportedFrame[] | undefined;
  /** The user has seen how an earlier report of the site ended. */
  again?: boolean;
  /**
   * Only what the user chose and wrote, and the page's address: no versions, settings, last fill or anything else we did.
   * Firefox counts those as data too, which a report without the page doesn't ask to send.
   */
  bare?: boolean;
}

/** The page's copy, to show the user before anything is sent. None if the page can't be read. */
export async function previewFrames(deps: Pick<ReportDeps, "frames">, tabId: number): Promise<ReportedFrame[]> {
  return fittingFrames(await deps.frames(tabId).catch(() => []), MAX_REPORT);
}

/** The id the Worker gave a report. None from one that doesn't give any. */
function idIn(answer: string): string | undefined {
  try {
    const { id } = JSON.parse(answer) as { id?: unknown };
    return typeof id === "string" && /^[0-9a-f]{16}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Builds the report and sends it; gives its id. Throws if it didn't arrive. */
export async function sendReport(
  deps: ReportDeps,
  { tabId, problem, note, details, frames, bare, again }: ReportAsk,
): Promise<string | undefined> {
  // unlocking has nothing to do with the page the user is on: neither it nor its address goes
  const unlocking = problem === "unlock";
  const address = unlocking ? undefined : await deps.address(tabId);
  const [state, lastFill, events, sessions] = await Promise.all([
    bare ? undefined : deps.state(),
    bare || unlocking ? undefined : deps.lastFill(tabId, address).catch(() => undefined),
    bare || unlocking ? [] : deps.events(tabId, address).catch(() => []),
    // (when they ended says roughly when the user is at their computer: only where that's the point)
    bare || !(unlocking || problem === "other") ? [] : deps.sessions({ times: unlocking }).catch(() => []),
  ]);
  const said = cleanNote(note);
  const report: PageReport = {
    format: 1,
    problem,
    url: reportedAddress(address),
    ...(bare ? {} : details),
    ...state,
    frames: [],
    ...(frames && !unlocking ? {} : { withoutPage: true as const }),
    ...(said ? { note: said } : {}),
    ...(lastFill ? { lastFill } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(sessions.length > 0 ? { sessions } : {}),
    ...(again && !bare ? { again: true as const } : {}),
    askable: true,
  };
  if (frames && !unlocking) report.frames = fittingFrames(frames, MAX_REPORT - JSON.stringify(report).length);
  const { ok, status, answer } = await deps.post(REPORT_URL, JSON.stringify(report), AbortSignal.timeout(TIMEOUT_MS));
  if (!ok) throw new Error(`the report wasn't taken (${status})`);
  return idIn(answer);
}
