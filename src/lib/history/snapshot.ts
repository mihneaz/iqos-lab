/**
 * One snapshot = the result of one info read, kept so lifetime counters can be diffed over
 * time (the devices keep no per-stick history we can read). Raw reply bytes are kept for every
 * command, so models whose layouts we haven't decoded yet can be decoded later from history.
 *
 * Counters live on the C9 unit (holder, or a one-piece device's inner unit), so history for
 * counters is keyed by the C9 serial; the C0 serial identifies the charger / device itself.
 */
import {
  DEVICE_EPOCH_MS,
  parseUsageCountersDuo,
  type LastSession,
  type UsageCounters,
} from '../protocol/commands';
import type { Dusn } from '../protocol/dusn';
import { toHex } from '../protocol/hex';

export const SNAPSHOT_VERSION = 1;

/** U1 layout verified on these models (ILUMA charger, ILUMA ONE). */
export const COUNTER_MODELS = ['M0001', 'M0004'];
/** IQOS 3 DUO family: own U1 layout, puffs field unconfirmed. */
export const DUO_MODELS = ['DUO', 'IQOS 3.1'];
/** A device time within a year of the 2010 epoch was written before its clock was set. */
export const CLOCK_UNSET_S = 365 * 86400;

export interface UnitInfo {
  /** DUSN text (S1 / S2), the stable key. */
  serial: string;
  /** Our name for this platform/product pair, if known. */
  kind?: string;
  codentify?: string;
  firmware?: string;
}

export interface Snapshot {
  v: typeof SNAPSHOT_VERSION;
  /** Browser time of the read, ISO. */
  at: string;
  transport: 'ble' | 'usb';
  /** DIS model number or the model derived from the serial (M0004, M0001, DUO, …). */
  model: string | null;
  /** C0: the charger, or the one-piece device. */
  unit: UnitInfo | null;
  /** C9: the holder, or a one-piece device's inner unit. Null when not linked. */
  holder: UnitInfo | null;
  /** Device clock (C9 0x04) and how far it is ahead of the browser, in seconds. */
  clock: { seconds: number; offsetS: number } | null;
  /** Decoded lifetime counters (U1). Null if not read or the layout isn't decoded for the model. */
  counters: {
    /** Serial of the unit that holds the counters (holder, else unit). */
    serial: string | null;
    sticks: number;
    puffs?: number;
    /** False where the puffs field is a guess (IQOS 3 DUO). */
    puffsConfirmed?: boolean;
    heatCounts: number;
    usageSeconds: number;
  } | null;
  /** Last session record (U2), start corrected to browser time when the clock is known. */
  lastSession: {
    at: string | null;
    deviceSeconds: number;
    lengthS: number;
    ticks: number;
  } | null;
  /** Battery percent per unit, where read. */
  battery: { unit?: number; holder?: number } | null;
  /** Advertised Bluetooth name (BLE only). Added 2026-12-17, absent in older snapshots. */
  name?: string | null;
  /**
   * Bluetooth GATT state at the time of the read, for the snapshot view: DIS strings (never the
   * DIS serial) and the last battery / status / 15c32c40 values as hex. Added 2026-12-17.
   */
  gatt?: {
    model?: string;
    firmware?: string;
    manufacturer?: string;
    battery?: string;
    status?: string;
    unknown15c3?: string;
  } | null;
  /** Every command sent: its raw reply as hex, or the error. */
  raw: Record<string, string | { error: string; code?: number; raw?: string }>;
}

/** What one command produced during an info read. */
export type ReadResult =
  | { ok: true; value: unknown; raw: Uint8Array }
  | { ok: false; error: string; code?: number; raw?: Uint8Array };

export interface SnapshotInput {
  at: Date;
  transport: 'ble' | 'usb';
  model: string | null;
  results: Map<string, ReadResult>;
  /** BLE battery notification (USB fills battery from register reads instead). */
  bleBattery?: { unit?: number; holder?: number | null };
}

const value = <T>(r: Map<string, ReadResult>, id: string): T | undefined => {
  const x = r.get(id);
  return x?.ok ? (x.value as T) : undefined;
};

function unitInfo(
  r: Map<string, ReadResult>,
  serialId: string,
  codentifyId: string,
  firmwareId: string,
): UnitInfo | null {
  const dusn = value<Dusn>(r, serialId);
  if (!dusn) return null;
  const info: UnitInfo = { serial: dusn.text };
  if (dusn.kind) info.kind = dusn.kind;
  const codentify = value<string>(r, codentifyId);
  if (codentify) info.codentify = codentify;
  const fw = value<{ text: string }>(r, firmwareId);
  if (fw) info.firmware = fw.text;
  return info;
}

function counters(
  model: string | null,
  u1: UsageCounters | undefined,
): Omit<NonNullable<Snapshot['counters']>, 'serial'> | null {
  if (!u1 || !model) return null;
  const duo = DUO_MODELS.includes(model);
  if (!duo && !COUNTER_MODELS.includes(model)) return null;
  const c = duo ? parseUsageCountersDuo(u1.raw) : u1;
  return {
    sticks: c.sticks,
    ...(c.puffs !== undefined ? { puffs: c.puffs, puffsConfirmed: !duo } : {}),
    heatCounts: c.heatCounts,
    usageSeconds: c.usageSeconds,
  };
}

export function buildSnapshot(input: SnapshotInput): Snapshot {
  const { results: r, at, model } = input;
  const unit = unitInfo(r, 'S1', 'R3', 'R5');
  const holder = unitInfo(r, 'S2', 'R4', 'R6');

  const clk = value<{ seconds: number; ms: number }>(r, 'CLK');
  const clock = clk
    ? { seconds: clk.seconds, offsetS: Math.round((clk.ms - at.getTime()) / 1000) }
    : null;

  const c = counters(model, value<UsageCounters>(r, 'U1'));

  const u2 = value<LastSession>(r, 'U2');
  const lastSession = u2
    ? {
        at:
          u2.deviceSeconds < CLOCK_UNSET_S
            ? null
            : new Date(
                DEVICE_EPOCH_MS + u2.deviceSeconds * 1000 - (clock?.offsetS ?? 0) * 1000,
              ).toISOString(),
        deviceSeconds: u2.deviceSeconds,
        lengthS: u2.lengthS,
        ticks: u2.ticks,
      }
    : null;

  const pct = (id: string) => value<{ percent: number }>(r, id)?.percent;
  const battery: NonNullable<Snapshot['battery']> = {};
  const unitPct = input.bleBattery?.unit ?? pct('OB') ?? pct('BC');
  const holderPct = input.bleBattery?.holder ?? pct('HB') ?? pct('HP');
  if (unitPct !== undefined) battery.unit = unitPct;
  if (holderPct !== undefined && holderPct !== null) battery.holder = holderPct;

  const raw: Snapshot['raw'] = {};
  for (const [id, res] of r)
    raw[id] = res.ok
      ? toHex(res.raw)
      : {
          error: res.error,
          ...(res.code !== undefined ? { code: res.code } : {}),
          ...(res.raw ? { raw: toHex(res.raw) } : {}),
        };

  return {
    v: SNAPSHOT_VERSION,
    at: at.toISOString(),
    transport: input.transport,
    model,
    unit,
    holder,
    clock,
    counters: c ? { serial: holder?.serial ?? unit?.serial ?? null, ...c } : null,
    lastSession,
    battery: Object.keys(battery).length ? battery : null,
    raw,
  };
}
