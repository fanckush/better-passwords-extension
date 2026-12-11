// Native messaging framing: a 4-byte little-endian length, then that many bytes of UTF-8 JSON.

export function encodeFrame(message: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message));
  const frame = new Uint8Array(4 + body.length);
  new DataView(frame.buffer).setUint32(0, body.length, true);
  frame.set(body, 4);
  return frame;
}

/** Reads the first message off `stream`; undefined if it ends first. */
export async function readFrame(stream: ReadableStream<Uint8Array>): Promise<unknown> {
  const reader = stream.getReader();
  let buffer = new Uint8Array(0);
  for (;;) {
    if (buffer.length >= 4) {
      const length = new DataView(buffer.buffer, buffer.byteOffset, 4).getUint32(0, true);
      if (buffer.length >= 4 + length) {
        reader.releaseLock();
        return JSON.parse(new TextDecoder().decode(buffer.subarray(4, 4 + length)));
      }
    }
    const { done, value } = await reader.read();
    if (done) return undefined;
    const merged = new Uint8Array(buffer.length + value.length);
    merged.set(buffer);
    merged.set(value, buffer.length);
    buffer = merged;
  }
}
