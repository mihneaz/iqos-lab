import { describe, expect, test } from 'vitest';
import { READ_COMMANDS } from '../protocol/commands';
import { fromHex } from '../protocol/hex';
import {
  SegmentCollector,
  decodeHidReport,
  encodeHidReport,
  modelFromProductName,
  outputReportSize,
} from './webhid';

// Bytes from the 2026-12-14 USB test on the ILUMA charger (docs/USB.md).
const SENT = '04 C0 01 00 15';
const REPLY_HEX = '12 C0 89 00 33 00 5A 00 04 00 78 56 34 12 05 00 00 00 58';
const BLE_REPLY = fromHex('00 C0 89 00 33 00 5A 00 04 00 78 56 34 12 05 00 00 00 58');

describe('USB HID framing', () => {
  test('DUSN read encodes as len + frame without the leading 00, padded to 31', () => {
    const r = encodeHidReport(fromHex('00 C0 01 00 15'));
    expect(r.length).toBe(31);
    expect(Array.from(r.slice(0, 5))).toEqual(Array.from(fromHex(SENT)));
    expect(r.slice(5).every((b) => b === 0)).toBe(true);
  });
  test('every catalogue read fits in one report', () => {
    for (const c of Object.values(READ_COMMANDS))
      expect(() => encodeHidReport(c.build())).not.toThrow();
  });
  test('refuses multi-part frames', () => {
    expect(() => encodeHidReport(fromHex('01 C0 01 00 15'))).toThrow(/multi-part/);
  });
  test('reply decodes to the same bytes as the BLE notification', () => {
    const body = new Uint8Array(31);
    body.set(fromHex(REPLY_HEX));
    expect(Array.from(decodeHidReport(body)!)).toEqual(Array.from(BLE_REPLY));
  });
  test('empty or overlong length gives no frame', () => {
    expect(decodeHidReport(new Uint8Array(31))).toBeNull();
    expect(decodeHidReport(Uint8Array.from([40, 1, 2]))).toBeNull();
  });
  test('model from product string', () => {
    expect(modelFromProductName('THS 3.0 - IQOS 4.0I - M0001')).toBe('M0001');
    expect(modelFromProductName('IQOS ORIGINAL ONE')).toBeUndefined();
  });
});

describe('64-byte reports and 0x40 segments (ILUMA ONE models, docs/USB.md)', () => {
  test('report size from the descriptor: 63 × 8 bits', () => {
    const dev = {
      collections: [
        { outputReports: [{ reportId: 0x3f, items: [{ reportSize: 8, reportCount: 63 }] }] },
      ],
    } as unknown as HIDDevice;
    expect(outputReportSize(dev)).toBe(63);
    expect(outputReportSize({ collections: [] } as unknown as HIDDevice)).toBeUndefined();
  });
  test('history record frame fits a 63-byte report, not a 31-byte one', () => {
    const f = fromHex('00 C0 10 07 01 02 00 01 05 00 00 AA BB');
    expect(encodeHidReport(f, 63).length).toBe(63);
    expect(() => encodeHidReport(Uint8Array.from([0, ...new Array(40).fill(1)]))).toThrow(
      /too long/,
    );
  });
  test('segments join in order; first has bit 7, last has seq 0', () => {
    const c = new SegmentCollector();
    expect(c.push([3, 0x82, 0xc0, 0x90])).toBeNull();
    expect(c.push([3, 0x01, 0x05, 0x01])).toBeNull();
    expect(Array.from(c.push([2, 0x00, 0x02])!)).toEqual([0, 0xc0, 0x90, 0x05, 0x01, 0x02]);
  });
  test('a middle segment without its first is dropped', () => {
    expect(new SegmentCollector().push([3, 0x00, 1, 2])).toBeNull();
  });
});
