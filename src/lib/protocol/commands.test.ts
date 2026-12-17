import { describe, expect, test } from 'vitest';
import {
  ALL_COMMANDS,
  READ_COMMANDS,
  LOG_MAX_ENTRIES,
  findCommandByBytes,
  logEntryRead,
  isErrorReply,
  matchesErrorReply,
  matchesHeader,
  parseTelemetry,
} from './commands';
import { buildFrame } from './frame';
import { fromHex, toHex } from './hex';

const DOCUMENTED: Record<string, string> = {
  S1: '00 C0 01 00 15',
  S2: '00 C9 01 00 15',
  R18: '00 C9 00 04 1C',
  R18D: '00 C0 00 04 1C',
  U1: '00 C9 02 21 CD',
  U2: '00 C9 01 21 F2',
  CLK: '00 C9 00 01 07',
  EV0: '00 C9 05 02 00 00 00 00 49',
  EV1: '00 C9 05 02 01 00 00 00 5F',
  EV2: '00 C9 05 02 02 00 00 00 65',
  DT: '00 C0 05 03 02 00 00 00 07',
  G1: '00 C9 05 22 01 00 00 00 3B',
  G2: '00 C9 05 22 02 00 00 00 01',
  G3: '00 C9 05 22 03 00 00 00 17',
  G4: '00 C9 05 22 04 00 00 00 75',
  G5: '00 C9 05 22 05 00 00 00 63',
  CV: '00 C9 07 04 02 00 00 00 7C',
  R3: '00 C0 00 03 09',
  R4: '00 C9 00 03 09',
  R5: '00 C0 00 00 00 00 00',
  R6: '00 C9 00 00 00 00 00',
  R7: '00 C0 00 21 E7',
  R8: '00 C9 10 02 01 01 75 D6',
  R9: '00 C0 10 02 00 04 38 EF',
  R10: '00 C0 02 23 C3',
  R11: '00 C9 00 23 E9',
  R12: '00 C9 07 04 04 00 00 00 08',
  R13: '00 D2 05 22 03 00 00 00 17',
  R14: '00 C9 00 25 FB',
  R15: '00 C9 07 24 02 00 00 00 18',
  R16: '00 C9 07 24 01 00 00 00 22',
  R17: '00 C9 07 24 04 00 00 00 6C',
  // Same bytes as okhsunrog's USB branch lists for these registers (docs/PRIOR_ART.md).
  BF: '00 C0 00 20 E0',
  BC: '00 C0 01 20 F5',
  HL: '00 C0 01 21 F2',
  HB: '00 C9 01 24 E9',
  // Read over USB on M0011 and ILUMA ONE (C0 0x181) and the Originals DUO holder (C9 0x90), 2026-12-14.
  OB: '00 C0 01 60 32',
  HP: '00 C9 00 24 FC',
};

test('catalogue holds exactly S1, S2, R3–R18, usage, log and settings reads, all reads', () => {
  expect(Object.keys(READ_COMMANDS).sort()).toEqual(Object.keys(DOCUMENTED).sort());
  expect(ALL_COMMANDS.every((c) => c.kind === 'read')).toBe(true);
});

test.each(Object.entries(DOCUMENTED))('%s builds %s', (id, hex) => {
  const cmd = READ_COMMANDS[id as keyof typeof READ_COMMANDS];
  expect(toHex(cmd.build())).toBe(hex);
  expect(findCommandByBytes(cmd.build())?.id).toBe(id);
});

