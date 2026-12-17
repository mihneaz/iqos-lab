import { describe, expect, it } from 'vitest';
import { DEVICE_EPOCH_MS } from '../protocol/commands';
import { buildSnapshot, type ReadResult } from './snapshot';
import { deviceSnapshots, snapshotRows } from './rows';
import { loadSnapshots, saveSnapshot, snapshotsForCounterSerial } from './store';

const ok = (value: unknown, raw = [0x00, 0xc9]): ReadResult => ({
  ok: true,
  value,
  raw: Uint8Array.from(raw),
});
const dusn = (text: string, kind?: string) => ({ text, kind, platform: 0, product: 0 });
const at = new Date('2026-12-17T12:00:00Z');
const deviceNow = (at.getTime() - DEVICE_EPOCH_MS) / 1000;

describe('buildSnapshot', () => {
  it('two-piece ILUMA: counters keyed by the holder serial, clock-corrected last session', () => {
    const results = new Map<string, ReadResult>([
      ['S1', ok(dusn('0xCHARGER', 'ILUMA charger'))],
      ['R3', ok('CODE0')],
      ['R5', ok({ text: 'v1.2.3.4' })],
      ['S2', ok(dusn('0xHOLDER'))],
      // clock 120 s fast
      ['CLK', ok({ seconds: deviceNow + 120, ms: at.getTime() + 120_000 })],
      [
        'U1',
        ok({
          sticks: 100,
          heatCounts: 1000,
          usageSeconds: 440,
          format: 'short',
          raw: new Uint8Array(14),
        }),
      ],
      ['U2', ok({ index: 1, deviceSeconds: deviceNow - 3600 + 120, lengthS: 365, ticks: 800 })],
      ['R18', { ok: false, error: 'device error 2', code: 2, raw: Uint8Array.from([0xab]) }],
    ]);
    const s = buildSnapshot({
      at,
      transport: 'ble',
      model: 'M0001',
      results,
      bleBattery: { unit: 80, holder: null },
    });
    expect(s.unit).toEqual({
      serial: '0xCHARGER',
      kind: 'ILUMA charger',
      codentify: 'CODE0',
      firmware: 'v1.2.3.4',
    });
    expect(s.holder?.serial).toBe('0xHOLDER');
    expect(s.counters).toMatchObject({ serial: '0xHOLDER', sticks: 100, heatCounts: 1000 });
    expect(s.counters?.puffs).toBeUndefined();
    expect(s.clock?.offsetS).toBe(120);
    expect(s.lastSession?.at).toBe('2026-12-17T11:00:00.000Z');
    expect(s.battery).toEqual({ unit: 80 });
    expect(s.raw.R18).toEqual({ error: 'device error 2', code: 2, raw: 'AB' });
    expect(typeof s.raw.S1).toBe('string');
  });

  it('untested model: no decoded counters, raw kept', () => {
    const s = buildSnapshot({
      at,
      transport: 'usb',
      model: 'M0011',
      results: new Map([
        ['S1', ok(dusn('0xONE'))],
        ['U1', ok({ sticks: 1, heatCounts: 1, usageSeconds: 1, raw: new Uint8Array(14) }, [1, 2])],
      ]),
    });
    expect(s.counters).toBeNull();
    expect(s.raw.U1).toBe('01 02');
  });

  it('DUO: own layout, puffs marked unconfirmed, keyed by unit serial without a holder read', () => {
    const raw = new Uint8Array(14);
    raw[0] = 7; // sticks u16 @0
    raw[4] = 50; // time u32 @4
    raw[8] = 30; // puffs? u32 @8
    const s = buildSnapshot({
      at,
      transport: 'usb',
      model: 'DUO',
      results: new Map([
        ['S1', ok(dusn('0xDUO'))],
        ['U1', ok({ sticks: 0, heatCounts: 0, usageSeconds: 0, raw })],
        ['HP', ok({ percent: 55 })],
      ]),
    });
    expect(s.counters).toMatchObject({
      serial: '0xDUO',
      sticks: 7,
      heatCounts: 50,
      puffs: 30,
      puffsConfirmed: false,
    });
    expect(s.battery).toEqual({ holder: 55 });
  });
});

describe('store', () => {
  it('appends and filters by counter serial', () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const base = buildSnapshot({ at, transport: 'ble', model: null, results: new Map() });
    saveSnapshot(
      { ...base, counters: { serial: 'A', sticks: 1, heatCounts: 1, usageSeconds: 1 } },
      storage,
    );
    saveSnapshot(
      { ...base, counters: { serial: 'B', sticks: 2, heatCounts: 1, usageSeconds: 1 } },
      storage,
    );
    const all = loadSnapshots(storage);
    expect(all).toHaveLength(2);
    expect(snapshotsForCounterSerial(all, 'B')[0]?.counters?.sticks).toBe(2);
  });
});

describe('snapshotRows', () => {
  const snap = (at: string, sticks: number | null, serial = 'H', puffs?: number) => ({
    ...buildSnapshot({ at: new Date(at), transport: 'usb', model: null, results: new Map() }),
    unit: { serial: 'C' },
    counters:
      sticks === null ? null : { serial, sticks, puffs, heatCounts: 0, usageSeconds: sticks * 300 },
  });
  it('one row per snapshot, newest first, change since the previous one', () => {
    const rows = snapshotRows([
      snap('2026-12-17T09:00:00Z', 100, 'H', 1000),
      snap('2026-12-17T12:00:00Z', null),
      snap('2026-12-17T15:00:00Z', 104, 'H', 1030),
    ]);
    expect(rows.map((r) => [r.at.slice(11, 16), r.sticks, r.delta?.sticks])).toEqual([
      ['15:00', 104, 4],
      ['12:00', undefined, undefined],
      ['09:00', 100, undefined],
    ]);
    expect(rows[0]?.delta).toEqual({ sticks: 4, puffs: 30, usageSeconds: 1200 });
  });
  it('no change after a drop or across holders', () => {
    const rows = snapshotRows([
      snap('2026-12-17T09:00:00Z', 100, 'H1'),
      snap('2026-12-17T10:00:00Z', 5, 'H2'),
      snap('2026-12-17T11:00:00Z', 3, 'H2'),
    ]);
    expect(rows.map((r) => r.delta)).toEqual([undefined, undefined, undefined]);
  });
  it('picks a device by unit or counters serial', () => {
    const all = [
      snap('2026-12-17T09:00:00Z', 1, 'H'),
      { ...snap('2026-12-17T09:00:00Z', 1, 'X'), unit: { serial: 'Z' } },
    ];
    expect(deviceSnapshots(all, 'C', null)).toHaveLength(1);
    expect(deviceSnapshots(all, null, 'X')).toHaveLength(1);
  });
});
