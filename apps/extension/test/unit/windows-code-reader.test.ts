import { afterEach, describe, expect, it, vi } from "vitest";
import { CODE_READER_HOST } from "../../src/config.ts";
import { readWindowsCode } from "../../src/windows-code-reader.ts";

afterEach(() => vi.restoreAllMocks());

describe("reading Apple's code on Windows", () => {
  it("asks the reader, saying what it's for, and gives the six digits", async () => {
    const send = vi.fn(async () => ({ ok: true, code: "123456" }));
    expect(await readWindowsCode("Unlock it", send)).toEqual({ code: "123456" });
    expect(send).toHaveBeenCalledWith(CODE_READER_HOST, { type: "read-code", reason: "Unlock it" });
  });

  it("is quietly nothing without the reader, which most people don't add", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missing = async () => {
      throw new Error("Specified native messaging host not found.");
    };
    expect(await readWindowsCode("", missing)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("says why it couldn't tell the code, and whether Windows Hello had closed the popup by then", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = (error: string) => async () => ({ ok: false, error, message: "Words." });
    expect(await readWindowsCode("", failing("not-confirmed"))).toEqual({ asked: true });
    expect(warn).toHaveBeenLastCalledWith(expect.any(String), "not-confirmed: Words.");
    expect(await readWindowsCode("", failing("no-hello"))).toEqual({ asked: false });
  });

  it("takes nothing but six digits, and never logs what it got instead", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const code of ["12345", "1234567", "123 456", 123456, "<b>123456"]) {
      expect(await readWindowsCode("", async () => ({ ok: true, code }))).toEqual({ asked: false });
    }
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/\d{3}/);
  });
});