// No real SCP responses captured yet (M2). These use synthetic frames shaped per PROTOCOL.md §4.
describe('response parsers (synthetic frames)', () => {
  const resp = (address: number, opcode: number, register: number, payload: number[]) =>
    buildFrame({ address, opcode, register, payload });

  test('R5 firmware', () => {
    const r = resp(0xc0, 0x88, 0x00, [0, 0, 1, 2, 3, 4]);
    expect(matchesHeader(READ_COMMANDS.R5, r)).toBe(true);
    expect(READ_COMMANDS.R5.parse(r).text).toBe('v1.2.3.4');
  });
  test('R7 voltage', () => {
    const r = resp(0xc0, 0x88, 0x21, [0x00, 0x3e, 0x0e]);
    expect(READ_COMMANDS.R7.parse(r).volts).toBeCloseTo(3.646);
  });
  test('R3 product number strips checksum', () => {
    const r = resp(0xc0, 0x88, 0x03, [...new TextEncoder().encode('ABC')]);
    expect(READ_COMMANDS.R3.parse(r)).toBe('ABC');
  });
  test('R17 on/off and header specificity', () => {
    const r = resp(0x08, 0x87, 0x24, [0x04, 0x01, 0, 0]);
    expect(matchesHeader(READ_COMMANDS.R17, r)).toBe(true);
    expect(matchesHeader(READ_COMMANDS.R16, r)).toBe(false);
    expect(READ_COMMANDS.R17.parse(r).on).toBe(true);
  });
  test('R8 telemetry blocks', () => {
    const block = (tag: number, value: number) => [0, 0, 0, 0, value & 0xff, value >> 8, 0, tag];
    const body = [0x01, 0x01, ...block(0x8e, 1234), ...block(0x17, 42)];
    const r = Uint8Array.from([0x00, 0xc9, 0x90, 2 + 16, ...body, 0, 0]);
    expect(parseTelemetry(r)).toMatchObject({ puffCount: 1234, daysUsed: 42 });
  });
  test('S1 serial: DUSN fields, known kind, header', () => {
    // Synthetic serial; platform/product 51/90 as seen on our ILUMA charger.
    const r = resp(0xc0, 0x89, 0x00, [51, 0, 90, 0, 4, 0, 0x78, 0x56, 0x34, 0x12, 5, 0, 0, 0]);
    expect(matchesHeader(READ_COMMANDS.S1, r)).toBe(true);
    expect(matchesHeader(READ_COMMANDS.S2, r)).toBe(false);
    const d = READ_COMMANDS.S1.parse(r);
    expect(d).toMatchObject({ platform: 51, product: 90, site: 4, number: 0x12345678 });
    expect(d.text).toBe('0x0033005a000412345678');
    expect(d.kind).toBe('ILUMA pocket charger');
    expect(Array.from(d.extra)).toEqual([5, 0, 0, 0]);
  });
  test('R7 matches either opcode seen on real devices', () => {
    expect(matchesHeader(READ_COMMANDS.R7, resp(0xc0, 0x84, 0x21, [0xfe, 5, 0, 0]))).toBe(true);
    expect(matchesHeader(READ_COMMANDS.R7, resp(0xc0, 0x88, 0x21, [3, 0x8f, 0x69]))).toBe(true);
  });
  test('R18 lock state', () => {
    const r = resp(0x08, 0x84, 0x04, [0, 0, 0, 0]);
    expect(READ_COMMANDS.R18.parse(r)).toEqual({ raw: 0, locked: false });
    const d = resp(0xc0, 0x84, 0x04, [2, 0xff, 0, 0]);
    expect(matchesHeader(READ_COMMANDS.R18D, d)).toBe(true);
    expect(matchesHeader(READ_COMMANDS.R18, d)).toBe(false);
    expect(READ_COMMANDS.R18D.parse(d)).toEqual({ raw: 2, locked: true });
  });
  test('error replies (opcode | 0x20) never match as success', () => {
    // Real frame shape from the ILUMA ONE: brightness read answered with A6 + code 2.
    const err = resp(0xc0, 0xa6, 0x23, [0x02, 0, 0, 0]);
    expect(toHex(err)).toBe('00 C0 A6 23 02 00 00 00 CF');
    expect(isErrorReply(err)).toBe(true);
    expect(matchesHeader(READ_COMMANDS.R10, err)).toBe(false);
    expect(matchesErrorReply(READ_COMMANDS.R10, err)).toBe(true);
    expect(matchesErrorReply(READ_COMMANDS.R11, err)).toBe(false); // R11 expects source 08
    expect(matchesErrorReply(READ_COMMANDS.R7, err)).toBe(false); // other register
  });
  test('R8 rejects missing marker', () => {
    expect(() => parseTelemetry(Uint8Array.from([0, 0xc9, 0x90, 0x0a, 0, 0, 0, 0]))).toThrow();
  });
});

