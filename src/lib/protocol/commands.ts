/**
 * Catalogue of SCP commands. READ commands only (docs/PROTOCOL.md §4, R3–R17, plus S1/S2/R18). Frames are built from fields; the CRC-8 is confirmed
 * by real device replies.
 */
import type { Capability } from './models';
import { buildFrame } from './frame';
import { decodeDisString } from './gatt';
import { parseDusn } from './dusn';

export type CommandKind = 'read' | 'write';
/** 'device' = answered correctly on our own ILUMA devices (2026-12-12). */
export type Confidence = 'device' | 'both' | 'r-tested' | 'r-only' | 'ours' | 'suspect';

export interface Command<T = unknown> {
  id: string;
  name: string;
  kind: CommandKind;
  address: number;
  opcode: number;
  register: number;
  payload: readonly number[];
  /** Capability the model needs; undefined = all models. */
  requires?: Capability;
  confidence: Confidence;
  /** Response prefix; null = any byte. */
  responseHeader: readonly (number | null)[];
  /** Extra check on a reply whose prefix matched (e.g. register low bits in byte 2). */
  accept?: (frame: ArrayLike<number>) => boolean;
  build(): Uint8Array;
  parse(response: Uint8Array): T;
}

const u16le = (b: Uint8Array, i: number) => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const need = (b: Uint8Array, n: number, id: string) => {
  if (b.length < n) throw new Error(`${id}: response too short (${b.length} < ${n})`);
};

function read<T>(
  def: Omit<Command<T>, 'kind' | 'build' | 'payload'> & { payload?: number[] },
): Command<T> {
  const payload = def.payload ?? [];
  return {
    ...def,
    kind: 'read',
    payload,
    build: () =>
      buildFrame({ address: def.address, opcode: def.opcode, register: def.register, payload }),
  };
}

/** ASCII between the 4-byte header and the trailing checksum. */
const ascii = (b: Uint8Array) => decodeDisString(b.subarray(4, Math.max(4, b.length - 1)));

const firmware = (id: string) => (b: Uint8Array) => {
  need(b, 10, id);
  const [major, minor, patch, build] = [b[6]!, b[7]!, b[8]!, b[9]!];
  return { major, minor, patch, build, text: `v${major}.${minor}.${patch}.${build}` };
};

const onOff = (id: string, index: number) => (b: Uint8Array) => {
  need(b, index + 1, id);
  return { on: b[index] === 1, raw: b[index]! };
};

export interface TelemetryBlock {
  tag: number;
  value: number;
  raw: Uint8Array;
}

export interface Telemetry {
  blocks: TelemetryBlock[];
  puffCount?: number;
  daysUsed?: number;
}

export function parseTelemetry(b: Uint8Array): Telemetry {
  need(b, 6, 'R8');
  if (b[4] !== 0x01 || b[5] !== 0x01) throw new Error('R8: missing 01 01 marker');
  const count = Math.floor(((b[3] ?? 0) - 2) / 8);
  const blocks: TelemetryBlock[] = [];
  for (let i = 0; i < count; i++) {
    const start = 6 + i * 8;
    const raw = b.slice(start, start + 8);
    if (raw.length < 8) break;
    blocks.push({ tag: raw[7]!, value: u16le(raw, 4), raw });
  }
  return {
    blocks,
    puffCount: blocks.find((x) => x.tag === 0x8e)?.value,
    daysUsed: blocks.find((x) => x.tag === 0x17)?.value,
  };
}

/**
 * Seconds per count of the session-time counter, from stopwatch sessions: ILUMA charger 768
 * counts for 337 s (button press to end-of-session vibration, 2026-12-14) and 782 for ~334 s
 * (2026-12-13); IQOS 3 DUO 69 for ~30 s. ILUMA ONE gave ~0.37 (rough times). Approximate.
 */
export const HEAT_COUNT_S = 0.44;

export interface UsageCounters {
  sticks: number;
  /** Only in the 24-byte format (ILUMA ONE); absent on the ILUMA charger's 14-byte format. */
  puffs?: number;
  /** Lifetime session-time counter, raw counts. */
  heatCounts: number;
  /** heatCounts × HEAT_COUNT_S. */
  usageSeconds: number;
  format: 'long' | 'short';
  raw: Uint8Array;
}

