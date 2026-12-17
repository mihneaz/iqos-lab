/**
 * Checks the checksum hypothesis (PROTOCOL.md §3) against every full command
 * constant in the §4 and §5 tables. Documented ⚠️ exceptions are listed separately
 * and asserted to MISMATCH, so a change in either direction is noticed.
 */
import { describe, expect, test } from 'vitest';
import { crc16, crc8 } from './crc';
import { buildFrame, parseFrame } from './frame';
import { fromHex, toHex } from './hex';

/** [id, what, documented bytes] */
const MATCHING: [string, string, string][] = [
  ['R3', 'product number, stick', '00 C0 00 03 09'],
  ['R4', 'product number, holder', '00 C9 00 03 09'],
  ['R5', 'firmware, stick', '00 C0 00 00 00 00 00'],
  ['R6', 'firmware, holder', '00 C9 00 00 00 00 00'],
  ['R7', 'battery voltage', '00 C0 00 21 E7'],
  ['R8', 'telemetry (CRC-16)', '00 C9 10 02 01 01 75 D6'],
  ['R9', 'timestamp (CRC-16)', '00 C0 10 02 00 04 38 EF'],
  ['R10', 'brightness', '00 C0 02 23 C3'],
  ['R11', 'vibration settings', '00 C9 00 23 E9'],
  ['R12', 'charge-start vibration', '00 C9 07 04 04 00 00 00 08'],
  ['R13', 'FlexPuff', '00 D2 05 22 03 00 00 00 17'],
  ['R14', 'FlexBattery', '00 C9 00 25 FB'],
  ['R15', 'pause mode', '00 C9 07 24 02 00 00 00 18'],
  ['R16', 'auto start', '00 C9 07 24 01 00 00 00 22'],
  ['R17', 'smart gesture (checksum predicted by us)', '00 C9 07 24 04 00 00 00 6C'],
  ['W1', 'brightness high, stick', '00 C0 46 23 64 00 00 00 4F'],
  ['W1', 'brightness high, holder', '00 C9 44 24 64 00 00 00 34'],
  ['W1', 'brightness low, stick', '00 C0 46 23 1E 00 00 00 E1'],
  ['W1', 'brightness low, holder', '00 C9 44 24 1E 00 00 00 9A'],
  ['W3', 'FlexPuff on', '00 D2 45 22 03 01 00 00 0A'],
  ['W4', 'FlexBattery performance', '00 C9 44 25 00 00 00 00 5B'],
  ['W4', 'FlexBattery eco', '00 C9 44 25 01 00 00 00 4D'],
  ['W5', 'pause mode on', '00 C9 47 24 02 01 00 00 05'],
  ['W5', 'pause mode off', '00 C9 47 24 02 00 00 00 6E'],
  ['W6', 'auto start on', '00 C9 47 24 01 01 00 00 3F'],
  ['W6', 'auto start off', '00 C9 47 24 01 00 00 00 54'],
  ['W8', 'lock, step 1', '00 C9 44 04 02 FF 00 00 5A'],
  ['W8/W9', 'register 04 read', '00 C9 00 04 1C'],
  ['W9', 'unlock, step 1', '00 C9 44 04 00 00 00 00 5D'],
  ['W10', 'find-my start', '00 C0 45 22 01 1E 00 00 C3'],
  ['W10', 'find-my stop', '00 C0 45 22 00 1E 00 00 D5'],
  ['§5.6', 'charge-start vibration commit', '00 C9 47 04 00 FF FF 00 DA'],
];

/** [id, what, documented bytes, checksum our CRC predicts] */
const EXPECTED_MISMATCH: [string, string, string, number][] = [
  [
    'W3',
    'FlexPuff off (same checksum as on: likely copy-paste)',
    '00 D2 45 22 03 00 00 00 0A',
    0x61,
  ],
  ['W7', 'Smart Gesture on', '00 C9 47 24 04 01 00 00 3C', 0x71],
  ['W7', 'Smart Gesture off', '00 C9 47 24 04 00 00 00 57', 0x1a],
  ['W8/W9', 'lock/unlock confirmation', '00 C0 01 00 F6', 0x15],
];

const fieldsOf = (bytes: Uint8Array) => {
  const f = parseFrame(bytes);
  return { address: f.address, opcode: f.opcode, register: f.register, payload: f.payload };
};

describe('CRC primitives', () => {
  test('crc8 is CRC-8/SMBUS (check value 0xF4)', () => {
    expect(crc8(new TextEncoder().encode('123456789'))).toBe(0xf4);
  });
  test('crc16 is CRC-16/OPENSAFETY-B (check value 0x20FE)', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x20fe);
  });
});

describe('documented constants that match our checksum', () => {
  test.each(MATCHING)('%s %s: %s', (_id, _what, hex) => {
    const bytes = fromHex(hex);
    expect(parseFrame(bytes).checksumOk).toBe(true);
    expect(toHex(buildFrame(fieldsOf(bytes)))).toBe(hex);
  });
});

describe('documented ⚠️ exceptions (expected mismatches)', () => {
  test.each(EXPECTED_MISMATCH)('%s %s: %s (we predict %i)', (_id, _what, hex, predicted) => {
    const f = parseFrame(fromHex(hex));
    expect(f.checksumOk).toBe(false);
    expect(f.expectedChecksum).toBe(predicted);
  });

  test('§5.6 multi-part frames (byte 0 = 01): checksum scheme unknown, reported as null', () => {
    // Synthetic: PROTOCOL.md documents only the 01 C9 4F 04 prefix of these 20-byte frames.
    const f = parseFrame(fromHex('01 C9 4F 04' + ' 00'.repeat(16)));
    expect(f.multipart).toBe(true);
    expect(f.checksumOk).toBeNull();
  });
});

test('tally', () => {
  // 32 matching + 4 ⚠️ exceptions + the multi-part family.
  expect(MATCHING.length).toBe(32);
  expect(EXPECTED_MISMATCH.length).toBe(4);
});
