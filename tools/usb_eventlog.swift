// Read-only event-log reader over USB HID (2759:0003). docs/REGISTERS.md (event log, C9 0x09).
//
// Sends ONLY sub-id reads of register 0x09 (hard allow-list, checked before every send):
//   <addr> 05 02 <idx lo> <idx hi> 00 00 <crc8>     header 05 = read, 4-byte payload, reg 0x09
// idx 0..2 with hi = 0 are byte-identical to the app's EV0-EV2. Also the serial read
// (C0 01 00 15) once, to confirm the device. No write bit, ever.
// Stops at the first error reply, at the first missing reply, or after 3 all-zero entries.
//
// Usage (project folder):
//   swift tools/usb_eventlog.swift <name> [addr=C9] [max=0x121]
// Output: console + docs/captures/usb-eventlog-<name>-<ts>.json (gitignored).
import Foundation
import IOKit.hid

let VID = 0x2759, PID = 0x0003
let REPLY_WAIT = 1.0, GAP = 0.03
let EPOCH = Date(timeIntervalSince1970: 1262304000) // 2010-01-01 UTC

func crc8(_ b: [UInt8]) -> UInt8 {
  var c: UInt8 = 0
  for x in b { c ^= x; for _ in 0..<8 { c = c & 0x80 != 0 ? (c << 1) ^ 0x07 : c << 1 } }
  return c
}
func hex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined(separator: " ") }

let args = CommandLine.arguments.dropFirst().map { $0 }
guard let name = args.first else { print("see header for usage"); exit(2) }
let ADDR = args.count > 1 ? UInt8(args[1], radix: 16) ?? 0xC9 : 0xC9
let MAX = args.count > 2 ? min(Int(args[2].replacingOccurrences(of: "0x", with: ""), radix: 16) ?? 0x121, 0x3FF) : 0x121
precondition(ADDR == 0xC9 || ADDR == 0xC0)

let SERIAL: [UInt8] = [0xC0, 0x01, 0x00, crc8([0x01, 0x00])]
func logFrame(_ i: Int) -> [UInt8] {
  let body: [UInt8] = [0x05, 0x02, UInt8(i & 0xFF), UInt8(i >> 8), 0x00, 0x00]
  return [ADDR] + body + [crc8(body)]
}
// Matches the app's EV0 (docs: 00 C9 05 02 00 00 00 00 49) when addr = C9.
precondition(ADDR != 0xC9 || logFrame(0) == [0xC9, 0x05, 0x02, 0x00, 0x00, 0x00, 0x00, 0x49])
func allowed(_ f: [UInt8]) -> Bool {
  if f == SERIAL { return true }
  guard f.count == 8, f[0] == ADDR, f[1] == 0x05, f[2] == 0x02 else { return false }
  return f == logFrame(Int(f[3]) | Int(f[4]) << 8) && f[1] & 0x40 == 0
}

let mgr = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
IOHIDManagerSetDeviceMatching(mgr, [kIOHIDVendorIDKey: VID, kIOHIDProductIDKey: PID,
                                    kIOHIDPrimaryUsagePageKey: 0xFF00] as CFDictionary)
IOHIDManagerScheduleWithRunLoop(mgr, CFRunLoopGetCurrent(), CFRunLoopMode.defaultMode.rawValue)
guard IOHIDManagerOpen(mgr, IOOptionBits(kIOHIDOptionsTypeNone)) == kIOReturnSuccess,
      let devs = IOHIDManagerCopyDevices(mgr) as? Set<IOHIDDevice>, devs.count == 1,
      let dev = devs.first else { print("need exactly one IQOS USB device"); exit(1) }
let product = IOHIDDeviceGetProperty(dev, kIOHIDProductKey as CFString) as? String ?? "?"
let maxOut = IOHIDDeviceGetProperty(dev, kIOHIDMaxOutputReportSizeKey as CFString) as? Int ?? 32
print("device: \(product) · reading event log on \(String(format: "%02X", ADDR)) up to 0x\(String(MAX, radix: 16))")