/**
 * Holder register 0x86, lifetime totals (docs/PRIOR_ART.md). Two layouts seen on our devices:
 * 24 bytes (ILUMA ONE, header 8E): sticks u32 @0 (low half repeated @4), time u32 @6, puffs u32 @10.
 * Sticks count heating starts, aborted ones included (docs/PRIOR_ART.md, wider sweep).
 * 14 bytes (ILUMA charger, header 8A): sticks u32 @0, time u32 @4, no puffs.
 */
export function parseUsageCounters(b: Uint8Array): UsageCounters {
  const p = b.subarray(4, b.length - 1);
  const u32 = (i: number) => (u16le(p, i) | (u16le(p, i + 2) << 16)) >>> 0;
  if (p.length >= 24)
    return {
      sticks: u32(0),
      heatCounts: u32(6),
      usageSeconds: u32(6) * HEAT_COUNT_S,
      puffs: u32(10),
      format: 'long',
      raw: p.slice(),
    };
  if (p.length >= 14)
    return {
      sticks: u32(0),
      heatCounts: u32(4),
      usageSeconds: u32(4) * HEAT_COUNT_S,
      format: 'short',
      raw: p.slice(),
    };
  throw new Error(`U1: unexpected payload length ${p.length}`);
}

/**
 * IQOS 3 DUO holder (model "DUO" / "IQOS 3.1"), same register, 14-byte reply, different layout
 * (2026-12-14): sticks u16 @0 (+1 after a short heat), time counter u32 @4 (+69 for ~30 s), u32 @8
 * unchanged with no puffs taken, so probably puffs (unconfirmed).
 */
export function parseUsageCountersDuo(raw: Uint8Array): UsageCounters {
  const p = raw;
  if (p.length < 12) throw new Error(`U1 (DUO): unexpected payload length ${p.length}`);
  const u32 = (i: number) => (u16le(p, i) | (u16le(p, i + 2) << 16)) >>> 0;
  return {
    sticks: u16le(p, 0),
    heatCounts: u32(4),
    usageSeconds: u32(4) * HEAT_COUNT_S,
    puffs: u32(8),
    format: 'short',
    raw: p.slice(),
  };
}

/** Device clocks count seconds since this instant (register 0x03 reads 2010-01-01). */
export const DEVICE_EPOCH_MS = Date.UTC(2010, 0, 1);

/** Holder register 0x04: u32 seconds since 2010-01-01 UTC. Not synced: drifts per device. */
export function parseDeviceClock(b: Uint8Array): { seconds: number; ms: number } {
  const p = b.subarray(4, b.length - 1);
  if (p.length < 4) throw new Error(`CLK: unexpected payload length ${p.length}`);
  const seconds = (u16le(p, 0) | (u16le(p, 2) << 16)) >>> 0;
  return { seconds, ms: DEVICE_EPOCH_MS + seconds * 1000 };
}

export interface LastSession {
  /** u16 @0: equals the lifetime stick count on the ONE (meaning on the charger unknown). */
  index: number;
  /** Start of the last session (heating start), in the device's own clock. */
  deviceSeconds: number;
  /**
   * Heating length of the last session in seconds: u16 two bytes after the timestamp + 5
   * (ONE @11, charger @9). Both our 6-minute test sticks read 365. iqos-monitor (MIT) has the
   * same field on the ILUMA i ONE. Candidate.
   */
  lengthS: number;
  /** That session's increase of the lifetime time counter (verified on ONE and charger). */
  ticks: number;
  raw: Uint8Array;
}

/**
 * Holder register 0x85, last-session record (docs/REGISTERS.md). Timestamp position depends
 * on the format: u32 @4 in the 24-byte record (ILUMA ONE), u32 @2 in the 14-byte one (charger).
 */
