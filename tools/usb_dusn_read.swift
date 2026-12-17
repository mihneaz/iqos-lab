// One-shot USB HID read test for the ILUMA charger (2759:0003).
// Sends exactly ONE frame, the known-safe DUSN (serial) read `C0 01 00 15`,
// as HID output report 0x3F: [0x3F, len=4, C0 01 00 15, zero padding].
// Listens passively for 2 s first, then 3 s after the send, and prints every
// input report as hex. Sends nothing else. Run: swift tools/usb_dusn_read.swift
import Foundation
import IOKit.hid

let VID = 0x2759, PID = 0x0003, REPORT_ID: UInt8 = 0x3F, REPORT_LEN = 32 // ID + 31
let FRAME: [UInt8] = [0xC0, 0x01, 0x00, 0x15] // DUSN read, CRC-8 checked

let t0 = Date()
func stamp() -> String { String(format: "%6.3f", Date().timeIntervalSince(t0)) }
func hex(_ b: UnsafePointer<UInt8>, _ n: Int) -> String {
  (0..<n).map { String(format: "%02x", b[$0]) }.joined(separator: " ")
}

let mgr = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
IOHIDManagerSetDeviceMatching(mgr, [kIOHIDVendorIDKey: VID, kIOHIDProductIDKey: PID,
                                    kIOHIDPrimaryUsagePageKey: 0xFF00] as CFDictionary)
IOHIDManagerScheduleWithRunLoop(mgr, CFRunLoopGetCurrent(), CFRunLoopMode.defaultMode.rawValue)
let openRes = IOHIDManagerOpen(mgr, IOOptionBits(kIOHIDOptionsTypeNone))
guard openRes == kIOReturnSuccess,
      let devs = IOHIDManagerCopyDevices(mgr) as? Set<IOHIDDevice>, devs.count == 1,
      let dev = devs.first else {
  print("open failed or not exactly one device (IOReturn \(String(format: "0x%08x", openRes)))"); exit(1)
}
print("device:", IOHIDDeviceGetProperty(dev, kIOHIDProductKey as CFString) ?? "?")

let inBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: 64)
IOHIDDeviceRegisterInputReportCallback(dev, inBuf, 64, { _, _, _, _, id, report, len in
  print("\(stamp()) IN  id=\(String(format: "%02x", id)) len=\(len): \(hex(report, len))")
}, nil)

func runFor(_ s: Double) { CFRunLoopRunInMode(CFRunLoopMode.defaultMode, s, false) }

print("\(stamp()) listening 2 s before sending…"); runFor(2)
var out = [UInt8](repeating: 0, count: REPORT_LEN)
out[0] = REPORT_ID; out[1] = UInt8(FRAME.count)
for (i, b) in FRAME.enumerated() { out[2 + i] = b }
print("\(stamp()) OUT \(out.map { String(format: "%02x", $0) }.joined(separator: " "))")
let r = IOHIDDeviceSetReport(dev, kIOHIDReportTypeOutput, CFIndex(REPORT_ID), out, out.count)
print("\(stamp()) setReport -> \(String(format: "0x%08x", r))")
runFor(3)
print("\(stamp()) done")
