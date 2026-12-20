import decodeQR from "qr/decode.js";

/** The text of the QR code in a picture, or undefined without one that can be read. */
export function qrText(picture: { width: number; height: number; data: Uint8ClampedArray }): string | undefined {
  try {
    return decodeQR(picture);
  } catch {
    return undefined;
  }
}
