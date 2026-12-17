// Read-only history probe over USB HID (2759:0003). docs/PROTOCOL.md "Extended reads", docs/USB.md
//
// Sends ONLY these frames (hard whitelist, checked before every send):
//   C0 01 00 15                          DUSN / serial read (identifies the device)
//   C0 10 02 01 01 <crc16>               history metadata (extended id 01 01)
//   C0 10 02 00 06 <crc16>               list of supported classic commands (extended id 00 06)
//   C0 10 07 01 02 00 01 <idx u24> <crc16>  one history record (extended id 01 02)
// No write bit, ever. Report size comes from the device's HID descriptor; long replies are
// reassembled from 0x40 segments.
//
// Usage (project folder):
//   swift tools/usb_history.swift meta                 metadata only
//   swift tools/usb_history.swift supported            supported-commands list only
//   add --holder to send the extended reads to C9 (the holder) instead of C0
//   swift tools/usb_history.swift newest [count]       metadata, then the newest <count> records (default 1)
// Output: console + docs/captures/usb-history-<ts>.json (gitignored).
import Foundation
import IOKit.hid

let VID = 0x2759, PID = 0x0003
let REPLY_WAIT = 2.0

func crc8(_ b: [UInt8]) -> UInt8 {
  var c: UInt8 = 0
  for x in b { c ^= x; for _ in 0..<8 { c = c & 0x80 != 0 ? (c << 1) ^ 0x07 : c << 1 } }
  return c
}
func crc16(_ b: [UInt8]) -> UInt16 {
  var c: UInt16 = 0
  for x in b { c ^= UInt16(x) << 8; for _ in 0..<8 { c = c & 0x8000 != 0 ? (c << 1) ^ 0x755B : c << 1 } }
  return c
}
func hex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined(separator: " ") }
// Address: C0 (device / charger) by default; `--holder` sends the extended reads to C9.
let ADDR: UInt8 = CommandLine.arguments.contains("--holder") ? 0xC9 : 0xC0
func ext(_ body: [UInt8]) -> [UInt8] {
  let c = crc16(body)
  return [ADDR] + body + [UInt8(c & 0xFF), UInt8(c >> 8)]
}
// Known-good check from docs/PROTOCOL.md: 10 02 01 01 -> 75 D6.
precondition(ext([0x10, 0x02, 0x01, 0x01]).suffix(2) == [0x75, 0xD6])

let DUSN: [UInt8] = [0xC0, 0x01, 0x00, crc8([0x01, 0x00])]
let META = ext([0x10, 0x02, 0x01, 0x01])
let SUPPORTED = ext([0x10, 0x02, 0x00, 0x06])
func recordFrame(_ i: Int) -> [UInt8] {
  precondition(i >= 0 && i <= 0xFFFFFF)
  return ext([0x10, 0x07, 0x01, 0x02, 0x00, 0x01, UInt8(i & 0xFF), UInt8((i >> 8) & 0xFF), UInt8(i >> 16)])
}
func allowed(_ f: [UInt8]) -> Bool {
  if f == DUSN || f == META || f == SUPPORTED { return true }
  return f.count == 12 && Array(f.prefix(7)) == [ADDR, 0x10, 0x07, 0x01, 0x02, 0x00, 0x01]
    && f == recordFrame(Int(f[7]) | Int(f[8]) << 8 | Int(f[9]) << 16)
}

let args = CommandLine.arguments.dropFirst().filter { $0 != "--holder" }
guard let mode = args.first, ["meta", "newest", "supported"].contains(mode) else { print("see header for usage"); exit(2) }
let count = args.count > 1 ? max(1, min(Int(args[1]) ?? 1, 20)) : 1

let mgr = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
IOHIDManagerSetDeviceMatching(mgr, [kIOHIDVendorIDKey: VID, kIOHIDProductIDKey: PID,
                                    kIOHIDPrimaryUsagePageKey: 0xFF00] as CFDictionary)
IOHIDManagerScheduleWithRunLoop(mgr, CFRunLoopGetCurrent(), CFRunLoopMode.defaultMode.rawValue)
guard IOHIDManagerOpen(mgr, IOOptionBits(kIOHIDOptionsTypeNone)) == kIOReturnSuccess,
      let devs = IOHIDManagerCopyDevices(mgr) as? Set<IOHIDDevice>, devs.count == 1,
      let dev = devs.first else { print("need exactly one IQOS USB device"); exit(1) }
let product = IOHIDDeviceGetProperty(dev, kIOHIDProductKey as CFString) as? String ?? "?"
// Max report sizes include the report-ID byte.
let maxOut = IOHIDDeviceGetProperty(dev, kIOHIDMaxOutputReportSizeKey as CFString) as? Int ?? 32
let maxIn = IOHIDDeviceGetProperty(dev, kIOHIDMaxInputReportSizeKey as CFString) as? Int ?? 32
print("device: \(product) · out report \(maxOut) B · in report \(maxIn) B (incl. ID)")

