/**
 * Portable binary encoding, decoding, checksum, Base64, and streaming frame helpers.
 * Safe under strict TypeScript + noUncheckedIndexedAccess and free of Node/RN native globals.
 */

export function readUint8(buf: Uint8Array, offset: number): number {
  const value = buf[offset];
  if (value === undefined) {
    throw new RangeError(
      `Out-of-bounds uint8 read at offset ${offset} (length ${buf.length})`
    );
  }
  return value;
}

export function readUint16LE(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) {
    throw new RangeError(
      `Out-of-bounds uint16LE read at offset ${offset} (length ${buf.length})`
    );
  }
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint16(
    offset,
    true
  );
}

export function readInt16LE(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) {
    throw new RangeError(
      `Out-of-bounds int16LE read at offset ${offset} (length ${buf.length})`
    );
  }
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getInt16(
    offset,
    true
  );
}

export function readUint32LE(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > buf.length) {
    throw new RangeError(
      `Out-of-bounds uint32LE read at offset ${offset} (length ${buf.length})`
    );
  }
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(
    offset,
    true
  );
}

export function readUint16BE(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) {
    throw new RangeError(
      `Out-of-bounds uint16BE read at offset ${offset} (length ${buf.length})`
    );
  }
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint16(
    offset,
    false
  );
}

export function readInt16BE(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > buf.length) {
    throw new RangeError(
      `Out-of-bounds int16BE read at offset ${offset} (length ${buf.length})`
    );
  }
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getInt16(
    offset,
    false
  );
}

export function readInt32BE(buf: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > buf.length) {
    throw new RangeError(
      `Out-of-bounds int32BE read at offset ${offset} (length ${buf.length})`
    );
  }
  return new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getInt32(
    offset,
    false
  );
}

export function writeUint16LE(
  buf: Uint8Array,
  offset: number,
  value: number
): void {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setUint16(
    offset,
    value & 0xffff,
    true
  );
}

export function writeInt16LE(
  buf: Uint8Array,
  offset: number,
  value: number
): void {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setInt16(
    offset,
    value,
    true
  );
}

export function writeUint32LE(
  buf: Uint8Array,
  offset: number,
  value: number
): void {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setUint32(
    offset,
    value >>> 0,
    true
  );
}

export function writeUint16BE(
  buf: Uint8Array,
  offset: number,
  value: number
): void {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setUint16(
    offset,
    value & 0xffff,
    false
  );
}

export function writeInt16BE(
  buf: Uint8Array,
  offset: number,
  value: number
): void {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setInt16(
    offset,
    value,
    false
  );
}

export function writeInt32BE(
  buf: Uint8Array,
  offset: number,
  value: number
): void {
  new DataView(buf.buffer, buf.byteOffset, buf.byteLength).setInt32(
    offset,
    value | 0,
    false
  );
}

export function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Computes the 16-bit one's complement sum used by Ninebot (0x5A 0xA5) and
 * Xiaomi (0x55 0xAA) serial packets: (0xFFFF - (sum & 0xFFFF)) & 0xFFFF.
 */
export function computeComplementSum16(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    sum = (sum + readUint8(bytes, i)) & 0xffff;
  }
  return (0xffff - sum) & 0xffff;
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Pure-JS Base64 encoder that runs identically in Node, Hermes, JSC, and Web.
 */
export function toBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = readUint8(bytes, i);
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? readUint8(bytes, i + 1) : 0;
    const b2 = hasB2 ? readUint8(bytes, i + 2) : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f] ?? '';
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f] ?? '';
    out += hasB1 ? (BASE64_ALPHABET[(triplet >> 6) & 0x3f] ?? '') : '=';
    out += hasB2 ? (BASE64_ALPHABET[triplet & 0x3f] ?? '') : '=';
  }
  return out;
}

/**
 * Pure-JS Base64 decoder that runs identically in Node, Hermes, JSC, and Web.
 */
