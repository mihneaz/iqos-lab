/**
 * Checksums used by SCP frames (docs/PROTOCOL.md §3, 🔬 our hypothesis).
 * Plain bitwise implementations: no reflection, no xor-out.
 */

/** CRC-8/SMBUS: poly 0x07, init 0x00. */
export function crc8(bytes: ArrayLike<number>): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]! & 0xff;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/** CRC-16/OPENSAFETY-B: poly 0x755B, init 0x0000. Returns the 16-bit value. */
export function crc16(bytes: ArrayLike<number>): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= (bytes[i]! & 0xff) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x755b) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}
