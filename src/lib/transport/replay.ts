/**
 * Fake transport that replays a survey capture: reads return the captured values,
 * notifications replay with their original timing (scaled by `speed`).
 * Writes pass through the guard and are logged, but nothing answers them.
 */
import { fromHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';
import type { Capture, CaptureDevice } from './capture';
import { guardWrite, type ConfirmToken } from './guard';
import { LogHub, type DeviceDescriptor, type Transport, type Unsubscribe } from './types';

export interface ReplayOptions {
  /** 1 = real time, 2 = twice as fast. */
  speed?: number;
  deviceIndex?: number;
}

export class ReplayTransport implements Transport {
  readonly kind = 'replay' as const;
  private readonly log = new LogHub();
  private readonly device: CaptureDevice;
  private readonly values = new Map<string, string | null>();
  private readonly subs = new Map<string, Set<(v: Uint8Array) => void>>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private connected = false;
  speed: number;

  constructor(capture: Capture, opts: ReplayOptions = {}) {
    const device = capture.devices[opts.deviceIndex ?? 0];
    if (!device) throw new Error('capture has no device');
    this.device = device;
    this.speed = opts.speed ?? 1;
    for (const s of device.services)
      for (const c of s.characteristics) this.values.set(c.uuid.toLowerCase(), c.value);
  }

  onLog(cb: Parameters<Transport['onLog']>[0]): Unsubscribe {
    return this.log.on(cb);
  }

  async connect(): Promise<DeviceDescriptor> {
    this.log.reset();
    this.connected = true;
    this.log.emit({
      dir: '--',
      op: 'info',
      message: `replay connected: ${this.device.name ?? '(no name)'}`,
    });
    return {
      name: this.device.name,
      id: this.device.address,
      characteristics: [...this.values.keys()],
    };
  }

  async disconnect(): Promise<void> {
    this.stop();
    this.subs.clear();
    if (this.connected) this.log.emit({ dir: '--', op: 'info', message: 'replay disconnected' });
    this.connected = false;
  }

  private ensure() {
    if (!this.connected) throw new Error('not connected');
  }

  async read(char: string): Promise<Uint8Array> {
    this.ensure();
    const uuid = char.toLowerCase();
    if (uuid === CHAR.serialNumber) {
      // Mirrors Web Bluetooth, where 0x2A25 is on the blocklist.
      throw new Error('serial number is blocked');
    }
    const v = this.values.get(uuid);
    if (v === undefined) throw new Error(`characteristic ${uuid} not in capture`);
    if (v === null || v === 'REDACTED')
      throw new Error(`characteristic ${uuid} has no readable value`);
    const bytes = fromHex(v);
    this.log.emit({ dir: 'rx', op: 'read', uuid, bytes });
    return bytes;
  }

  async subscribe(char: string, cb: (v: Uint8Array) => void): Promise<Unsubscribe> {
    this.ensure();
    const uuid = char.toLowerCase();
    let set = this.subs.get(uuid);
    if (!set) this.subs.set(uuid, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  }

  /** Start replaying notifications. Resolves when the last one has fired. */
  play(): Promise<void> {
    this.ensure();
    this.stop();
    const list = this.device.notifications ?? [];
    if (list.length === 0) {
      this.log.emit({ dir: '--', op: 'info', message: 'capture has no notifications' });
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      list.forEach((n, i) => {
        const timer = setTimeout(
          () => {
            const uuid = n.uuid.toLowerCase();
            const bytes = fromHex(n.hex);
            this.log.emit({ dir: 'rx', op: 'notify', uuid, bytes });
            for (const cb of this.subs.get(uuid) ?? []) cb(bytes);
            if (i === list.length - 1) resolve();
          },
          (n.t * 1000) / this.speed,
        );
        this.timers.push(timer);
      });
    });
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  async writeScp(bytes: Uint8Array, confirm?: ConfirmToken): Promise<void> {
    this.ensure();
    try {
      guardWrite(CHAR.scp, bytes, confirm);
    } catch (e) {
      this.log.emit({ dir: '--', op: 'error', uuid: CHAR.scp, bytes, message: String(e) });
      throw e;
    }
    this.log.emit({
      dir: 'tx',
      op: 'write',
      uuid: CHAR.scp,
      bytes,
      message: 'replay: no response',
    });
  }
}
