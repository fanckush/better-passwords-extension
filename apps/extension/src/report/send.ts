// Sends a report of the page ("Report this page" in the popup): asks each of the tab's frames for its
// part, and hands the whole to the site's Worker, which files it (docs/reports.md). Runs in the
// background, so it goes out even if the popup closes. Nothing is sent but on the user's click.

import type { ScriptPublicPath } from "wxt/utils/inject-script";
import { SITE_URL } from "../config.ts";
import { reportedAddress } from "./clean.ts";
import type { PageReport, Problem, ReportDetails, ReportedFrame } from "./types.ts";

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
  post(url: string, body: string, signal: AbortSignal): Promise<{ ok: boolean; status: number }>;
}

/** Builds the report and sends it. Throws if it didn't arrive. */
export async function sendReport(
  deps: ReportDeps,
  { tabId, problem, details }: { tabId: number; problem: Problem; details: ReportDetails },
): Promise<void> {
  const [address, frames, state] = await Promise.all([
    deps.address(tabId),
    deps.frames(tabId).catch(() => []),
    deps.state(),
  ]);
  const report: PageReport = { format: 1, problem, url: reportedAddress(address), ...details, ...state, frames: [] };
  report.frames = fittingFrames(frames, MAX_REPORT - JSON.stringify(report).length);
  const { ok, status } = await deps.post(REPORT_URL, JSON.stringify(report), AbortSignal.timeout(TIMEOUT_MS));
  if (!ok) throw new Error(`the report wasn't taken (${status})`);
}
