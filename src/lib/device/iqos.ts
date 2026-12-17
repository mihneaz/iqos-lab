/**
 * High-level session over any Transport. M0/M1 scope: GATT reads and notifications
 * only. It never writes, never subscribes to the SCP control point and never reads
 * the serial number (0x2A25). transport.test.ts asserts this.
 */
import {
  parseBattery,
  parseDeviceInfo,
  parseStatus,
  type BatteryReading,
  type DeviceInfo,
  type StatusReading,
} from '../protocol/gatt';
import { lookupModel, type ModelInfo } from '../protocol/models';
import { CHAR } from '../protocol/uuids';
import type { DeviceDescriptor, Transport, Unsubscribe } from '../transport/types';

export interface IqosState {
  descriptor?: DeviceDescriptor;
  info?: DeviceInfo;
  model?: ModelInfo;
  battery?: BatteryReading;
  status?: StatusReading;
  /** Undocumented 15c32c40 (read, notify), shown raw. */
  unknown15c3?: Uint8Array;
  errors: string[];
}

export class IqosSession {
  state: IqosState = { errors: [] };
  private unsubs: Unsubscribe[] = [];

  constructor(
    readonly transport: Transport,
    private readonly onChange: (s: IqosState) => void = () => {},
  ) {}

  private update(patch: Partial<IqosState>) {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  private async tryRead(uuid: string): Promise<Uint8Array | undefined> {
    try {
      return await this.transport.read(uuid);
    } catch (e) {
      this.addError(`${uuid.slice(0, 8)}: ${(e as Error).message}`);
      return undefined;
    }
  }

  /** Characteristics M1 subscribes to. Never CHAR.scp. */
  static readonly NOTIFY: readonly string[] = [CHAR.battery, CHAR.status, CHAR.unknown15c3];

  private apply(uuid: string, v: Uint8Array) {
    try {
      if (uuid === CHAR.battery) this.update({ battery: parseBattery(v) });
      else if (uuid === CHAR.status) this.update({ status: parseStatus(v) });
      else if (uuid === CHAR.unknown15c3) this.update({ unknown15c3: v });
    } catch (e) {
      this.addError(`${uuid.slice(0, 8)}: ${(e as Error).message}`);
    }
  }

  private addError(msg: string) {
    this.update({ errors: [...this.state.errors, msg] });
  }

  async start(): Promise<void> {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    const descriptor = await this.transport.connect();
    this.update({ descriptor, errors: [] });
    const has = (uuid: string) => descriptor.characteristics.includes(uuid);

    // Serial number (0x2A25) is deliberately not read.
    // Only what the transport has (Bluefy hides DIS; USB has just the model number).
    const readIf = (uuid: string) => (has(uuid) ? this.tryRead(uuid) : undefined);
    const info = parseDeviceInfo({
      modelNumber: await readIf(CHAR.modelNumber),
      softwareRevision: await readIf(CHAR.softwareRevision),
      manufacturerName: await readIf(CHAR.manufacturerName),
    });
    this.update({ info, model: info.modelNumber ? lookupModel(info.modelNumber) : undefined });

    for (const uuid of IqosSession.NOTIFY) {
      if (!has(uuid)) continue;
      const v = await this.tryRead(uuid);
      if (v) this.apply(uuid, v);
    }
    for (const uuid of IqosSession.NOTIFY) {
      if (!has(uuid)) continue;
      try {
        this.unsubs.push(await this.transport.subscribe(uuid, (v) => this.apply(uuid, v)));
      } catch (e) {
        this.addError(`subscribe ${uuid.slice(0, 8)}: ${(e as Error).message}`);
      }
    }
  }

  async stop(): Promise<void> {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    await this.transport.disconnect();
  }
}
