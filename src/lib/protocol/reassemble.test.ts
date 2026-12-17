import { describe, expect, test } from 'vitest';
import {
  READ_COMMANDS,
  matchesHeader,
  parseDeviceClock,
  parseGroupFlag,
  parseLogEntry,
  parseLastSession,
  parseUsageCounters,
  parseUsageCountersDuo,
} from './commands';
import { parseFrame } from './frame';
import { fromHex } from './hex';
import { Reassembler } from './reassemble';

// Made-up values in the real reply layouts (valid CRCs), shaped like 2026-12-13 captures.
const ONE_COUNTERS = [
  '01 08 8E 21 39 30 00 00 39 30 00 A0 8C 00 C9 8F 01 00 0C 00',
  '00 00 00 00 00 00 00 00 00 2F',
];
const CHARGER_COUNTERS = '00 08 8A 21 A0 5B 00 00 00 B3 F1 00 00 00 00 00 00 00 D4';
const ONE_SESSION = [
  '01 08 8D 21 39 30 88 0E C0 26 19 1E 00 00 00 07 01 35 02 64',
  '00 08 64 64 00 00 00 00 00 17',
];

describe('Reassembler', () => {
  test('joins a two-part reply; CRC matches once the continuation byte is dropped', () => {
    const r = new Reassembler();
    expect(r.push(fromHex(ONE_COUNTERS[0]!))).toBeNull();
    const f = r.push(fromHex(ONE_COUNTERS[1]!))!;
    expect(f.length).toBe(29);
    const p = parseFrame(f);
    expect(p.multipart).toBe(false);
    expect(p.checksumOk).toBe(true);
  });

  test('passes single frames through', () => {
    const r = new Reassembler();
    const one = fromHex(CHARGER_COUNTERS);
    expect(r.push(one)).toEqual(one);
  });
});

describe('U1 usage counters', () => {
  test('frame is 00 C9 02 21 CD (register 0x86)', () => {
    expect(Array.from(READ_COMMANDS.U1.build())).toEqual([0x00, 0xc9, 0x02, 0x21, 0xcd]);
  });

  test('ILUMA ONE long format', () => {
    const r = new Reassembler();
    r.push(fromHex(ONE_COUNTERS[0]!));
    const f = r.push(fromHex(ONE_COUNTERS[1]!))!;
    expect(matchesHeader(READ_COMMANDS.U1, f)).toBe(true);
    const v = parseUsageCounters(f);
    expect(v).toMatchObject({ sticks: 12345, puffs: 102345, format: 'long' });
    expect(Math.round(v.heatCounts / 4 / 3600)).toBe(640);
  });

  test('ILUMA charger short format has no puffs', () => {
    const f = fromHex(CHARGER_COUNTERS);
    expect(parseFrame(f).checksumOk).toBe(true);
    expect(matchesHeader(READ_COMMANDS.U1, f)).toBe(true);
    const v = parseUsageCounters(f);
    expect(v).toMatchObject({ sticks: 23456, format: 'short' });
    expect(v.puffs).toBeUndefined();
    expect(Math.round(v.heatCounts / 4 / 3600)).toBe(1100);
  });

  test('does not match the last-session reply (register 0x85)', () => {
    const r = new Reassembler();
    r.push(fromHex(ONE_SESSION[0]!));
    const f = r.push(fromHex(ONE_SESSION[1]!))!;
    expect(parseFrame(f).checksumOk).toBe(true);
    expect(matchesHeader(READ_COMMANDS.U1, f)).toBe(false);
  });
});

describe('clock and last session', () => {
  test('C9 clock (register 0x04) is seconds since 2010-01-01', () => {
    const f = fromHex('00 08 84 01 B7 A9 E0 1F BC');
    expect(matchesHeader(READ_COMMANDS.CLK, f)).toBe(true);
    expect(new Date(parseDeviceClock(f).ms).toISOString()).toBe('2026-12-13T00:20:07.000Z');
  });

  test('last session, long (ONE) and short (charger) formats', () => {
    const r = new Reassembler();
    r.push(fromHex(ONE_SESSION[0]!));
    const one = r.push(fromHex(ONE_SESSION[1]!))!;
    expect(matchesHeader(READ_COMMANDS.U2, one)).toBe(true);
    const a = parseLastSession(one);
    expect(a.index).toBe(12345);
    expect(new Date(Date.UTC(2010, 0, 1) + a.deviceSeconds * 1000).toISOString()).toBe(
      '2026-01-01T12:00:00.000Z',
    );
    const short = fromHex('00 08 89 21 00 01 B0 18 19 1E 90 00 00 6D 01 F4 02 E2 84');
    expect(matchesHeader(READ_COMMANDS.U2, short)).toBe(true);
    expect(matchesHeader(READ_COMMANDS.U1, short)).toBe(false);
    const b = parseLastSession(short);
    expect([b.lengthS, b.ticks]).toEqual([365, 756]);
    // ONE after a test stick: 365 s, +752 counter units.
    const c = parseLastSession(
      fromHex(
        '01 08 8D 21 3A 30 82 03 D0 34 19 1E 00 00 00 6D 01 F0 02 64 08 64 64 00 00 00 00 00 03',
      ),
    );
    expect([c.lengthS, c.ticks]).toEqual([365, 752]);
    expect(new Date(Date.UTC(2010, 0, 1) + b.deviceSeconds * 1000).toISOString()).toBe(
      '2026-01-01T11:00:00.000Z',
    );
  });
});

