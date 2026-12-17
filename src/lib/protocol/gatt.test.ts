import { describe, expect, test } from 'vitest';
import { decodeDisString, parseBattery, parseDeviceInfo, parseStatus, stickInserted } from './gatt';
import { fromHex } from './hex';
import { lookupModel } from './models';
import ilumaOne from '../fixtures/iluma-one-m0004.json';
import iluma from '../fixtures/iluma-m0001.json';
import type { Capture } from '../transport/capture';

const value = (cap: Capture, prefix: string) =>
  cap.devices[0]!.services.flatMap((s) => s.characteristics).find((c) => c.uuid.startsWith(prefix))!
    .value!;

describe('parseBattery (fixtures)', () => {
  test('ILUMA ONE, 6-byte frame: no holder byte', () => {
    const b = parseBattery(fromHex(value(ilumaOne as Capture, 'f8a54120')));
    expect(b).toMatchObject({ chargerPercent: 65, holderPercent: null, holderConnected: false });
    expect(b.hypothesis).toEqual({ temperatureC: 0x23, voltageMv: 3646 });
  });
  test('ILUMA charger, holder seated: 7-byte frame', () => {
    const b = parseBattery(fromHex('0F 00 35 1E 64 0E 64'));
    expect(b).toMatchObject({ chargerPercent: 53, holderPercent: 100, holderConnected: true });
    expect(b.hypothesis.voltageMv).toBe(3684);
  });
  test('ILUMA charger, holder removed: 6-byte frame', () => {
    const b = parseBattery(fromHex('07 00 35 1E 64 0E'));
    expect(b).toMatchObject({ holderPercent: null, holderConnected: false });
  });
  test('every captured battery notification parses', () => {
    const n = (iluma as Capture).devices[0]!.notifications!.filter((x) =>
      x.uuid.startsWith('f8a54120'),
    );
    expect(n.length).toBeGreaterThan(0);
    for (const x of n) expect(() => parseBattery(fromHex(x.hex))).not.toThrow();
  });
  test('too short', () => expect(() => parseBattery([1, 2])).toThrow());
});

describe('parseStatus', () => {
  test.each([
    ['03 00 00 02 00', 5, [0, 1]],
    ['5B 00 00 00 01 00 00 48 0E', 9, [0, 1, 3, 4, 6]],
    ['1B 00 00 00 00 00 00', 7, [0, 1, 3, 4]],
  ])('%s', (hex, len, bits) => {
    const s = parseStatus(fromHex(hex));
    expect(s.length).toBe(len);
    expect(s.byte0SetBits).toEqual(bits);
    expect(s.byte0Bits).toHaveLength(8);
  });
});

describe('Device Information', () => {
  test('strips trailing NULs', () => {
    expect(decodeDisString(fromHex('4D 30 30 30 34 00'))).toBe('M0004');
  });
  test('fixtures decode; serial is redacted and kept apart', () => {
    for (const [cap, model] of [
      [ilumaOne, 'M0004'],
      [iluma, 'M0001'],
    ] as const) {
      expect(value(cap as Capture, '00002a25')).toBe('REDACTED');
      const info = parseDeviceInfo({
        modelNumber: fromHex(value(cap as Capture, '00002a24')),
        manufacturerName: fromHex(value(cap as Capture, '00002a29')),
      });
      expect(info.modelNumber).toBe(model);
      expect(info.manufacturerName).toBe('Philip Morris Products S.A.');
      expect(info.sensitive.serialNumber).toBeUndefined();
    }
  });
});

describe('models', () => {
  test('known and unknown', () => {
    expect(lookupModel('M0004').name).toBe('IQOS ILUMA ONE');
    expect(lookupModel('M0001').name).toBe('IQOS ILUMA (charger)');
    expect(lookupModel('M0001').capabilities).toContain('holder');
    expect(lookupModel('M0004').capabilities).not.toContain('holder');
    expect(lookupModel('M0099')).toMatchObject({
      name: 'Unknown (M0099)',
      known: false,
      capabilities: [],
    });
    expect(lookupModel('M0004').capabilitiesUnverified).toBe(true);
  });
});

describe('stickInserted (ILUMA ONE, observed 2026-12-12)', () => {
  test.each([
    ['after heating, stick still in', '03 00 00 0A 00', true],
    ['stick pulled out (notify at 67.7 s)', '03 00 00 02 00', false],
  ])('%s: %s', (_what, hex, expected) => {
    expect(stickInserted('M0004', parseStatus(fromHex(hex)))).toBe(expected);
  });
  test('not decoded for other models', () => {
    expect(stickInserted('M0001', parseStatus(fromHex('03 00 00 0A 00')))).toBeNull();
  });
});
