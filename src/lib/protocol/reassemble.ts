/**
 * Joins SCP replies that don't fit in one 20-byte notification (seen live 2026-12-13,
 * docs/PRIOR_ART.md "Our results"):
 *
 *   chunk 1   01 <addr> <hdr> <reg> <16 payload bytes>
 *   chunk 2   00 <rest of payload> <crc>
 *
 * The leading byte of a continuation chunk is not frame data (the CRC only matches without
 * it). The joined frame gets byte 0 = 00, so it parses and checksums like a single frame.
 *
 * Reply length comes from header bits 2-3 (payload class 0 / 4 / 14 / 24 bytes). Extended
 * frames (bit 4) aren't handled: they pass through unchanged.
 */
const PAYLOAD_CLASS = [0, 4, 14, 24] as const;

/** Total length of a classic (non-extended) frame with this header byte. */
export function classicFrameLength(header: number): number {
  return 4 + PAYLOAD_CLASS[(header >> 2) & 3]! + 1;
}

export class Reassembler {
  private buf: number[] | null = null;
  private want = 0;

  /** Feed one notification. Returns a complete frame, or null while waiting for more. */
  push(chunk: Uint8Array): Uint8Array | null {
    if (chunk[0] === 0x01 && chunk.length >= 4 && !(chunk[2]! & 0x10)) {
      this.buf = [0x00, ...Array.from(chunk.subarray(1))];
      this.want = classicFrameLength(chunk[2]!);
      return this.flushIfDone();
    }
    if (this.buf && chunk[0] === 0x00) {
      this.buf.push(...Array.from(chunk.subarray(1)));
      return this.flushIfDone();
    }
    this.buf = null;
    return chunk;
  }

  private flushIfDone(): Uint8Array | null {
    if (!this.buf || this.buf.length < this.want) return null;
    const out = Uint8Array.from(this.buf.slice(0, this.want));
    this.buf = null;
    return out;
  }

  reset() {
    this.buf = null;
  }
}
