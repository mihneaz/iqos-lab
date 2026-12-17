/**
 * WebHID (USB) transport. Chrome/Edge desktop only; not on iOS.
 *
 * Over USB the device is a vendor HID (2759:0003, usage page 0xFF00). Report 0x3F carries one
 * whole SCP frame as `len, frame without its leading 00, zero padding`. Its size depends on the
 * model: 31 data bytes on our ILUMA charger (M0001) and M0011, 63 on ILUMA ONE models, so it's
 * read from the HID descriptor (docs/USB.md). Replies too long for one report arrive as 0x40
 * segments: `len (incl. seq), seq, data…`; seq bit 7 = first, seq & 0x7F = 0 on the last.
 * Verified 2026-12-14 on M0001 and M0011: the reply is byte-identical to the BLE notification
 * minus the 00.
 *
 * To the rest of the app this looks like the BLE transport with only the SCP control point:
 * writes go through the same guard, and replies arrive as SCP notifications (with the 00
 * put back), so ScpClient and the parsers are unchanged.
 */
import { CHAR } from '../protocol/uuids';
import { guardWrite, type ConfirmToken } from './guard';
import { LogHub, type DeviceDescriptor, type Transport, type Unsubscribe } from './types';

export const IQOS_USB = { vendorId: 0x2759, productId: 0x0003, usagePage: 0xff00 } as const;
export const HID_REPORT_ID = 0x3f;
export const HID_SEGMENT_ID = 0x40;
/** Default 0x3F data size when the descriptor doesn't say (our M0001 / M0011). */
export const HID_REPORT_LEN = 31;

/** Data bytes of output report `id` from the HID descriptor, if it lists its items. */
export function outputReportSize(device: Pick<HIDDevice, 'collections'>, id = HID_REPORT_ID) {
  for (const c of device.collections ?? [])
    for (const r of c.outputReports ?? [])
      if (r.reportId === id && r.items?.length) {
        const bits = r.items.reduce((n, i) => n + (i.reportSize ?? 0) * (i.reportCount ?? 0), 0);
        if (bits >= 8) return Math.floor(bits / 8);
      }
  return undefined;
}

/** Joins 0x40 segments into one frame (leading 00 added), as the ILUMA ONE models send them. */
export class SegmentCollector {
  private buf: number[] | null = null;
  /** Feed one 0x40 report body; returns the frame when the last segment arrives. */
  push(data: ArrayLike<number>): Uint8Array | null {
    const len = data[0] ?? 0;
    const seq = data[1] ?? 0;
    if (seq & 0x80) this.buf = [];
    if (!this.buf) return null; // a middle segment without its first: drop
    for (let i = 2; i < Math.min(data.length, len + 1); i++) this.buf.push(data[i] ?? 0);
    if ((seq & 0x7f) !== 0) return null;
    const out = Uint8Array.from([0, ...this.buf]);
    this.buf = null;
    return out;
  }
  reset() {
    this.buf = null;
  }
}

export function isWebHidAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'hid' in navigator;
}

/** BLE-style frame (leading 00) → HID report body. Throws on what USB can't carry. */
export function encodeHidReport(
  frame: ArrayLike<number>,
  size: number = HID_REPORT_LEN,
): Uint8Array<ArrayBuffer> {
  if (frame.length < 2) throw new Error('frame too short');
  if (frame[0] !== 0) throw new Error('multi-part frames are not supported over USB');
  const body = Array.from(frame).slice(1);
  if (body.length > size - 1)
    throw new Error(`frame too long for one USB report (${body.length} bytes)`);
  const out = new Uint8Array(size);
  out[0] = body.length;
  out.set(body, 1);
  return out;
}

/** HID input report body → BLE-style frame (leading 00), or null if it holds no frame. */
export function decodeHidReport(data: ArrayLike<number>): Uint8Array | null {
  const len = data[0] ?? 0;
  if (len === 0 || len > data.length - 1) return null;
  const out = new Uint8Array(len + 1);
  for (let i = 0; i < len; i++) out[i + 1] = data[i + 1] ?? 0;
  return out;
}

/** Model number from the USB product string, e.g. "THS 3.0 - IQOS 4.0I - M0001" → M0001. */
export function modelFromProductName(name: string | undefined): string | undefined {
  return name?.match(/\bM\d{4}\b/)?.[0];
}

export class WebHidTransport implements Transport {
  readonly kind = 'webhid' as const;
  private readonly log = new LogHub();
  private device?: HIDDevice;
  private reportLen = HID_REPORT_LEN;
  private readonly segments = new SegmentCollector();
  private readonly scpListeners = new Set<(v: Uint8Array) => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly onInput = (ev: Event) => this.handleInput(ev as HIDInputReportEvent);
  private readonly onUnplug = (ev: Event) => {
    if ((ev as HIDConnectionEvent).device !== this.device) return;
    this.log.emit({ dir: '--', op: 'info', message: 'unplugged' });
    for (const l of this.disconnectListeners) l();
  };

