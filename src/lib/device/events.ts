/**
 * Plain-language events derived from the raw log, by comparing each reading with the
 * previous one. Pure and stateless across calls: the whole log is rescanned, so the
 * result is the same for live and replay logs. Bytes we don't understand produce no event.
 */
import {
  findCommandByBytes,
  isErrorReply,
  matchesHeader,
  type Command,
} from '../protocol/commands';
import {
  decodeDisString,
  parseBattery,
  parseStatus,
  stickInserted,
  usbPowered,
} from '../protocol/gatt';
import { toHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';
import type { LogEntry } from '../transport/types';

export type EventKind =
  | 'connection'
  | 'holder'
  | 'battery'
  | 'stick'
  | 'power'
  | 'telemetry'
  | 'command'
  | 'reply'
  | 'error';

export interface LogEvent {
  kind: EventKind;
  /** Short, one-line label. */
  text: string;
  /** Longer explanation, shown on hover. */
  detail?: string;
  /** 🔬 Based on an unverified interpretation. */
  unverified?: boolean;
}

export interface BatteryPoint {
  /** Wall-clock ms. */
  at: number;
  charger: number;
  holder: number | null;
}

export interface Activity {
  holderConnected?: boolean;
  stickInserted?: boolean;
  /** 🔬 M0001 only: USB power connected. */
  usbPowered?: boolean;
  /** Wall-clock ms and text of the last holder / stick / battery-level change. */
  lastChangeAt?: number;
  lastChange?: string;
}

export interface LogScan {
  /** One entry per log entry, same order; null when nothing worth naming happened. */
  events: (LogEvent | null)[];
  activity: Activity;
  battery: BatteryPoint[];
}

/**
 * @param knownModel model number from the session, used until the log itself contains a
 *   model read (the log may have been cleared after connecting).
 */
export function scanLog(entries: readonly LogEntry[], knownModel?: string): LogScan {
  const events: (LogEvent | null)[] = [];
  const battery: BatteryPoint[] = [];
  const activity: Activity = {};
  let model: string | undefined = knownModel;
  let prevBattery: ReturnType<typeof parseBattery> | undefined;
  let prevStatus: string | undefined;
  let prevStick: boolean | null = null;
  let prevUsb: boolean | null = null;
  let lastSent: Command | undefined;

  const change = (e: LogEntry, ev: LogEvent): LogEvent => {
    activity.lastChangeAt = Date.parse(e.at);
    activity.lastChange = ev.text;
    return ev;
  };

  const resetDevice = () => {
    prevBattery = undefined;
    prevStatus = undefined;
    prevStick = null;
    prevUsb = null;
    lastSent = undefined;
  };

  for (const e of entries) {
    let ev: LogEvent | null = null;
    const uuid = e.uuid?.toLowerCase();
    try {
      if (e.op === 'error') {
        ev = { kind: 'error', text: 'Error', detail: e.message ?? 'unknown' };
      } else if (e.op === 'info') {
        ev = infoEvent(e.message ?? '');
        if (ev?.kind === 'connection' && ev.text === 'Connected') resetDevice();
      } else if (uuid === CHAR.modelNumber && e.bytes) {
        model = decodeDisString(e.bytes);
        ev = { kind: 'connection', text: `Model ${model}` };
      } else if (uuid === CHAR.battery && e.bytes) {
        const parsed = parseBattery(e.bytes);
        // Right after insertion the holder reports 0 % until its real level arrives
        // (M0001 capture: 0 % then 100 % within ~60 ms). Treat that 0 as "not known yet".
        const placeholder =
          parsed.holderPercent === 0 &&
          (!prevBattery || !prevBattery.holderConnected || prevBattery.holderPercent === null);
        const b = placeholder ? { ...parsed, holderPercent: null } : parsed;
        battery.push({ at: Date.parse(e.at), charger: b.chargerPercent, holder: b.holderPercent });
        activity.holderConnected = b.holderConnected;
        if (!prevBattery) {
          const holder = !b.holderConnected
            ? 'holder out'
            : b.holderPercent !== null
              ? `holder ${b.holderPercent}%`
              : 'holder in';
          ev = {
            kind: 'battery',
            text: `Battery ${b.chargerPercent}% · ${holder}`,
            detail: `Charger / device ${b.chargerPercent}%, ${holder}`,
          };
        } else {
          const parts: string[] = [];
          let kind: EventKind = 'battery';
          if (b.holderConnected !== prevBattery.holderConnected) {
            kind = 'holder';
            parts.push(b.holderConnected ? 'Holder in' : 'Holder out');
          }
          if (b.chargerPercent !== prevBattery.chargerPercent)
            parts.push(`Charger ${prevBattery.chargerPercent} → ${b.chargerPercent}%`);
          if (b.holderPercent !== prevBattery.holderPercent && b.holderPercent !== null)
            parts.push(
              prevBattery.holderPercent === null
                ? `Holder ${b.holderPercent}%`
                : `Holder ${prevBattery.holderPercent} → ${b.holderPercent}%`,
            );
          if (parts.length)
            ev = change(e, {
              kind,
              text: parts.join(' · '),
              ...(kind === 'holder' && {
                detail: b.holderConnected
                  ? 'Holder connected to the charger (inserted, or cap closed)'
                  : 'Holder link lost: holder removed or cap opened',
              }),
            });
          else ev = telemetry(prevBattery, b);
        }
        prevBattery = b;
      } else if (uuid === CHAR.status && e.bytes) {
        const s = parseStatus(e.bytes);
        const stick = stickInserted(model, s);
        if (stick !== null) activity.stickInserted = stick;
        if (prevStatus === undefined) {
          ev =
            stick === null
              ? null
              : {
                  kind: 'stick',
                  text: stick ? 'Stick in' : 'No stick',
                  detail: 'Status byte 3 bit 3 (ILUMA ONE), unverified',
                  unverified: true,
                };
        } else if (stick !== null && prevStick !== null && stick !== prevStick) {
          ev = change(e, {
            kind: 'stick',
            text: stick ? 'Stick in' : 'Stick out',
            detail: 'Status byte 3 bit 3 (ILUMA ONE), unverified',
            unverified: true,
          });
        }
        const usb = usbPowered(model, s);
        if (usb !== null) activity.usbPowered = usb;
        if (usb !== null && usb !== prevUsb && !(prevUsb === null && !usb)) {
          const pe: LogEvent = {
            kind: 'power',
            text: usb ? 'Charging' : 'Unplugged',
            detail: usb
              ? 'USB power connected (status byte 3 bit 0)'
              : 'USB power disconnected (status byte 3 bit 0)',
            unverified: true,
          };
          // A stick event in the same frame is rarer; keep both.
          ev = ev
            ? { ...ev, text: `${ev.text} · ${pe.text}` }
            : prevUsb === null
              ? pe
              : change(e, pe);
        }
        // Other status changes have no known meaning; they stay raw-only (no event).
        prevStatus = toHex(s.raw);
        prevStick = stick;
        prevUsb = usb;
      } else if (uuid === CHAR.scp && e.bytes) {
        if (e.dir === 'tx') {
          lastSent = findCommandByBytes(e.bytes);
          ev = {
            kind: 'command',
            text: lastSent ? `Sent ${lastSent.id}` : 'Sent command',
            detail: lastSent?.name ?? 'Not in the read catalogue',
          };
        } else if (isErrorReply(e.bytes)) {
          const code = e.bytes[4] ?? 0;
          ev = {
            kind: 'error',
            text: code === 2 ? 'Not supported' : `Device error ${code}`,
            detail: `Device error code ${code}${code === 2 ? ' (not supported on this device)' : ''}`,
          };
        } else if (lastSent && matchesHeader(lastSent, e.bytes)) {
          ev = { kind: 'reply', text: `${lastSent.id} OK`, detail: `Reply to ${lastSent.name}` };
        } else {
          ev = { kind: 'reply', text: 'SCP frame', detail: 'Frame not matching the last command' };
        }
      }
    } catch {
      ev = null; // undecodable frames keep their raw summary only
    }
    events.push(ev);
  }
  return { events, activity, battery };
}

type Battery = ReturnType<typeof parseBattery>;

/** 🔬 A battery frame whose only changes are in the suspected temperature / voltage bytes. */
function telemetry(prev: Battery, b: Battery): LogEvent | null {
  const t0 = prev.hypothesis.temperatureC;
  const t1 = b.hypothesis.temperatureC;
  const v0 = prev.hypothesis.voltageMv;
  const v1 = b.hypothesis.voltageMv;
  const volts = (mv: number) => (mv / 1000).toFixed(2);
  const dt = t1 !== null && t1 !== t0;
  const dv = v1 !== null && v1 !== v0;
  if (!dt && !dv) return null;
  let text: string;
  if (dt && dv) text = `Temp ${t1} °C · ${volts(v1)} V`;
  else if (dt) text = t0 === null ? `Temp ${t1} °C` : `Temp ${t0} → ${t1} °C`;
  else text = v0 === null ? `Voltage ${volts(v1!)} V` : `Voltage ${volts(v0)} → ${volts(v1!)} V`;
  return {
    kind: 'telemetry',
    text,
    detail: 'Battery bytes 3 (temperature) and 4–5 (voltage); interpretation unverified',
    unverified: true,
  };
}

function infoEvent(msg: string): LogEvent | null {
  if (/^(replay )?connected:/.test(msg)) return { kind: 'connection', text: 'Connected' };
  if (msg === 'replay disconnected') return { kind: 'connection', text: 'Disconnected' };
  // The transport's bare "disconnected" is followed by the app's note, which says who did it.
  const lasted = /^connection lasted (.+?)( · disconnected by user)?$/.exec(msg);
  if (lasted)
    return {
      kind: 'connection',
      text: `Disconnected by ${lasted[2] ? 'you' : 'device'}`,
      detail: `Connection lasted ${lasted[1]}`,
    };
  if (/timeout after/.test(msg)) return { kind: 'error', text: 'No reply', detail: msg };
  if (/control-point write .*refused/.test(msg))
    return {
      kind: 'reply',
      text: 'Retrying',
      detail:
        'Device refused the write (ILUMA does this after connecting or idling); retrying once',
    };
  if (/device rejected the write/.test(msg))
    return { kind: 'error', text: 'Write rejected', detail: msg };
  if (/confirmed by user$/.test(msg)) return { kind: 'command', text: 'Confirmed' };
  if (/cancelled by user$/.test(msg)) return { kind: 'command', text: 'Cancelled' };
  return null;
}
