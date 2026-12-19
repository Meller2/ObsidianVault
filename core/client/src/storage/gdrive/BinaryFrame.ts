/**
 * Binary frame codec matching `core/rust/src/vault_sync/frame.rs`.
 *
 * Frame layout:
 * `[4-byte big-endian uint32 headerLen][UTF-8 JSON header bytes][concatenated raw ciphertext parts]`
 */

/**
 * Location of a binary part inside the payload tail after the JSON header.
 */
export type FramePartLocation = {
  /** Byte offset starting from the first byte after the JSON header. */
  offset: number;
  /** Length of the part in bytes. */
  size: number;
};

const textEncoder: TextEncoder = new TextEncoder();
const textDecoder: TextDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Encode a JSON header and ordered raw byte parts into a single binary frame.
 * @param header - JSON-serializable frame header
 * @param parts - Raw byte slices appended sequentially after the JSON header
 * @returns The encoded binary frame
 */
export function encodeBinaryFrame(header: Record<string, unknown>, parts: Uint8Array[]): Uint8Array {
  const headerBytes: Uint8Array = textEncoder.encode(JSON.stringify(header));
  let totalPartsLength: number = 0;
  for (const part of parts) {
    totalPartsLength += part.byteLength;
  }

  const frame: Uint8Array = new Uint8Array(4 + headerBytes.byteLength + totalPartsLength);
  const view: DataView = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, headerBytes.byteLength, false);
  frame.set(headerBytes, 4);

  let cursor: number = 4 + headerBytes.byteLength;
  for (const part of parts) {
    frame.set(part, cursor);
    cursor += part.byteLength;
  }

  return frame;
}

/**
 * Decode a binary frame into its parsed JSON header and trailing raw payload bytes.
 * @param frame - Raw encoded binary frame bytes
 * @returns Parsed header and payload view starting right after the header
 * @throws Error when the frame header length or JSON payload is malformed or truncated
 */
export function decodeBinaryFrame<T>(frame: Uint8Array): { header: T; data: Uint8Array } {
  if (frame.byteLength < 4) {
    throw new Error('Invalid binary frame: missing 4-byte header length');
  }

  const view: DataView = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const headerLength: number = view.getUint32(0, false);
  const headerEnd: number = 4 + headerLength;
  if (headerEnd > frame.byteLength) {
    throw new Error(`Invalid binary frame: header length ${headerLength} exceeds frame size ${frame.byteLength}`);
  }

  const headerBytes: Uint8Array = frame.subarray(4, headerEnd);
  const headerJson: string = textDecoder.decode(headerBytes);
  const header: T = JSON.parse(headerJson) as T;
  const data: Uint8Array = frame.subarray(headerEnd);

  return { header, data };
}

/**
 * Extract a bounds-checked byte slice for one frame part from the payload tail.
 * @param data - Payload tail returned by {@link decodeBinaryFrame}
 * @param part - Byte offset and size of the part relative to `data`
 * @returns A copied `Uint8Array` containing the part bytes
 * @throws Error when offset/size are negative or exceed the payload bounds
 */
export function extractFrameSlice(data: Uint8Array, part: FramePartLocation): Uint8Array {
  const offset: number = part.offset ?? 0;
  const size: number = part.size ?? 0;
  if (!Number.isInteger(offset) || !Number.isInteger(size) || offset < 0 || size < 0) {
    throw new Error(`Invalid frame part location: offset=${offset}, size=${size}`);
  }

  const end: number = offset + size;
  if (end > data.byteLength) {
    throw new Error(`Frame part out of bounds: offset=${offset}, size=${size}, dataLength=${data.byteLength}`);
  }

  return data.slice(offset, end);
}
