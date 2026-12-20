// Today's field detection on a report's copies of a page, outside a browser (in happy-dom, as the
// unit tests run it). Run with a file of HTML documents as JSON, it prints what each field is taken
// for: that's how a fix is checked, from the copy of the project it was made in (workshop.ts).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Read } from "./report.ts";

export async function reader(): Promise<Read> {
  const extension = join(import.meta.dirname, "../../apps/extension");
  // the extension's own, which its tests run in
  const happyDom = createRequire(join(extension, "package.json")).resolve("happy-dom");
  const { Window } = await import(pathToFileURL(happyDom).href);
  const window = new Window({
    url: "https://report.example/",
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
    },
  });
  for (const name of Object.getOwnPropertyNames(window)) {
    if (/^(HTML\w*Element|Element|Node|Document|ShadowRoot|DOMParser|CSS)$/.test(name)) {
      Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
    }
  }
  Object.assign(globalThis, { window, document: window.document });
  const { readCopy } = await import(pathToFileURL(join(extension, "src/report/replay.ts")).href);
  return readCopy as Read;
}

if (import.meta.main) {
  const [file = ""] = process.argv.slice(2);
  const read = await reader();
  const pages = JSON.parse(readFileSync(file, "utf8")) as string[];
  console.log(JSON.stringify(pages.map((html) => [...read(html)])));
}