export function parseLastSession(b: Uint8Array): LastSession {
  const p = b.subarray(4, b.length - 1);
  const at = p.length >= 24 ? 4 : p.length >= 14 ? 2 : -1;
  if (at < 0) throw new Error(`U2: unexpected payload length ${p.length}`);
  const deviceSeconds = (u16le(p, at) | (u16le(p, at + 2) << 16)) >>> 0;
  return {
    index: u16le(p, 0),
    deviceSeconds,
    lengthS: u16le(p, at + 7),
    ticks: u16le(p, at + 9),
    raw: p.slice(),
  };
}

const C0 = 0xc0;
/**
 * A "sub-id read": 10-bit register, 4-byte payload <sub> 00 00 00, header class 1
 * (docs/PROTOCOL.md, Register addressing). Write bit clear. Only sub-ids already read on our
 * own devices are used (docs/REGISTERS.md).
 */
function subRead<T>(def: {
  id: string;
  name: string;
  address: number;
  reg: number;
  sub: number;
  /** Most replies echo the sub-id in payload byte 0; 0x0D doesn't. */
  echoesSub?: boolean;
  parse: (b: Uint8Array) => T;
}): Command<T> {
  const src = def.address === C9 ? 0x08 : def.address;
  const lo = def.reg & 3;
  return read({
    id: def.id,
    name: def.name,
    address: def.address,
    opcode: lo | 0x04,
    register: (def.reg >> 2) & 0xff,
    // Sub-ids above 255 (long event logs) go little-endian in the first two payload bytes.
    payload: [def.sub & 0xff, (def.sub >> 8) & 0xff, 0, 0],
    confidence: 'device',
    responseHeader: [
      0x00,
      src,
      null,
      (def.reg >> 2) & 0xff,
      ...(def.echoesSub === false ? [] : [def.sub & 0xff]),
    ],
    accept: (f) => ((f[2] ?? 0) & 0x83) === (0x80 | lo),
    parse: def.parse,
  });
}

const payloadOf = (b: Uint8Array) => b.subarray(4, b.length - 1);
const u32le = (p: Uint8Array, i: number) => (u16le(p, i) | (u16le(p, i + 2) << 16)) >>> 0;

export interface LogEntry {
  index: number;
  deviceSeconds: number;
  /** Byte 6. 02 = boot record, 13 = power-up after a flat battery (docs/REGISTERS.md). */
  type: number;
  kind: 'boot' | 'powerUp' | 'unknown';
  /** Boot records: the firmware that booted (bytes 10-12 = major.minor.patch, as in R5/R6). */
  firmware?: string;
  /** Boot records: byte 9, 0x14 on nearly every entry (reset reason?). */
  reason?: number;
  raw: Uint8Array;
}
export function parseLogEntry(b: Uint8Array): LogEntry {
  const p = payloadOf(b);
  if (p.length < 7) throw new Error(`log entry: payload too short (${p.length})`);
  const type = p[6]!;
  const e: LogEntry = {
    index: p[0]!,
    deviceSeconds: u32le(p, 2),
    type,
    kind: type === 0x02 ? 'boot' : type === 0x13 ? 'powerUp' : 'unknown',
    raw: p.slice(),
  };
  if (e.kind === 'boot' && p.length >= 13) {
    e.reason = p[9]!;
    e.firmware = `v${p[10]}.${p[11]}.${p[12]}`;
  }
  return e;
}

export interface GroupFlag {
  sub: number;
  value: number;
}
export function parseGroupFlag(b: Uint8Array): GroupFlag {
  const p = payloadOf(b);
  if (p.length < 2) throw new Error(`settings flag: payload too short (${p.length})`);
  return { sub: p[0]!, value: p[1]! };
}

const C9 = 0xc9;

const D2 = 0xd2;

/**
 * Charger battery, C0 register 0x81 (docs/PRIOR_ART.md, okhsunrog's USB branch; matches our
 * ILUMA charger charge test and the DUO's GATT battery bytes 2-3): u16 raw voltage, charge %,
 * temperature °C. The ILUMA ONE answers 0x81 with a different layout (byte 2 = FF).
 */