describe('charger battery, holder link and holder cell (ILUMA charger sweep, 2026-12-13)', () => {
  const reply = (hex: string) => Uint8Array.from(hex.split(' ').map((x) => parseInt(x, 16)));
  test('BC: E8 01 47 1B = 71 %, 27 °C; with BF 0B 02 about 3.9 V', async () => {
    const { parseChargerBattery, estimateVolts } = await import('./commands');
    const v = parseChargerBattery(reply('00 C0 81 20 E8 01 47 1B 00'));
    expect([v.percent, v.tempC, v.voltageRaw]).toEqual([71, 27, 0x1e8]);
    expect(estimateVolts(v.voltageRaw, 0x020b)).toBeCloseTo(3.9, 1);
  });
  test('BC rejects the ILUMA ONE layout (byte 2 = FF)', async () => {
    const { parseChargerBattery } = await import('./commands');
    expect(() => parseChargerBattery(reply('00 C0 81 20 02 00 FF 07 00'))).toThrow();
  });
  test('HL: 00 83 = holder present, state 3; 00 30 = absent', async () => {
    const { parseHolderLink } = await import('./commands');
    expect(parseHolderLink(reply('00 C0 81 21 00 83 00 00 00')).present).toBe(true);
    expect(parseHolderLink(reply('00 C0 85 21 00 30 00 00 00')).present).toBe(false);
  });
  test('HB: 64 61 BB 00 = 100 %, health 97, capacity 187', async () => {
    const { parseHolderCell } = await import('./commands');
    const v = parseHolderCell(reply('00 08 81 24 64 61 BB 00 00'));
    expect([v.percent, v.health, v.capacity]).toEqual([100, 97, 187]);
  });
  test('BC header matches a real reply and not 0x80', () => {
    expect(matchesHeader(READ_COMMANDS.BC, [0x00, 0xc0, 0x81, 0x20, 0, 0, 0, 0, 0])).toBe(true);
    expect(matchesHeader(READ_COMMANDS.BC, [0x00, 0xc0, 0x80, 0x20, 0, 0, 0, 0, 0])).toBe(false);
  });
});

describe('battery reads checked over USB on 2026-12-14', () => {
  test('OB: ILUMA ONE C0 0x181 → 68 %, 31 °C', () => {
    const v = READ_COMMANDS.OB.parse(fromHex('00 C0 85 60 BD 00 44 1F F9'));
    expect(v.percent).toBe(68);
    expect(v.tempC).toBe(31);
  });
  test('HP: Originals DUO holder C9 0x90 → 100 %', () => {
    expect(READ_COMMANDS.HP.parse(fromHex('00 08 84 24 64 00 00 00 00')).percent).toBe(100);
  });
});

describe('whole event log reads', () => {
  test('index 0 on C9 is byte-identical to EV0; index 300 puts the high byte second', () => {
    expect(toHex(logEntryRead(0xc9, 0).build())).toBe(toHex(READ_COMMANDS.EV0.build()));
    const f = logEntryRead(0xc0, 300).build();
    expect(Array.from(f.subarray(4, 8))).toEqual([0x2c, 0x01, 0, 0]);
  });
  test('the guard recognises generated log reads as reads, nothing else', () => {
    expect(findCommandByBytes(logEntryRead(0xc9, 136).build())?.kind).toBe('read');
    const bad = Uint8Array.from(logEntryRead(0xc9, 1).build());
    bad[6] = 1; // non-zero third payload byte
    expect(findCommandByBytes(bad)).toBeUndefined();
    expect(() => logEntryRead(0xd2, 0)).toThrow();
    expect(() => logEntryRead(0xc9, LOG_MAX_ENTRIES)).toThrow();
  });
});