describe('sub-id reads, real replies (2026-12-13 payload probes)', () => {
  test('event log entry, charger', () => {
    const f = fromHex('00 08 89 02 00 00 C5 79 E0 1F 02 00 00 14 7A 03 00 00 00');
    f[f.length - 1] = parseFrame(f).expectedChecksum;
    expect(matchesHeader(READ_COMMANDS.EV0, f)).toBe(true);
    expect(matchesHeader(READ_COMMANDS.EV1, f)).toBe(false);
    const v = parseLogEntry(f);
    expect(v.type).toBe(0x02);
    expect(new Date(Date.UTC(2010, 0, 1) + v.deviceSeconds * 1000).toISOString()).toBe(
      '2026-12-12T20:55:33.000Z',
    );
  });

  test('settings flag 0x89/04 on the ONE is 1', () => {
    const f = fromHex('00 08 85 22 04 01 00 00 00');
    f[f.length - 1] = parseFrame(f).expectedChecksum;
    expect(matchesHeader(READ_COMMANDS.G4, f)).toBe(true);
    expect(parseGroupFlag(f)).toEqual({ sub: 4, value: 1 });
  });

  test('stage-1 reply for 0x89/03 matches G3 with its real CRC', () => {
    const f = fromHex('00 08 85 22 03 00 00 00 FB');
    expect(parseFrame(f).checksumOk).toBe(true);
    expect(matchesHeader(READ_COMMANDS.G3, f)).toBe(true);
  });
});

describe('IQOS 3 DUO holder replies (2026-12-14)', () => {
  const hex = (s: string) => Uint8Array.from(s.split(' ').map((x) => parseInt(x, 16)));
  test('event 0 is 2088 s before the holder clock (type 13 after the flat battery was charged)', () => {
    const clk = parseDeviceClock(hex('00 08 84 01 D4 9C 19 1A 40'));
    const ev = parseLogEntry(hex('00 08 89 02 00 00 AC 94 19 1A 13 00 00 00 08 00 00 00 A7'));
    expect(ev.type).toBe(0x13);
    expect(clk.seconds - ev.deviceSeconds).toBe(2088);
  });
  test('event 2 and the last session predate any clock setting', () => {
    expect(
      parseLogEntry(hex('00 08 89 02 02 00 03 00 00 00 13 00 13 10 00 00 00 00 87')).deviceSeconds,
    ).toBe(3);
  });
});

describe('IQOS 3 DUO counters', () => {
  const hex = (s: string) => Uint8Array.from(s.split(' ').map((x) => parseInt(x, 16)));
  test('short heat: +1 stick, +69 time counts, puffs unchanged', () => {
    const a = parseUsageCountersDuo(hex('10 27 C9 01 00 40 7A 00 50 C3 00 00 00 00'));
    const b = parseUsageCountersDuo(hex('11 27 C9 01 45 40 7A 00 50 C3 00 00 00 00'));
    expect([a.sticks, b.sticks]).toEqual([10000, 10001]);
    expect(b.heatCounts - a.heatCounts).toBe(69);
    expect([a.puffs, b.puffs]).toEqual([50000, 50000]);
  });
});

describe('event log kinds', () => {
  const hex = (s: string) => Uint8Array.from(s.split(' ').map((x) => parseInt(x, 16)));
  test('type 02 = boot with firmware, 13 = power-up', () => {
    const boot = parseLogEntry(hex('00 08 89 02 01 00 4F A5 19 1A 02 00 00 14 0A 04 03 00 7B'));
    expect([boot.kind, boot.firmware, boot.reason]).toEqual(['boot', 'v10.4.3', 0x14]);
    const up = parseLogEntry(hex('00 08 89 02 00 00 52 A5 19 1A 13 00 13 10 00 00 00 00 DB'));
    expect([up.kind, up.firmware]).toEqual(['powerUp', undefined]);
  });
});