export interface ChargerBattery {
  voltageRaw: number;
  percent: number;
  tempC: number;
  raw: Uint8Array;
}
export function parseChargerBattery(b: Uint8Array): ChargerBattery {
  const p = payloadOf(b);
  if (p.length < 4) throw new Error(`BC: payload too short (${p.length})`);
  if (p[2]! > 100) throw new Error(`BC: not a battery layout (byte 2 = ${p[2]})`);
  return { voltageRaw: u16le(p, 0), percent: p[2]!, tempC: p[3]!, raw: p.slice() };
}
/** Volts from 0x81's raw value and 0x80's factor: (factor + 1) × raw / 65536. An estimate. */
export const estimateVolts = (raw: number, factor: number) =>
  raw && factor ? ((factor + 1) * raw) / 65536 : undefined;

/**
 * Charger status, C0 register 0x85: payload byte 1 bits 4-5 = holder link (0 = holder there,
 * 3 = not there), bits 0-3 = a holder state (3 doesn't mean full). Same source as above.
 */
export interface HolderLink {
  link: number;
  present: boolean | null;
  state: number;
  raw: Uint8Array;
}
export function parseHolderLink(b: Uint8Array): HolderLink {
  const p = payloadOf(b);
  if (p.length < 2) throw new Error(`HL: payload too short (${p.length})`);
  const link = (p[1]! >> 4) & 3;
  return {
    link,
    present: link === 0 ? true : link === 3 ? false : null,
    state: p[1]! & 15,
    raw: p.slice(),
  };
}

/** Holder cell, C9 register 0x91: holder %, a health byte, u16 capacity (units unknown). */
export interface HolderCell {
  percent: number;
  health: number;
  capacity: number;
  raw: Uint8Array;
}
export function parseHolderCell(b: Uint8Array): HolderCell {
  const p = payloadOf(b);
  if (p.length < 4) throw new Error(`HB: payload too short (${p.length})`);
  if (p[0]! > 100) throw new Error(`HB: not a battery layout (byte 0 = ${p[0]})`);
  return { percent: p[0]!, health: p[1]!, capacity: u16le(p, 2), raw: p.slice() };
}

/**
 * One-piece battery, C0 register 0x181 (prior art: ILUMA i ONE). Ours: M0011 `5E 00 5F 1E`,
 * ILUMA ONE `BD 00 44 1F` (2026-12-14). Byte 2 = % (68 matched the ONE's LEDs), byte 3 = °C.
 * The u16 at 0 is not the 2 mV voltage prior art describes; meaning unknown.
 */
export interface OnePieceBattery {
  percent: number;
  tempC: number;
  unknown: number;
  raw: Uint8Array;
}
export function parseOnePieceBattery(b: Uint8Array): OnePieceBattery {
  const p = payloadOf(b);
  if (p.length < 4) throw new Error(`OB: payload too short (${p.length})`);
  if (p[2]! > 100) throw new Error(`OB: not a battery layout (byte 2 = ${p[2]})`);
  return { percent: p[2]!, tempC: p[3]!, unknown: u16le(p, 0), raw: p.slice() };
}

/** Holder battery %, C9 register 0x90 on the IQOS 3 DUO (Originals holder read 64 = 100 %). */
export function parseHolderPercent(b: Uint8Array): { percent: number; raw: Uint8Array } {
  const p = payloadOf(b);
  if (p.length < 1) throw new Error(`HP: payload too short (${p.length})`);
  if (p[0]! > 100) throw new Error(`HP: not a battery % (byte 0 = ${p[0]})`);
  return { percent: p[0]!, raw: p.slice() };
}

/**
 * Lock register 0x10: payload byte 0 = 00 unlocked, 02 locked (iqos-monitor captured
 * `02 FF 00 00` while locked from the official app). We have only seen 00.
 */
export function parseLock(b: Uint8Array): { raw: number; locked: boolean | null } {
  need(b, 5, 'lock');
  const v = b[4]!;
  return { raw: v, locked: v === 0 ? false : v === 2 ? true : null };
}

