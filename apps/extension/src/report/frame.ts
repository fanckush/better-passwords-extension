// What a report says of one frame. Runs in the frame (entrypoints/report-frame.ts), only when the
// user sends a report.

import { deepActiveElement } from "../autofill/shadow.ts";
import { frameOriginToFill } from "../url-policy.ts";
import { cleanCopy, reportedAddress } from "./clean.ts";
import { readCopy, readField, sameReading } from "./replay.ts";
import type { ReportedField, ReportedFrame } from "./types.ts";

export function reportFrame(view: Window = window): ReportedFrame {
  const doc = view.document;
  const focused = deepActiveElement(doc);
  const { html, controls, cut } = cleanCopy(doc, focused);
  const copied = readCopy(html);
  const fields = controls.map((el, i): ReportedField => {
    const reading = readField(el);
    const copy = copied.get(i + 1) ?? {};
    return {
      n: i + 1,
      ...reading,
      ...(el === focused ? { focused: true as const } : {}),
      ...(sameReading(reading, copy) ? {} : { copy }),
    };
  });
  return {
    url: reportedAddress(view.location.href),
    ...(view === view.top ? { top: true as const } : {}),
    width: view.innerWidth,
    height: view.innerHeight,
    ...(frameOriginToFill(view) ? {} : { inactive: true as const }),
    html,
    ...(cut ? { cut: true as const } : {}),
    fields,
  };
}
