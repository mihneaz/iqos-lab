import { describe, expect, test, vi } from 'vitest';
import iluma from '../fixtures/iluma-m0001.json';
import type { Capture } from '../transport/capture';
import { ReplayTransport } from '../transport/replay';
import type { LogEntry } from '../transport/types';
import { READ_COMMANDS } from '../protocol/commands';
import { fromHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';
import { IqosSession } from './iqos';
import { scanLog } from './events';

let t = 0;
const at = () => new Date(1_800_000_000_000 + (t += 1000)).toISOString();
const entry = (e: Omit<LogEntry, 't' | 'at'>): LogEntry => ({ t, at: at(), ...e });
const bat = (hex: string) =>
  entry({ dir: 'rx', op: 'notify', uuid: CHAR.battery, bytes: fromHex(hex) });
const info = (message: string) => entry({ dir: '--', op: 'info', message });

describe('scanLog', () => {
  test('battery: first reading, then only changes', () => {
    const { events, battery, activity } = scanLog([
      info('connected: IQOS'),
      bat('0F 00 41 23 3E 0E 50'),
      bat('0F 00 41 23 3E 0E 50'),
      bat('07 00 42 23 3E 0E'),
    ]);
    expect(events.map((e) => e?.text ?? null)).toEqual([
      'Connected',
      'Battery 65% · holder 80%',
      null,
      'Holder out · Charger 65 → 66%',
    ]);
    expect(events[3]?.kind).toBe('holder');
    expect(battery.map((b) => b.charger)).toEqual([65, 65, 66]);
    expect(activity.holderConnected).toBe(false);
    expect(activity.lastChange).toBe('Holder out · Charger 65 → 66%');
  });

  test('stick events only for ILUMA ONE and flagged unverified', () => {
    const model = (m: string) =>
      entry({ dir: 'rx', op: 'read', uuid: CHAR.modelNumber, bytes: new TextEncoder().encode(m) });
    const st = (hex: string) =>
      entry({ dir: 'rx', op: 'notify', uuid: CHAR.status, bytes: fromHex(hex) });
    const one = scanLog([model('M0004'), st('03 00 00 00 02'), st('03 00 00 08 02')]);
    expect(one.events[2]).toMatchObject({ kind: 'stick', text: 'Stick in', unverified: true });
    expect(one.activity.stickInserted).toBe(true);
    const other = scanLog([model('M0001'), st('03 00 00 00 02'), st('03 00 00 08 02')]);
    expect(other.events[2]).toBeNull();
    expect(other.activity.stickInserted).toBeUndefined();
  });

  test('SCP: command, reply, error 2, timeout, disconnect', () => {
    const r5 = READ_COMMANDS.R5;
    const sent = r5.build();
    const reply = Uint8Array.from(r5.responseHeader.map((h) => h ?? 0));
    const err = Uint8Array.from([sent[0]!, sent[1]!, 0xa4, r5.register, 0x02, 0x00]);
    const { events } = scanLog([
      entry({ dir: 'tx', op: 'write', uuid: CHAR.scp, bytes: sent }),
      entry({ dir: 'rx', op: 'notify', uuid: CHAR.scp, bytes: reply }),
      entry({ dir: 'rx', op: 'notify', uuid: CHAR.scp, bytes: err }),
      info('R7: timeout after 3000 ms (no matching response)'),
      info('disconnected'),
      info('connection lasted 2 min 3 s · disconnected by user'),
    ]);
    expect(events.map((e) => e?.text ?? null)).toEqual([
      'Sent R5',
      'R5 OK',
      'Not supported',
      'No reply',
      null,
      'Disconnected by you',
    ]);
  });

  test('M0001 replay capture yields holder in/out events', async () => {
    vi.useFakeTimers();
    const tr = new ReplayTransport(iluma as Capture, { speed: 100 });
    const log: LogEntry[] = [];
    tr.onLog((e) => log.push(e));
    const s = new IqosSession(tr);
    await s.start();
    const done = tr.play();
    await vi.runAllTimersAsync();
    await done;
    vi.useRealTimers();
    const texts = scanLog(log)
      .events.filter((e) => e?.kind === 'holder' || e?.kind === 'battery')
      .map((e) => e!.text);
    expect(texts).toContain('Holder in');
    expect(texts).toContain('Holder 100%');
    expect(texts.join('|')).not.toMatch(/Holder 0/);
  });

  // Live M0001 log, 2026-12-12 18:46 (docs/captures/rawlog-20261212T184831Z-…, local):
  // holder out/in, then the charger was plugged the charger into USB at 100.68 s.
  test('M0001 live log: plug-in and battery telemetry are labelled', () => {
    const rows: [string, string][] = [
      [CHAR.modelNumber, '4D 30 30 30 31 00'],
      [CHAR.battery, '0F 00 26 17 D8 0D 64'],
      [CHAR.status, '5B 00 00 00 03 00 00 49 08'],
      [CHAR.battery, '0F 00 26 18 D8 0D 64'],
      [CHAR.battery, '0F 00 26 18 18 0F 64'],
      [CHAR.status, '5B 00 00 01 03 00 00 49 08'],
      [CHAR.battery, '0F 00 26 18 50 0E 64'],
      [CHAR.battery, '0F 00 26 18 50 0E 64'],
    ];
    const { events, activity } = scanLog(
      rows.map(([uuid, hex]) => entry({ dir: 'rx', op: 'notify', uuid, bytes: fromHex(hex) })),
    );
    expect(events.map((e) => e?.text ?? null)).toEqual([
      'Model M0001',
      'Battery 38% · holder 100%',
      null,
      'Temp 23 → 24 °C',
      'Voltage 3.54 → 3.86 V',
      'Charging',
      'Voltage 3.86 → 3.66 V',
      null,
    ]);
    expect(events[5]).toMatchObject({ kind: 'power', unverified: true });
    expect(activity.usbPowered).toBe(true);
    expect(activity.lastChange).toBe('Charging');
  });

  // Live M0001 log, 2026-12-12 18:54 (…185605Z-live-charger-unplug, local). Cleared after
  // connecting, so no model read: the model comes from the session. Cap opened and closed
  // while on USB, then the USB cable was pulled at 227.6 s.
  test('M0001 live log: unplug is labelled, model from the session', () => {
    const rows: [string, string][] = [
      [CHAR.battery, '07 00 2A 25 54 0F'],
      [CHAR.status, '03 00 00 01 30'],
      [CHAR.battery, '0F 00 2F 25 7C 0F 00'],
      [CHAR.status, '1B 00 00 01 00 00 00'],
      [CHAR.battery, '0F 00 2F 25 7C 0F 64'],
      [CHAR.status, '5B 00 00 01 03 00 00 49 08'],
      [CHAR.status, '5B 00 00 00 03 00 00 49 08'],
    ];
    const log = rows.map(([uuid, hex]) =>
      entry({ dir: 'rx', op: 'notify', uuid, bytes: fromHex(hex) }),
    );
    expect(scanLog(log).events[6]).toBeNull();
    const { events, activity } = scanLog(log, 'M0001');
    expect(events.map((e) => e?.text ?? null)).toEqual([
      'Battery 42% · holder out',
      'Charging',
      'Holder in · Charger 42 → 47%',
      null,
      'Holder 100%',
      null,
      'Unplugged',
    ]);
    expect(activity.usbPowered).toBe(false);
    expect(activity.lastChange).toBe('Unplugged');
  });

  // Live ILUMA ONE log, 2026-12-12 19:08 (…190937Z-live-one-plugin, local): plugged into USB
  // at 22.3 s. Status byte 3 went 02 → 01 (bit 0 set, bit 1 cleared); stick bit 3 stays clear.
  test('ILUMA ONE live log: plug-in is labelled', () => {
    const rows: [string, string][] = [
      [CHAR.modelNumber, '4D 30 30 30 34 00'],
      [CHAR.battery, '07 00 23 1C E3 0D'],
      [CHAR.status, '03 00 00 02 00'],
      [CHAR.battery, '07 00 23 1C 52 0E'],
      [CHAR.status, '03 00 00 01 00'],
    ];
    const { events, activity } = scanLog(
      rows.map(([uuid, hex]) => entry({ dir: 'rx', op: 'notify', uuid, bytes: fromHex(hex) })),
    );
    expect(events.map((e) => e?.text ?? null)).toEqual([
      'Model M0004',
      'Battery 35% · holder out',
      'No stick',
      'Voltage 3.56 → 3.67 V',
      'Charging',
    ]);
    expect(activity).toMatchObject({ usbPowered: true, stickInserted: false });
  });
});