export const READ_COMMANDS = {
  OB: read({
    id: 'OB',
    name: 'One-piece battery (%, °C)',
    address: C0,
    // register 0x181
    opcode: 0x01,
    register: 0x60,
    confidence: 'device',
    responseHeader: [0x00, 0xc0, null, 0x60],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x81,
    parse: parseOnePieceBattery,
  }),
  HP: read({
    id: 'HP',
    name: 'Holder battery % (IQOS 3)',
    address: C9,
    // register 0x90
    opcode: 0x00,
    register: 0x24,
    confidence: 'device',
    responseHeader: [0x00, 0x08, null, 0x24],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x80,
    parse: parseHolderPercent,
  }),
  BF: read({
    id: 'BF',
    name: 'Charger voltage factor',
    address: C0,
    // register 0x80
    opcode: 0x00,
    register: 0x20,
    confidence: 'device',
    responseHeader: [0x00, 0xc0, null, 0x20],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x80,
    parse: (b) => {
      const p = payloadOf(b);
      if (p.length < 4) throw new Error(`BF: payload too short (${p.length})`);
      return { factor: u16le(p, 0), raw: p.slice() };
    },
  }),
  BC: read({
    id: 'BC',
    name: 'Charger battery (%, °C)',
    address: C0,
    // register 0x81
    opcode: 0x01,
    register: 0x20,
    confidence: 'device',
    responseHeader: [0x00, 0xc0, null, 0x20],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x81,
    parse: parseChargerBattery,
  }),
  HL: read({
    id: 'HL',
    name: 'Holder link (charger status)',
    address: C0,
    // register 0x85
    opcode: 0x01,
    register: 0x21,
    confidence: 'device',
    responseHeader: [0x00, 0xc0, null, 0x21],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x81,
    parse: parseHolderLink,
  }),
  HB: read({
    id: 'HB',
    name: 'Holder battery cell',
    address: C9,
    // register 0x91
    opcode: 0x01,
    register: 0x24,
    confidence: 'device',
    responseHeader: [0x00, 0x08, null, 0x24],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x81,
    parse: parseHolderCell,
  }),
  EV0: subRead({
    id: 'EV0',
    name: 'Event log entry 0',
    address: C9,
    reg: 0x09,
    sub: 0,
    parse: parseLogEntry,
  }),
  EV1: subRead({
    id: 'EV1',
    name: 'Event log entry 1',
    address: C9,
    reg: 0x09,
    sub: 1,
    parse: parseLogEntry,
  }),
  EV2: subRead({
    id: 'EV2',
    name: 'Event log entry 2',
    address: C9,
    reg: 0x09,
    sub: 2,
    parse: parseLogEntry,
  }),
  DT: subRead({
    id: 'DT',
    name: 'Early date stamp (manufacture / first use?)',
    address: C0,
    reg: 0x0d,
    sub: 2,
    echoesSub: false,
    parse: (b) => {
      const p = payloadOf(b);
      if (p.length < 8) throw new Error(`DT: payload too short (${p.length})`);
      return { deviceSeconds: u32le(p, 4) };
    },
  }),
  // Settings group on the ILUMA ONE: C9 register 0x89, sub-ids 01-05 (names unknown).
  G1: subRead({
    id: 'G1',
    name: 'Settings flag 0x89/01',
    address: C9,
    reg: 0x89,
    sub: 1,
    parse: parseGroupFlag,
  }),
  G2: subRead({
    id: 'G2',
    name: 'Settings flag 0x89/02',
    address: C9,
    reg: 0x89,
    sub: 2,
    parse: parseGroupFlag,
  }),
  G3: subRead({
    id: 'G3',
    name: 'Settings flag 0x89/03',
    address: C9,
    reg: 0x89,
    sub: 3,
    parse: parseGroupFlag,
  }),
  G4: subRead({
    id: 'G4',
    name: 'Settings flag 0x89/04',
    address: C9,
    reg: 0x89,
    sub: 4,
    parse: parseGroupFlag,
  }),
  G5: subRead({
    id: 'G5',
    name: 'Settings flag 0x89/05',
    address: C9,
    reg: 0x89,
    sub: 5,
    parse: parseGroupFlag,
  }),
  // On the ILUMA charger the group is C9 register 0x93 ([R]'s 0x24 group): only sub 01
  // answers, and that frame is exactly R16 (Auto Start).
  // Charge-start vibration on the ILUMA charger answers on sub 02 (not [R]'s 04).
  CV: subRead({
    id: 'CV',
    name: 'Charge-start vibration (sub 02)',
    address: C9,
    reg: 0x13,
    sub: 2,
    parse: (b) => {
      const p = payloadOf(b);
      if (p.length < 6) throw new Error(`CV: payload too short (${p.length})`);
      // [R]: 00 = on, 09 = off (same byte position).
      return { raw: p[5]!, on: p[5] === 0 ? true : p[5] === 9 ? false : null };
    },
  }),
  CLK: read({
    id: 'CLK',
    name: 'Device clock (holder)',
    address: C9,
    // register 0x04
    opcode: 0x00,
    register: 0x01,
    confidence: 'device',
    responseHeader: [0x00, 0x08, null, 0x01],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x80,
    parse: parseDeviceClock,
  }),
  U2: read({
    id: 'U2',
    name: 'Last session record',
    address: C9,
    // register 0x85
    opcode: 0x01,
    register: 0x21,
    confidence: 'device',
    responseHeader: [0x00, 0x08, null, 0x21],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x81,
    parse: parseLastSession,
  }),
  U1: read({
    id: 'U1',
    name: 'Usage counters (sticks, puffs, time)',
    address: C9,
    // register 0x86 = 10-bit address split as (reg & 3, reg >> 2)
    opcode: 0x02,
    register: 0x21,
    confidence: 'device',
    responseHeader: [0x00, 0x08, null, 0x21],
    accept: (f) => ((f[2] ?? 0) & 0x83) === 0x82,
    parse: parseUsageCounters,
  }),
  S1: read({
    id: 'S1',
    name: 'Serial / DUSN (device)',
    address: C0,
    opcode: 0x01,
    register: 0x00,
    confidence: 'device',
    responseHeader: [0x00, 0xc0, 0x89, 0x00],
    parse: (b) => parseDusn(b.subarray(4, b.length - 1)),
  }),
  S2: read({
    id: 'S2',
    name: 'Serial / DUSN (holder)',
    address: C9,
    opcode: 0x01,
    register: 0x00,
    confidence: 'device',
    responseHeader: [0x00, 0x08, 0x89, 0x00],
    parse: (b) => parseDusn(b.subarray(4, b.length - 1)),
  }),
  R3: read({
    id: 'R3',
    name: 'Codentify (device)',
    address: C0,
    opcode: 0x00,
    register: 0x03,
    confidence: 'r-tested',
    responseHeader: [0x00, 0xc0, 0x88, 0x03],
    parse: ascii,
  }),
  R4: read({
    id: 'R4',
    name: 'Codentify (holder)',
    address: C9,
    opcode: 0x00,
    register: 0x03,
    requires: 'holder',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x88, 0x03],
    parse: ascii,
  }),
  R5: read({
    id: 'R5',
    name: 'Firmware (stick/device)',
    address: C0,
    opcode: 0x00,
    register: 0x00,
    payload: [0x00, 0x00],
    confidence: 'r-tested',
    responseHeader: [0x00, 0xc0, 0x88, 0x00],
    parse: firmware('R5'),
  }),
  R6: read({
    id: 'R6',
    name: 'Firmware (holder)',
    address: C9,
    opcode: 0x00,
    register: 0x00,
    payload: [0x00, 0x00],
    requires: 'holder',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x88, 0x00],
    parse: firmware('R6'),
  }),
  R7: read({
    id: 'R7',
    name: 'Register 0x84 (temperature?)',
    address: C0,
    opcode: 0x00,
    register: 0x21,
    confidence: 'suspect',
    // ILUMA ONE answers with opcode 84, the ILUMA charger with 88 and a longer payload.
    responseHeader: [null, null, null, 0x21],
    parse: (b) => {
      need(b, 7, 'R7');
      // [R]'s reading (u16le at 5 / 1000) gives nonsense on our devices; layout unknown.
      return { volts: u16le(b, 5) / 1000, payload: b.slice(4, b.length - 1) };
    },
  }),
  R8: read({
    id: 'R8',
    name: 'Telemetry',
    address: C9,
    opcode: 0x10,
    register: 0x02,
    payload: [0x01, 0x01],
    confidence: 'r-tested',
    responseHeader: [null, null, 0x90, 0x22],
    parse: parseTelemetry,
  }),
  R9: read({
    id: 'R9',
    name: 'Timestamp / days used',
    address: C0,
    opcode: 0x10,
    register: 0x02,
    payload: [0x00, 0x04],
    confidence: 'r-only',
    responseHeader: [null, null, 0x80, 0x02],
    parse: (b) => {
      need(b, 6, 'R9');
      return { days: u16le(b, 4) };
    },
  }),
  R10: read({
    id: 'R10',
    name: 'Brightness',
    address: C0,
    opcode: 0x02,
    register: 0x23,
    requires: 'brightness',
    confidence: 'r-tested',
    responseHeader: [0x00, 0xc0, 0x86, 0x23],
    parse: (b) => {
      need(b, 5, 'R10');
      const v = b[4]!;
      return { raw: v, level: v === 0x64 ? 'high' : v === 0x1e ? 'low' : 'unknown' } as const;
    },
  }),
  R11: read({
    id: 'R11',
    name: 'Vibration settings',
    address: C9,
    opcode: 0x00,
    register: 0x23,
    requires: 'vibration',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x84, 0x23],
    parse: (b) => {
      need(b, 8, 'R11');
      return {
        marker: b[4]!,
        heatingStart: (b[6]! & 0x01) !== 0,
        startingToUse: (b[6]! & 0x10) !== 0,
        puffEnd: (b[7]! & 0x01) !== 0,
        manuallyTerminated: (b[7]! & 0x10) !== 0,
      };
    },
  }),
  R12: read({
    id: 'R12',
    name: 'Charge-start vibration',
    address: C9,
    opcode: 0x07,
    register: 0x04,
    payload: [0x04, 0x00, 0x00, 0x00],
    requires: 'chargeStartVibration',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x8b, 0x04, 0x04],
    parse: (b) => {
      need(b, 10, 'R12');
      // PROTOCOL.md: 00 = on, 09 = off; anything else is reported as unknown.
      const v = b[9]!;
      return { raw: v, on: v === 0x00 ? true : v === 0x09 ? false : null };
    },
  }),
  R13: read({
    id: 'R13',
    name: 'FlexPuff',
    address: D2,
    opcode: 0x05,
    register: 0x22,
    payload: [0x03, 0x00, 0x00, 0x00],
    requires: 'flexPuff',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x90, 0x85, 0x22, 0x03],
    parse: onOff('R13', 5),
  }),
  R14: read({
    id: 'R14',
    name: 'FlexBattery mode',
    address: C9,
    opcode: 0x00,
    register: 0x25,
    requires: 'flexBattery',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x84, 0x25],
    parse: (b) => {
      need(b, 5, 'R14');
      const v = b[4]!;
      return { raw: v, mode: v === 0 ? 'performance' : v === 1 ? 'eco' : 'unknown' } as const;
    },
  }),
  R15: read({
    id: 'R15',
    name: 'Pause mode',
    address: C9,
    opcode: 0x07,
    register: 0x24,
    payload: [0x02, 0x00, 0x00, 0x00],
    requires: 'pauseMode',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x87, 0x24, 0x02],
    parse: onOff('R15', 5),
  }),
  R16: read({
    id: 'R16',
    name: 'Auto Start',
    address: C9,
    opcode: 0x07,
    register: 0x24,
    payload: [0x01, 0x00, 0x00, 0x00],
    requires: 'autoStart',
    confidence: 'r-tested',
    responseHeader: [0x00, 0x08, 0x87, 0x24, 0x01],
    parse: onOff('R16', 5),
  }),
  R18: read({
    id: 'R18',
    name: 'Lock state',
    address: C9,
    opcode: 0x00,
    register: 0x04,
    confidence: 'device',
    responseHeader: [0x00, 0x08, 0x84, 0x04],
    parse: parseLock,
  }),
  // One-piece devices (ILUMA ONE) keep the lock on C0; C9 answers error 2 (REGISTERS.md).
  // Same read as iqos-monitor (MIT), which captured it from the official desktop app.
  R18D: read({
    id: 'R18D',
    name: 'Lock state (device)',
    address: C0,
    opcode: 0x00,
    register: 0x04,
    confidence: 'device',
    responseHeader: [0x00, 0xc0, 0x84, 0x04],
    parse: parseLock,
  }),
  R17: read({
    id: 'R17',
    name: 'Smart Gesture',
    address: C9,
    opcode: 0x07,
    register: 0x24,
    payload: [0x04, 0x00, 0x00, 0x00],
    requires: 'smartGesture',
    confidence: 'ours',
    responseHeader: [0x00, 0x08, 0x87, 0x24, 0x04],
    parse: onOff('R17', 5),
  }),
} satisfies Record<string, Command>;

