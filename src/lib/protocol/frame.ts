/**
 * SCP frame layout (docs/PROTOCOL.md §3):
 *
 *   byte 0       0x00 single frame, 0x01 first part of a multi-part frame
 *   byte 1       address (C0 stick/device, C9 holder, D2 FlexPuff, …)
 *   byte 2       opcode (bit 7 = response, bit 6 = write, bit 4 = 16-bit checksum)
 *   byte 3       register
 *   bytes 4..    payload
 *   last 1 or 2  checksum over bytes 2 .. (end of payload)
 *
 * Checksum: CRC-8/SMBUS normally; CRC-16/OPENSAFETY-B when opcode & 0x10.
 * The CRC-16 is stored low byte first: the two documented telemetry constants only
 * match that way round (PROTOCOL.md §3 was corrected accordingly).
 */
import { crc16, crc8 } from './crc';

export const OPCODE_RESPONSE = 0x80;
export const OPCODE_WRITE = 0x40;
export const OPCODE_CRC16 = 0x10;

export interface FrameFields {
  address: number;
  opcode: number;
  register: number;
  payload?: ArrayLike<number>;
}

export interface ParsedFrame {
  raw: Uint8Array;
  multipart: boolean;
  address: number;
  opcode: number;
  register: number;
  payload: Uint8Array;
  isResponse: boolean;
  isWrite: boolean;
  checksumBits: 8 | 16;
  checksum: number;
  expectedChecksum: number;
  /** null for multi-part frames, whose checksum scheme is not understood (§5.6). */
  checksumOk: boolean | null;
}

export function usesCrc16(opcode: number): boolean {
  return (opcode & OPCODE_CRC16) !== 0;
}

export function frameChecksum(body: ArrayLike<number>, opcode: number): number {
  return usesCrc16(opcode) ? crc16(body) : crc8(body);
}

export function buildFrame({ address, opcode, register, payload = [] }: FrameFields): Uint8Array {
  for (const [name, v] of [
    ['address', address],
    ['opcode', opcode],
    ['register', register],
  ] as const) {
    if (!Number.isInteger(v) || v < 0 || v > 0xff)
      throw new RangeError(`${name} out of range: ${v}`);
  }
  const body = [opcode, register, ...Array.from(payload)];
  const sum = frameChecksum(body, opcode);
  const tail = usesCrc16(opcode) ? [sum & 0xff, sum >> 8] : [sum];
  return Uint8Array.from([0x00, address, ...body, ...tail]);
}

export function parseFrame(input: ArrayLike<number>): ParsedFrame {
  const raw = Uint8Array.from(input);
  const opcode = raw[2] ?? 0;
  const wide = usesCrc16(opcode);
  const sumLen = wide ? 2 : 1;
  if (raw.length < 4 + sumLen) throw new Error(`frame too short (${raw.length} bytes)`);
  const end = raw.length - sumLen;
  const body = raw.subarray(2, end);
  const checksum = wide ? raw[end]! | (raw[end + 1]! << 8) : raw[end]!;
  const expectedChecksum = frameChecksum(body, opcode);
  const multipart = raw[0] !== 0x00;
  return {
    raw,
    multipart,
    address: raw[1]!,
    opcode,
    register: raw[3] ?? 0,
    payload: raw.slice(4, Math.max(4, end)),
    isResponse: (opcode & OPCODE_RESPONSE) !== 0,
    isWrite: (opcode & OPCODE_RESPONSE) === 0 && (opcode & OPCODE_WRITE) !== 0,
    checksumBits: wide ? 16 : 8,
    checksum,
    expectedChecksum,
    checksumOk: multipart ? null : checksum === expectedChecksum,
  };
}
