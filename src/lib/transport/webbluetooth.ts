/**
 * Web Bluetooth transport. SCP request/response handling lives in device/scp.ts. Discovery filters by service UUID because the ILUMA charger
 * (M0001) advertises without a name (docs/PROTOCOL.md §1).
 */
import { CHAR, DEVICE_INFORMATION_SERVICE, IQOS_CORE_SERVICE } from '../protocol/uuids';
import { guardWrite, type ConfirmToken } from './guard';
import { LogHub, type DeviceDescriptor, type Transport, type Unsubscribe } from './types';

const DIS_CHARS = new Set<string>([
  CHAR.modelNumber,
  CHAR.serialNumber,
  CHAR.softwareRevision,
  CHAR.manufacturerName,
]);

export function isWebBluetoothAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

/** Error message when gatt.connect() did not finish in time. */
export const CONNECT_TIMEOUT = 'connect timed out';

export class WebBluetoothTransport implements Transport {
  readonly kind = 'webbluetooth' as const;
  private readonly log = new LogHub();
  private device?: BluetoothDevice;
  private server?: BluetoothRemoteGATTServer;
  private readonly chars = new Map<string, BluetoothRemoteGATTCharacteristic>();
  private readonly disconnectListeners = new Set<() => void>();
  /** Device came from getDevices(): Chrome may need to see an advertisement before connecting. */
  private remembered = false;

  onLog(cb: Parameters<Transport['onLog']>[0]): Unsubscribe {
    return this.log.on(cb);
  }

  /** Called when the GATT link drops (device asleep, out of range, user disconnect). */
  onDisconnect(cb: () => void): Unsubscribe {
    this.disconnectListeners.add(cb);
    return () => this.disconnectListeners.delete(cb);
  }

  /** ms on the raw-log clock (LogEntry.t). */
  logElapsed(): number {
    return this.log.elapsed();
  }

  get hasDevice(): boolean {
    return this.device !== undefined;
  }

  get deviceName(): string | null {
    return this.device?.name ?? null;
  }

  /**
   * Devices this origin was already granted, via getDevices(). Empty where the browser
   * lacks it (Bluefy; Chrome builds without the new Web Bluetooth permissions backend).
   */
  static async rememberedDevices(): Promise<BluetoothDevice[]> {
    if (!isWebBluetoothAvailable()) return [];
    const bt = navigator.bluetooth as Bluetooth & { getDevices?: () => Promise<BluetoothDevice[]> };
    if (typeof bt.getDevices !== 'function') return [];
    try {
      return await bt.getDevices();
    } catch {
      return [];
    }
  }

  /** Use a device (from the chooser or rememberedDevices()) for the next connect(). */
  adopt(device: BluetoothDevice, remembered = false): void {
    this.remembered = remembered;
    if (this.device === device) return;
    device.addEventListener('gattserverdisconnected', () => {
      this.chars.clear();
      this.log.emit({ dir: '--', op: 'info', message: 'disconnected' });
      for (const l of this.disconnectListeners) l();
    });
    this.device = device;
  }

  /** Forget the chosen device so the next connect() shows the chooser again. */
  forget(): void {
    this.server?.disconnect();
    this.device = undefined;
  }