  onLog(cb: Parameters<Transport['onLog']>[0]): Unsubscribe {
    return this.log.on(cb);
  }

  onDisconnect(cb: () => void): Unsubscribe {
    this.disconnectListeners.add(cb);
    return () => this.disconnectListeners.delete(cb);
  }

  logElapsed(): number {
    return this.log.elapsed();
  }

  get hasDevice(): boolean {
    return this.device !== undefined;
  }

  get deviceName(): string | null {
    return this.device?.productName || null;
  }

  forget(): void {
    void this.disconnect();
    this.device = undefined;
  }

  /** First call shows Chrome's HID chooser (must run in a user gesture). */
  async connect(): Promise<DeviceDescriptor> {
    if (!isWebHidAvailable()) throw new Error('WebHID is not available in this browser');
    if (!this.device) {
      const [d] = await navigator.hid.requestDevice({ filters: [IQOS_USB] });
      if (!d) throw new DOMException('No device selected.', 'NotFoundError');
      // Pinned to the one known interface: anything else (e.g. a bootloader) is refused.
      const ok =
        d.vendorId === IQOS_USB.vendorId &&
        d.productId === IQOS_USB.productId &&
        d.collections.some(
          (c) =>
            c.usagePage === IQOS_USB.usagePage &&
            c.outputReports?.some((r) => r.reportId === HID_REPORT_ID),
        );
      if (!ok) throw new Error('unexpected USB device or interface: refusing to use it');
      this.device = d;
    }
    const d = this.device;
    this.reportLen = outputReportSize(d) ?? HID_REPORT_LEN;
    this.segments.reset();
    this.log.reset();
    this.log.emit({ dir: '--', op: 'info', message: 'opening USB…' });
    if (!d.opened) await d.open();
    d.addEventListener('inputreport', this.onInput);
    navigator.hid.addEventListener('disconnect', this.onUnplug);
    this.log.emit({
      dir: '--',
      op: 'info',
      message: `connected over USB: ${d.productName} · ${this.reportLen}-byte reports`,
    });
    const model = modelFromProductName(d.productName);
    return {
      name: d.productName || null,
      id: `usb-${d.vendorId.toString(16)}-${d.productId.toString(16)}`,
      characteristics: model ? [CHAR.scp, CHAR.modelNumber] : [CHAR.scp],
    };
  }

  async disconnect(): Promise<void> {
    const d = this.device;
    if (!d) return;
    d.removeEventListener('inputreport', this.onInput);
    if (isWebHidAvailable()) navigator.hid.removeEventListener('disconnect', this.onUnplug);
    if (d.opened) await d.close().catch(() => {});
  }

  /** Only the model number exists over USB, taken from the product string. */
  async read(uuid: string): Promise<Uint8Array> {
    const model =
      uuid.toLowerCase() === CHAR.modelNumber
        ? modelFromProductName(this.device?.productName)
        : undefined;
    if (!model) throw new Error(`${uuid} is not available over USB`);
    return new TextEncoder().encode(model);
  }

  async subscribe(uuid: string, cb: (v: Uint8Array) => void): Promise<Unsubscribe> {
    if (uuid.toLowerCase() !== CHAR.scp) throw new Error(`${uuid} is not available over USB`);
    this.scpListeners.add(cb);
    return () => this.scpListeners.delete(cb);
  }

  async writeScp(bytes: Uint8Array, confirm?: ConfirmToken): Promise<void> {
    guardWrite(CHAR.scp, bytes, confirm);
    const d = this.device;
    if (!d?.opened) throw new Error('USB device not open');
    const report = encodeHidReport(bytes, this.reportLen);
    this.log.emit({ dir: 'tx', op: 'write', uuid: CHAR.scp, bytes });
    try {
      await d.sendReport(HID_REPORT_ID, report);
    } catch (e) {
      this.log.emit({ dir: '--', op: 'error', message: `USB send failed: ${String(e)}` });
      throw e;
    }
  }

  private handleInput(ev: HIDInputReportEvent) {
    const raw = new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength);
    const frame =
      ev.reportId === HID_REPORT_ID
        ? decodeHidReport(raw)
        : ev.reportId === HID_SEGMENT_ID
          ? this.segments.push(raw)
          : null;
    if (!frame) {
      // A middle segment is expected and not worth a log line each.
      if (ev.reportId === HID_SEGMENT_ID) return;
      this.log.emit({
        dir: 'rx',
        op: 'info',
        bytes: Uint8Array.from(raw),
        message: `USB report ${ev.reportId.toString(16)} without a frame`,
      });
      return;
    }
    this.log.emit({ dir: 'rx', op: 'notify', uuid: CHAR.scp, bytes: frame });
    for (const l of this.scpListeners) l(frame);
  }
}