export type ReadCommandId = keyof typeof READ_COMMANDS;

export const ALL_COMMANDS: readonly Command[] = Object.values(READ_COMMANDS);

export function matchesHeader(
  cmd: Pick<Command, 'responseHeader' | 'accept'>,
  frame: ArrayLike<number>,
) {
  if (isErrorReply(frame)) return false;
  return (
    cmd.responseHeader.every((h, i) => h === null || frame[i] === h) &&
    (cmd.accept ? cmd.accept(frame) : true)
  );
}

/** Response opcode with the error bit: e.g. A4 / A6 / A7 = 84 / 86 / 87 + 0x20. */
export function isErrorReply(frame: ArrayLike<number>): boolean {
  const op = frame[2] ?? 0;
  return (op & 0x80) !== 0 && (op & 0x20) !== 0;
}

/** An error reply from the same source about the same register as this command. */
export function matchesErrorReply(
  cmd: Pick<Command, 'responseHeader' | 'register'>,
  frame: ArrayLike<number>,
): boolean {
  const src = cmd.responseHeader[1];
  return (
    frame.length >= 5 &&
    isErrorReply(frame) &&
    frame[3] === cmd.register &&
    (src === null || src === undefined || frame[1] === src)
  );
}

/** Find the catalogue command whose built frame equals these bytes exactly. */
/** Longest event log we read (the official app goes to 0x121; the plain DUO charger held 283). */
export const LOG_MAX_ENTRIES = 0x200;