  /**
   * First call shows the browser's device chooser (must run in a user gesture).
   * Later calls reconnect to the same device without the chooser.
   */
  async connect(): Promise<DeviceDescriptor> {
    if (!isWebBluetoothAvailable())
      throw new Error('Web Bluetooth is not available in this browser');
    if (!this.device) {
      this.adopt(
        await navigator.bluetooth.requestDevice({
          filters: [{ services: [IQOS_CORE_SERVICE] }],
          // Full UUID, not the 'device_information' alias: Bluefy didn't grant DIS with the alias (2026-12-14).
          optionalServices: [DEVICE_INFORMATION_SERVICE],
        }),
      );
    }
    const device = this.device!;
    this.log.reset();
    const gatt = device.gatt;
    if (!gatt) throw new Error('device has no GATT server');
    this.log.emit({ dir: '--', op: 'info', message: 'connecting…' });
    if (this.remembered) {
      this.remembered = false;
      await this.waitForAdvertisement(device, 6000);
    }
    // gatt.connect() can wait forever (Bluefy, device busy with another central or not in
    // pairing mode, 2026-12-14): give up after 20 s so the UI can say what to try.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      this.server = await Promise.race([
        gatt.connect(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            try {
              gatt.disconnect();
            } catch {
              /* ignore */
            }
            reject(new Error(CONNECT_TIMEOUT));
          }, 20_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    this.log.emit({
      dir: '--',
      op: 'info',
      message: `connected: ${device.name ?? '(no name)'}`,
    });

    this.chars.clear();
    for (const svcUuid of [IQOS_CORE_SERVICE, DEVICE_INFORMATION_SERVICE]) {
      try {
        const svc = await this.server.getPrimaryService(svcUuid);
        for (const c of await svc.getCharacteristics()) this.chars.set(c.uuid.toLowerCase(), c);
      } catch (e) {
        this.log.emit({ dir: '--', op: 'error', message: `service ${svcUuid}: ${String(e)}` });
      }
    }
    return {
      name: device.name ?? null,
      id: device.id,
      characteristics: [...this.chars.keys()],
    };
  }

  /** Best effort: resolves on the first advertisement or after `ms`, whichever is first. */
  private async waitForAdvertisement(device: BluetoothDevice, ms: number): Promise<void> {
    const d = device as BluetoothDevice & {
      watchAdvertisements?: (o?: { signal?: AbortSignal }) => Promise<void>;
    };
    if (typeof d.watchAdvertisements !== 'function') return;
    const abort = new AbortController();
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        d.addEventListener(
          'advertisementreceived',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
        d.watchAdvertisements!({ signal: abort.signal }).catch(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    } finally {
      abort.abort();
    }
  }

  async disconnect(): Promise<void> {
    this.server?.disconnect();
    this.chars.clear();
  }

  private char(uuid: string): BluetoothRemoteGATTCharacteristic {
    const c = this.chars.get(uuid.toLowerCase());
    if (!c) throw new Error(`characteristic ${uuid} not available`);
    return c;
  }

  async read(uuid: string): Promise<Uint8Array> {
    const dv = await this.char(uuid).readValue();
    const bytes = new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));
    // Never log the serial number, even if a browser lets it through.
    if (uuid.toLowerCase() !== CHAR.serialNumber)
      this.log.emit({ dir: 'rx', op: 'read', uuid, bytes });
    return bytes;
  }

  async subscribe(uuid: string, cb: (v: Uint8Array) => void): Promise<Unsubscribe> {
    if (DIS_CHARS.has(uuid.toLowerCase())) throw new Error('DIS characteristics do not notify');
    const c = this.char(uuid);
    const handler = () => {
      const dv = c.value;
      if (!dv) return;
      const bytes = new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));
      this.log.emit({ dir: 'rx', op: 'notify', uuid, bytes });
      cb(bytes);
    };
    c.addEventListener('characteristicvaluechanged', handler);
    await c.startNotifications();
    return () => c.removeEventListener('characteristicvaluechanged', handler);
  }

  async writeScp(bytes: Uint8Array, confirm?: ConfirmToken): Promise<void> {
    guardWrite(CHAR.scp, bytes, confirm);
    this.log.emit({ dir: 'tx', op: 'write', uuid: CHAR.scp, bytes });
    try {
      await this.char(CHAR.scp).writeValueWithResponse(Uint8Array.from(bytes));
    } catch (e) {
      this.log.emit({
        dir: '--',
        op: 'error',
        uuid: CHAR.scp,
        message: `write failed: ${String(e)}`,
      });
      throw e;
    }
    this.log.emit({
      dir: '--',
      op: 'info',
      uuid: CHAR.scp,
      message: 'write acknowledged by device',
    });
  }
}