// Incoming: complete frames (addr, hdr, ...) from 0x3F reports or reassembled 0x40 segments.
var frames: [[UInt8]] = []
var rawReports: [String] = []
var seg: [UInt8] = []
var gone = false
let inBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: 256)
IOHIDDeviceRegisterInputReportCallback(dev, inBuf, 256, { _, _, _, _, id, r, n in
  var d = Array(UnsafeBufferPointer(start: r, count: n))
  if d.first == UInt8(id) { d.removeFirst() }
  rawReports.append(String(format: "%02x: ", id) + hex(Array(d.prefix(Int(d.first ?? 0) + 2))))
  if id == 0x3F {
    let len = Int(d.first ?? 0)
    if len > 1, len < d.count { frames.append(Array(d[1...len])) }   // 3F 01 00 = idle
  } else if id == 0x40, d.count >= 2 {
    let len = Int(d[0]), s = d[1]
    if s & 0x80 != 0 { seg = [] }
    if len >= 1 { seg += d[2..<min(d.count, 1 + len)] }
    if s & 0x7F == 0 { frames.append(seg); seg = [] }
  }
}, nil)
IOHIDManagerRegisterDeviceRemovalCallback(mgr, { _, _, _, _ in gone = true }, nil)
func pump(_ s: Double) { CFRunLoopRunInMode(CFRunLoopMode.defaultMode, s, false) }

func send(_ f: [UInt8], match: ([UInt8]) -> Bool) -> [UInt8]? {
  guard allowed(f) else { fatalError("refusing non-whitelisted frame \(hex(f))") }
  guard f.count + 2 <= maxOut else { print("frame too long for this device's reports"); return nil }
  var out = [UInt8](repeating: 0, count: maxOut)
  out[0] = 0x3F; out[1] = UInt8(f.count)
  for (i, b) in f.enumerated() { out[2 + i] = b }
  frames.removeAll(); seg = []
  let rc = IOHIDDeviceSetReport(dev, kIOHIDReportTypeOutput, 0x3F, out, out.count)
  if rc != kIOReturnSuccess { print(String(format: "send failed 0x%08x", rc)); return nil }
  let deadline = Date().addingTimeInterval(REPLY_WAIT)
  while Date() < deadline && !gone {
    pump(0.02)
    if let r = frames.first(where: match) { return r }
  }
  return nil
}
func extOk(_ r: [UInt8]) -> Bool {
  guard r.count >= 5 else { return false }
  let c = crc16(Array(r[1..<(r.count - 2)]))
  return r[r.count - 2] == UInt8(c & 0xFF) && r[r.count - 1] == UInt8(c >> 8)
}
func u24(_ r: [UInt8], _ i: Int) -> Int { Int(r[i]) | Int(r[i + 1]) << 8 | Int(r[i + 2]) << 16 }
func u32(_ r: [UInt8], _ i: Int) -> UInt32 { UInt32(u24(r, i)) | UInt32(r[i + 3]) << 24 }

var log: [[String: Any]] = []
func note(_ what: String, _ sent: [UInt8], _ r: [UInt8]?) {
  var row: [String: Any] = ["what": what, "sent": hex(sent)]
  if let r = r { row["reply"] = hex(r); row["crc_ok"] = r[1] & 0x10 != 0 ? extOk(r) : (crc8(Array(r[1..<(r.count - 1)])) == r.last) }
  log.append(row)
  print("\(what): \(hex(sent)) -> " + (r.map(hex) ?? "no reply"))
}

let dusn = send(DUSN) { $0.count > 3 && $0[0] == 0xC0 && $0[1] & 0x80 != 0 && $0[2] == 0x00 && $0[1] & 3 == 1 }
note("serial", DUSN, dusn)
guard dusn != nil, !gone else { print("no answer to the serial read (wake the device and replug)"); exit(1) }

let isExtReply: ([UInt8]) -> Bool = { $0.count > 6 && ($0[0] == 0xC0 || $0[0] == 0x08) && $0[1] & 0x90 == 0x90 }
if mode == "supported" {
  let r = send(SUPPORTED, match: isExtReply)
  note("supported commands", SUPPORTED, r)
  if let r = r { print("  length \(r.count) · crc \(extOk(r) ? "ok" : "BAD") · error bit \(r[1] & 0x20 != 0)") }
}
let meta: [UInt8]? = mode == "supported" ? nil : send(META, match: isExtReply)
if mode != "supported" {
note("history metadata", META, meta)
}
var next: Int? = nil
if let m = meta {
  if m[1] & 0x20 != 0 { print("metadata: device error \(hex(Array(m.dropFirst(3))))") }
  else if m.count >= 12 { next = u24(m, 9); print("metadata: crc \(extOk(m) ? "ok" : "BAD") · next index u24@9 = \(next!)") }
}

if mode == "newest", let n = next, n > 0 {
  for k in 1...count where n - k >= 0 {
    let idx = n - k
    let f = recordFrame(idx)
    let r = send(f) { r in isExtReply(r) && (r[1] & 0x20 != 0 || (r.count > 10 && Array(r[7..<10]) == Array(f[7..<10]))) }
    note("record \(idx)", f, r)
    if let r = r, r[1] & 0x20 == 0 {
      print("  length \(r.count) · crc \(extOk(r) ? "ok" : "BAD") · version byte @11 = \(String(format: "%02x", r.count > 11 ? r[11] : 0))")
    }
    if gone { break }
    pump(0.1)
  }
}

let ts = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
let url = URL(fileURLWithPath: "docs/captures/usb-history-\(ts).json")
let doc: [String: Any] = ["when": ts, "device": product, "max_out": maxOut, "max_in": maxIn,
                          "mode": mode, "exchanges": log, "raw_reports": rawReports]
try! JSONSerialization.data(withJSONObject: doc, options: [.prettyPrinted, .sortedKeys]).write(to: url)
print("saved \(url.path)" + (gone ? " · DEVICE GONE" : ""))
