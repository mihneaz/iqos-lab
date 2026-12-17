import { describe, expect, test } from 'vitest';
import { buildFrame, parseFrame } from './frame';
import { toHex } from './hex';

describe('buildFrame', () => {
  test('CRC-16 frames carry the checksum low byte first', () => {
    expect(
      toHex(buildFrame({ address: 0xc9, opcode: 0x10, register: 0x02, payload: [1, 1] })),
    ).toBe('00 C9 10 02 01 01 75 D6');
  });
  test('rejects out-of-range fields', () => {
    expect(() => buildFrame({ address: 0x100, opcode: 0, register: 0 })).toThrow(RangeError);
  });
});

describe('parseFrame', () => {
  test('splits fields and flags', () => {
    const f = parseFrame(
      buildFrame({ address: 0xc0, opcode: 0x46, register: 0x23, payload: [0x64, 0, 0, 0] }),
    );
    expect(f).toMatchObject({
      address: 0xc0,
      opcode: 0x46,
      register: 0x23,
      isWrite: true,
      isResponse: false,
    });
    expect(Array.from(f.payload)).toEqual([0x64, 0, 0, 0]);
  });
  test('response bit', () => {
    const f = parseFrame(buildFrame({ address: 0x08, opcode: 0x84, register: 0x25, payload: [1] }));
    expect(f.isResponse).toBe(true);
    expect(f.isWrite).toBe(false);
    expect(f.checksumOk).toBe(true);
  });
  test('detects corruption', () => {
    const b = buildFrame({ address: 0xc0, opcode: 0, register: 0x21 });
    b[3] = 0x22;
    expect(parseFrame(b).checksumOk).toBe(false);
  });
  test('too short', () => {
    expect(() => parseFrame([0, 0xc0, 0])).toThrow();
  });
});
