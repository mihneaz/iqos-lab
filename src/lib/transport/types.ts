import type { ConfirmToken } from './guard';

export type LogOp = 'read' | 'notify' | 'write' | 'info' | 'error';

export interface LogEntry {
  /** ms since the transport connected. */
  t: number;
  /** Wall-clock time (ISO 8601). */
  at: string;
  dir: 'rx' | 'tx' | '--';
  op: LogOp;
  uuid?: string;
  bytes?: Uint8Array;
  message?: string;
}

export interface DeviceDescriptor {
  name: string | null;
  id: string;
  /** Characteristics present on the device (lower-case UUIDs). */
  characteristics: string[];
}

export type Unsubscribe = () => void;

export interface Transport {
  readonly kind: 'replay' | 'webbluetooth' | 'webhid';
  connect(): Promise<DeviceDescriptor>;
  disconnect(): Promise<void>;
  read(char: string): Promise<Uint8Array>;
  subscribe(char: string, cb: (value: Uint8Array) => void): Promise<Unsubscribe>;
  /** Write to the SCP control point. Goes through guard.ts first. */
  writeScp(bytes: Uint8Array, confirm?: ConfirmToken): Promise<void>;
  onLog(cb: (e: LogEntry) => void): Unsubscribe;
}

/** Shared logging helper for transports. */
export class LogHub {
  private listeners = new Set<(e: LogEntry) => void>();
  private t0 = Date.now();

  reset() {
    this.t0 = Date.now();
  }

  /** ms since the last reset(), on the same clock as LogEntry.t. */
  elapsed(): number {
    return Date.now() - this.t0;
  }

  on(cb: (e: LogEntry) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(e: Omit<LogEntry, 't' | 'at'> & { t?: number }) {
    const now = Date.now();
    const entry: LogEntry = { ...e, t: e.t ?? now - this.t0, at: new Date(now).toISOString() };
    for (const l of this.listeners) l(entry);
  }
}