/**
 * Event-log entry `index` of the unit at `address` (C9 holder / one-piece, C0 charger): plain
 * sub-id read of register 0x09, the same frame as EV0-EV2 with a larger index (2026-12-14, all
 * our devices, docs/PROTOCOL.md). Built on demand, so the guard recognises it below.
 */
export function logEntryRead(address: number, index: number): Command<LogEntry> {
  if (address !== C0 && address !== C9) throw new Error('event log: C0 or C9 only');
  if (!Number.isInteger(index) || index < 0 || index >= LOG_MAX_ENTRIES)
    throw new Error(`event log index ${index} out of range`);
  return subRead({
    id: `LOG-${address.toString(16).toUpperCase()}-${index}`,
    name: `Event log entry ${index}`,
    address,
    reg: 0x09,
    sub: index,
    parse: parseLogEntry,
  });
}

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

export function findCommandByBytes(bytes: ArrayLike<number>): Command | undefined {
  const known = ALL_COMMANDS.find((c) => sameBytes(c.build(), bytes));
  if (known) return known;
  // A generated event-log read: rebuild it from its index and compare every byte.
  if (bytes.length === 9 && bytes[2] === 0x05 && bytes[3] === 0x02) {
    const index = (bytes[4] ?? 0) | ((bytes[5] ?? 0) << 8);
    if (index < LOG_MAX_ENTRIES && (bytes[1] === C0 || bytes[1] === C9)) {
      const cmd = logEntryRead(bytes[1]!, index);
      if (sameBytes(cmd.build(), bytes)) return cmd;
    }
  }
  return undefined;
}
