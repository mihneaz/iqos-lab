// Minimal WebHID typings (only what webhid.ts uses). Chrome/Edge desktop only.
interface HIDReportItem {
  reportSize?: number;
  reportCount?: number;
}
interface HIDReportInfo {
  reportId: number;
  items?: HIDReportItem[];
}
interface HIDCollectionInfo {
  usagePage: number;
  usage: number;
  inputReports?: HIDReportInfo[];
  outputReports?: HIDReportInfo[];
}
interface HIDInputReportEvent extends Event {
  readonly device: HIDDevice;
  readonly reportId: number;
  readonly data: DataView;
}
interface HIDDevice extends EventTarget {
  readonly opened: boolean;
  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
  readonly collections: HIDCollectionInfo[];
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(reportId: number, data: BufferSource): Promise<void>;
}
interface HIDDeviceFilter {
  vendorId?: number;
  productId?: number;
  usagePage?: number;
  usage?: number;
}
interface HIDConnectionEvent extends Event {
  readonly device: HIDDevice;
}
interface HID extends EventTarget {
  getDevices(): Promise<HIDDevice[]>;
  requestDevice(options: { filters: HIDDeviceFilter[] }): Promise<HIDDevice[]>;
}
interface Navigator {
  readonly hid: HID;
}
