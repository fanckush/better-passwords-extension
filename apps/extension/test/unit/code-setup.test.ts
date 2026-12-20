// Authenticator setups as sites give them: what's read, what's refused, and what's handed on.

import { parseOtp } from "@app/otp";
import encodeQR from "qr";
import { describe, expect, it } from "vitest";
import { qrText } from "../../src/codes/qr.ts";
import { copyableSetup, readPastedSetup, readSetup, sameSetup, withIssuer } from "../../src/codes/setup.ts";

const KEY = "JBSWY3DPEHPK3PXP";
const GITHUB = `otpauth://totp/GitHub:octo-work?secret=${KEY}&issuer=GitHub`;
const read = (uri: string) => {
  const setup = readSetup(uri);
  if (!setup) throw new Error(`not read: ${uri}`);
  return setup;
};

describe("a setup link", () => {
  it.each([
    [GITHUB, "GitHub", "octo-work"],
    [`otpauth://totp/Acme%20Corp%3Aann%40acme.example?secret=${KEY}`, "Acme Corp", "ann@acme.example"],
    [`otpauth://totp/ann?secret=${KEY}&issuer=Acme`, "Acme", "ann"],
    [`otpauth://totp/?secret=${KEY}`, "", ""],
    [`OTPAUTH://TOTP/X:y?secret=${KEY.toLowerCase()}`, "X", "y"],
    // not text as a link should have it
    [`otpauth://totp/100%:ann?secret=${KEY}`, "100%", "ann"],
  ])("%s", (uri, issuer, username) => {
    expect(read(uri)).toMatchObject({ issuer, username });
  });

  it.each([
    "https://example.com/get-our-app",
    `otpauth://hotp/X:y?secret=${KEY}&counter=1`,
    "otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8",
    "otpauth://totp/X:y",
    "otpauth://totp/X:y?secret=not-base32!",
    "otpauth://totp/X:y?secret=ABCD",
    `otpauth://totp/X:y?secret=${KEY}&digits=99`,
    `otpauth://totp/X:y?secret=${KEY}&period=-30`,
    `otpauth://totp/X:y?secret=${KEY}&issuer=${"x".repeat(3000)}`,
    "",
  ])("isn't %s", (text) => {
    expect(readSetup(text)).toBeUndefined();
  });

  it("names itself in one short line, whatever the page put in it", () => {
    const { issuer, username } = read(
      `otpauth://totp/x:${encodeURIComponent(`a\n\u202eb${"c".repeat(500)}`)}?secret=${KEY}&issuer=${encodeURIComponent("Good\u0000 Site")}`,
    );
    expect(issuer).toBe("Good Site");
    expect(username).toMatch(/^a bc{10,}$/);
    expect(username.length).toBeLessThanOrEqual(80);
  });
});

describe("what the user pastes", () => {
  it("is a link, or a key as sites show it", () => {
    for (const text of [GITHUB, ` ${KEY}\n`, "jbsw y3dp ehpk 3pxp", "JBSW-Y3DP-EHPK-3PXP"]) {
      expect(sameSetup(readPastedSetup(text)?.otp as never, read(GITHUB).otp), text).toBe(true);
    }
    for (const text of ["", "123456", "hello world", "my password 1", "https://example.com"]) {
      expect(readPastedSetup(text), text).toBeUndefined();
    }
  });
});

describe("what's handed on", () => {
  it("names the login's site to Apple Passwords, changing nothing else", () => {
    const uri = withIssuer(
      read(`otpauth://totp/Acme%20Corp:ann?secret=${KEY}&issuer=Acme%20Corp&algorithm=SHA256&digits=8&period=60`),
      "example.com",
    );
    expect(uri).toBe(
      `otpauth://totp/Acme%20Corp:ann?secret=${KEY}&algorithm=SHA256&digits=8&period=60&issuer=example.com`,
    );
    expect(parseOtp(uri)).toEqual(parseOtp(`otpauth://totp/a?secret=${KEY}&algorithm=SHA256&digits=8&period=60`));
    expect(withIssuer(read(`otpauth://totp/ann?secret=${KEY}`), "example.com")).toContain("&issuer=example.com");
  });

  it("copies the key alone, unless the codes need more than it", () => {
    expect(copyableSetup(read(GITHUB.replace(KEY, KEY.toLowerCase())))).toBe(KEY);
    const long = `${GITHUB}&digits=8`;
    expect(copyableSetup(read(long))).toBe(long);
  });

  it("is the same setup only with the same codes", () => {
    const a = read(GITHUB).otp;
    expect(sameSetup(a, read(`otpauth://totp/other?secret=${KEY}==`).otp)).toBe(true);
    expect(sameSetup(a, read(`${GITHUB}&digits=8`).otp)).toBe(false);
    expect(sameSetup(a, read(GITHUB.replace(KEY, "GEZDGNBVGY3TQOJQ")).otp)).toBe(false);
  });
});

describe("a QR code's picture", () => {
  /** The picture of a QR code, `scale` pixels a square; `at`: how far into a larger picture it is. */
  function picture(text: string, scale: number, { inverted = false, at = 0 } = {}) {
    const squares = encodeQR(text, "raw");
    const size = (squares.length + 8) * scale + 2 * at;
    const data = new Uint8ClampedArray(size * size * 4).fill(inverted ? 0 : 255);
    for (const [y, row] of squares.entries()) {
      for (const [x, dark] of row.entries()) {
        for (let dy = 0; dark && dy < scale; dy++) {
          const start = ((y + 4) * scale + at + dy) * size + (x + 4) * scale + at;
          data.fill(inverted ? 255 : 0, start * 4, (start + scale) * 4);
        }
      }
    }
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { width: size, height: size, data };
  }

  it("is read at any size, light on dark too, and inside a picture of the whole page", () => {
    for (const scale of [2, 4, 9]) {
      expect(qrText(picture(GITHUB, scale))).toBe(GITHUB);
      expect(qrText(picture(GITHUB, scale, { inverted: true }))).toBe(GITHUB);
    }
    expect(qrText(picture(GITHUB, 6, { at: 500 }))).toBe(GITHUB);
  });

  it("gives nothing without one", () => {
    expect(qrText({ width: 100, height: 100, data: new Uint8ClampedArray(40_000).fill(255) })).toBeUndefined();
  });
});