export function fromBase64(base64: string): Uint8Array {
  const cleaned = base64.replace(/[\r\n\s]/g, '');
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }
  if (cleaned.length % 4 !== 0) {
    throw new Error('Invalid Base64 string length');
  }
  let padding = 0;
  if (cleaned.endsWith('==')) {
    padding = 2;
  } else if (cleaned.endsWith('=')) {
    padding = 1;
  }
  const byteLength = (cleaned.length / 4) * 3 - padding;
  const out = new Uint8Array(byteLength);
  let outOffset = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(cleaned.charAt(i));
    const c1 = BASE64_ALPHABET.indexOf(cleaned.charAt(i + 1));
    const ch2 = cleaned.charAt(i + 2);
    const ch3 = cleaned.charAt(i + 3);
    const c2 = ch2 === '=' ? 0 : BASE64_ALPHABET.indexOf(ch2);
    const c3 = ch3 === '=' ? 0 : BASE64_ALPHABET.indexOf(ch3);

    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error('Invalid character in Base64 string');
    }

    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outOffset < byteLength) {
      out[outOffset++] = (triplet >> 16) & 0xff;
    }
    if (ch2 !== '=' && outOffset < byteLength) {
      out[outOffset++] = (triplet >> 8) & 0xff;
    }
    if (ch3 !== '=' && outOffset < byteLength) {
      out[outOffset++] = triplet & 0xff;
    }
  }
  return out;
}

export interface ChecksumStreamSpec<TFrame> {
  readonly header0: number;
  readonly header1: number;
  /** Minimum valid LEN field value (0 for Ninebot, 2 for Xiaomi). */
  readonly minLen: number;
  /** Total frame bytes for a given LEN byte. */
  totalFrameLength(lenByte: number): number;
  /** Parses an already checksum-verified frame slice. */
  parseFrame(frameBytes: Uint8Array): TFrame | null;
}

/**
 * Shared streaming frame decoder for Ninebot (0x5A 0xA5) and Xiaomi (0x55 0xAA)
 * packets arriving across arbitrary BLE notification chunk boundaries.
 */
export class ChecksumFrameStreamDecoder<TFrame> {
  private buffer: Uint8Array = new Uint8Array(0);
  private readonly maxBufferBytes: number;

  constructor(
    private readonly spec: ChecksumStreamSpec<TFrame>,
    maxBufferBytes = 4096
  ) {
    this.maxBufferBytes = maxBufferBytes;
  }

  get bufferedByteCount(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  push(chunk: Uint8Array): TFrame[] {
    if (chunk.length === 0) {
      return [];
    }
    this.buffer =
      this.buffer.length === 0 ? chunk.slice() : concatBytes(this.buffer, chunk);

    if (this.buffer.length > this.maxBufferBytes) {
      this.buffer = this.buffer.slice(this.buffer.length - this.maxBufferBytes);
    }

    const frames: TFrame[] = [];
    let cursor = 0;

    while (cursor + 3 <= this.buffer.length) {
      if (
        readUint8(this.buffer, cursor) !== this.spec.header0 ||
        readUint8(this.buffer, cursor + 1) !== this.spec.header1
      ) {
        cursor += 1;
        continue;
      }

      const lenByte = readUint8(this.buffer, cursor + 2);
      if (lenByte < this.spec.minLen) {
        cursor += 1;
        continue;
      }

      const totalLen = this.spec.totalFrameLength(lenByte);
      if (cursor + totalLen > this.buffer.length) {
        // Wait for remaining bytes in subsequent BLE notifications.
        break;
      }

      const frameSlice = this.buffer.subarray(cursor, cursor + totalLen);
      const expectedChecksum = readUint16LE(frameSlice, totalLen - 2);
      const computedChecksum = computeComplementSum16(
        frameSlice.subarray(2, totalLen - 2)
      );

      if (expectedChecksum !== computedChecksum) {
        // False sync header inside payload noise; slide forward 1 byte and resync.
        cursor += 1;
        continue;
      }

      const parsed = this.spec.parseFrame(frameSlice);
      if (parsed !== null) {
        frames.push(parsed);
      }
      cursor += totalLen;
    }

    if (cursor > 0) {
      this.buffer =
        cursor >= this.buffer.length
          ? new Uint8Array(0)
          : this.buffer.slice(cursor);
    }

    return frames;
  }
}