var frames: [[UInt8]] = []
var gone = false
let inBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: 256)
IOHIDDeviceRegisterInputReportCallback(dev, inBuf, 256, { _, _, _, _, id, r, n in
  var d = Array(UnsafeBufferPointer(start: r, count: n))
  if d.first == UInt8(id) { d.removeFirst() }
  if id == 0x3F, let len = d.first.map(Int.init), len > 1, len < d.count { frames.append(Array(d[1...len])) }
}, nil)
IOHIDManagerRegisterDeviceRemovalCallback(mgr, { _, _, _, _ in gone = true }, nil)
func pump(_ s: Double) { CFRunLoopRunInMode(CFRunLoopMode.defaultMode, s, false) }

func send(_ f: [UInt8], match: ([UInt8]) -> Bool) -> [UInt8]? {
  guard allowed(f) else { fatalError("refusing non-allow-listed frame \(hex(f))") }
  var out = [UInt8](repeating: 0, count: maxOut)
  out[0] = 0x3F; out[1] = UInt8(f.count)
  for (i, b) in f.enumerated() { out[2 + i] = b }
  frames.removeAll()
  guard IOHIDDeviceSetReport(dev, kIOHIDReportTypeOutput, 0x3F, out, out.count) == kIOReturnSuccess else { return nil }
  let deadline = Date().addingTimeInterval(REPLY_WAIT)
  while Date() < deadline && !gone {
    pump(0.01)
    if let r = frames.first(where: match) { return r }
  }
  return nil
}

guard send(SERIAL, match: { $0.count > 3 && $0[0] == 0xC0 && $0[2] == 0x00 && $0[1] & 3 == 1 }) != nil else {
  print("no answer to the serial read (wake the device and replug)"); exit(1)
}
let src: UInt8 = ADDR == 0xC9 ? 0x08 : 0xC0
let fmt = DateFormatter(); fmt.dateFormat = "yyyy-MM-dd HH:mm:ss"; fmt.timeZone = TimeZone(identifier: "UTC")
var rows: [[String: Any]] = []
var zeros = 0
var stop = "reached max"
for i in 0...MAX {
  if gone { stop = "DEVICE GONE at \(i)"; break }
  let f = logFrame(i)
  guard let r = send(f, match: { $0.count >= 4 && $0[0] == src && $0[2] == 0x02 && $0[1] & 3 == 1 }) else {
    stop = "no reply at \(i)"; print("\(i): no reply"); break
  }
  var row: [String: Any] = ["i": i, "sent": hex(f), "reply": hex(r)]
  if r[1] & 0x20 != 0 { row["error"] = r.count > 4 ? Int(r[4]) : -1; rows.append(row); stop = "error at \(i)"
    print("\(i): error \(hex(Array(r.dropFirst(4))))"); break }
  let p = Array(r[3..<(r.count - 1)]) // idx, 00, u32 time, type, tail
  let crcOk = crc8(Array(r[1..<(r.count - 1)])) == r.last
  let secs = p.count >= 6 ? UInt32(p[2]) | UInt32(p[3]) << 8 | UInt32(p[4]) << 16 | UInt32(p[5]) << 24 : 0
  let type = p.count > 6 ? p[6] : 0
  row["payload"] = hex(p); row["crc_ok"] = crcOk; row["type"] = Int(type); row["device_seconds"] = Int(secs)
  rows.append(row)
  let when = secs > 365 * 86400 ? fmt.string(from: EPOCH.addingTimeInterval(Double(secs))) + " (device clock, UTC)" : "t=\(secs)s"
  print(String(format: "%3d: type %02x  ", i, type) + when + "  " + hex(p) + (crcOk ? "" : "  CRC BAD"))
  if p.dropFirst(1).allSatisfy({ $0 == 0 }) { zeros += 1; if zeros >= 3 { stop = "3 empty entries at \(i)"; break } } else { zeros = 0 }
  pump(GAP)
}
print("done: \(rows.count) entries · stopped: \(stop)")

let ts = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
let url = URL(fileURLWithPath: "docs/captures/usb-eventlog-\(name)-\(ts).json")
let doc: [String: Any] = ["when": ts, "device": product, "addr": String(format: "%02X", ADDR), "stopped": stop, "entries": rows]
try! JSONSerialization.data(withJSONObject: doc, options: [.prettyPrinted, .sortedKeys]).write(to: url)
print("saved \(url.path)")
