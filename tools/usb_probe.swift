// Read-only register probe over USB HID (2759:0003, report 0x3F). docs/USB.md
//
// Every frame is a plain register read: addr, reg & 3, reg >> 2, crc8. Header byte is
// 00-03 only: no write bit, no payload, no extended frame. Nothing else is ever sent.
//
// WARNING: research tool. Register 0x002 rebooted an ORIGINAL ONE (M0011) and dropped a DUO's
// link, so sweeps skip it. Plain reads can still restart older firmware.
//
// Usage (project folder):
//   swift tools/usb_probe.swift sweep <name> <addr> <from> <to>        e.g. sweep DUO C0 A0 3FF
//   swift tools/usb_probe.swift snapshot <name> <rounds> <secs> <addr:reg,reg,...> [...]
// Output: console + docs/captures/usb-<mode>-<name>-<ts>.json (gitignored).
// Stops (and says where) if the device disappears, e.g. a firmware reboot.
import Foundation
import IOKit.hid

let VID = 0x2759, PID = 0x0003, REPORT_ID: UInt8 = 0x3F
let REPLY_WAIT = 0.25, GAP = 0.02

func crc8(_ b: [UInt8]) -> UInt8 {
  var c: UInt8 = 0
  for x in b { c ^= x; for _ in 0..<8 { c = c & 0x80 != 0 ? (c << 1) ^ 0x07 : c << 1 } }
  return c
}
func readFrame(_ addr: UInt8, _ reg: Int) -> [UInt8] {
  precondition(reg >= 0 && reg <= 0x3FF)
  let body: [UInt8] = [UInt8(reg & 3), UInt8(reg >> 2)]
  precondition(body[0] <= 3) // never a write/extended/payload header
  return [addr] + body + [crc8(body)]
}
func hex(_ b: [UInt8]) -> String { b.map { String(format: "%02x", $0) }.joined(separator: " ") }

let args = CommandLine.arguments.dropFirst().map { $0 }
guard args.count >= 2 else { print("see header for usage"); exit(2) }
let mode = args[0], name = args[1]

// Plan: list of (addr, reg) per round.
var plan: [(UInt8, Int)] = []
var rounds = 1, roundGap = 0.0
if mode == "sweep", args.count == 5, let a = UInt8(args[2], radix: 16),
   let f = Int(args[3], radix: 16), let t = Int(args[4], radix: 16), f <= t, t <= 0x3FF {
  plan = (f...t).filter { $0 != 0x002 }.map { (a, $0) }
} else if mode == "snapshot", args.count >= 5, let r = Int(args[2]), let s = Double(args[3]) {
  rounds = r; roundGap = s
  for spec in args[4...] {
    let p = spec.split(separator: ":")
    guard p.count == 2, let a = UInt8(p[0], radix: 16) else { print("bad spec \(spec)"); exit(2) }
    for x in p[1].split(separator: ",") {
      guard let reg = Int(x, radix: 16), reg <= 0x3FF else { print("bad reg \(x)"); exit(2) }
      plan.append((a, reg))
    }
  }
} else { print("bad arguments"); exit(2) }

let mgr = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
IOHIDManagerSetDeviceMatching(mgr, [kIOHIDVendorIDKey: VID, kIOHIDProductIDKey: PID,
                                    kIOHIDPrimaryUsagePageKey: 0xFF00] as CFDictionary)
IOHIDManagerScheduleWithRunLoop(mgr, CFRunLoopGetCurrent(), CFRunLoopMode.defaultMode.rawValue)
guard IOHIDManagerOpen(mgr, IOOptionBits(kIOHIDOptionsTypeNone)) == kIOReturnSuccess,
      let devs = IOHIDManagerCopyDevices(mgr) as? Set<IOHIDDevice>, devs.count == 1,
      let dev = devs.first else { print("need exactly one IQOS USB device"); exit(1) }
let product = IOHIDDeviceGetProperty(dev, kIOHIDProductKey as CFString) as? String ?? "?"
print("device: \(product)")

var inbox: [[UInt8]] = []
var gone = false
let inBuf = UnsafeMutablePointer<UInt8>.allocate(capacity: 64)
IOHIDDeviceRegisterInputReportCallback(dev, inBuf, 64, { _, _, _, _, _, r, n in
  let d = Array(UnsafeBufferPointer(start: r, count: n))
  // hidapi-style buffer may or may not include the ID; normalise to body only.
  inbox.append(d.first == 0x3F && n == 32 ? Array(d.dropFirst()) : d)
}, nil)
IOHIDManagerRegisterDeviceRemovalCallback(mgr, { _, _, _, _ in gone = true }, nil)
func pump(_ s: Double) { CFRunLoopRunInMode(CFRunLoopMode.defaultMode, s, false) }

let t0 = Date()
var results: [[String: Any]] = []
var stoppedAt: String? = nil

outer: for round in 0..<rounds {
  if round > 0 { pump(roundGap) }
  for (addr, reg) in plan {
    if gone { stoppedAt = String(format: "%02X 0x%03X", addr, reg); break outer }
    let f = readFrame(addr, reg)
    var out = [UInt8](repeating: 0, count: 32)
    out[0] = REPORT_ID; out[1] = UInt8(f.count)
    for (i, b) in f.enumerated() { out[2 + i] = b }
    inbox.removeAll()
    let sentAt = Date().timeIntervalSince(t0)
    let rc = IOHIDDeviceSetReport(dev, kIOHIDReportTypeOutput, CFIndex(REPORT_ID), out, out.count)
    var reply: [UInt8]? = nil
    let deadline = Date().addingTimeInterval(REPLY_WAIT)
    while reply == nil && Date() < deadline && !gone {
      pump(0.01)
      for body in inbox {
        let len = Int(body.first ?? 0)
        guard len > 0, len < body.count else { continue }
        let frame = Array(body[1...len])
        // same source, same register (header low bits + reg byte)
        if frame.count >= 3, frame[2] == f[2], frame[1] & 0x03 == f[1] { reply = frame; break }
      }
    }
    var row: [String: Any] = ["round": round, "addr": String(format: "%02X", addr),
                              "reg": String(format: "0x%03X", reg), "t": sentAt,
                              "sent": hex(f)]
    if rc != kIOReturnSuccess { row["send_error"] = String(format: "0x%08x", rc) }
    if let r = reply {
      row["reply"] = hex(r)
      let err = r[1] & 0x20 != 0
      if err { row["error"] = r.count > 3 ? Int(r[3]) : -1 }
      print(String(format: "%7.2f r%d %02X 0x%03X -> ", sentAt, round, addr, reg) + hex(r) + (err ? "  [error]" : ""))
    } else if rc != kIOReturnSuccess {
      print(String(format: "%7.2f r%d %02X 0x%03X send failed", sentAt, round, addr, reg))
    }
    results.append(row)
    pump(GAP)
  }
}
if gone && stoppedAt == nil { stoppedAt = "after last read" }
let answered = results.filter { $0["reply"] != nil }.count
print("done: \(results.count) reads, \(answered) replies" + (stoppedAt.map { ", DEVICE GONE at \($0)" } ?? ""))

let ts = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "")
let safe = name.replacingOccurrences(of: " ", with: "-")
let url = URL(fileURLWithPath: "docs/captures/usb-\(mode)-\(safe)-\(ts).json")
let doc: [String: Any] = ["when": ISO8601DateFormatter().string(from: t0), "device": product,
                          "mode": mode, "args": Array(args), "stopped_at": stoppedAt ?? NSNull(),
                          "reads": results]
try! JSONSerialization.data(withJSONObject: doc, options: [.prettyPrinted, .sortedKeys]).write(to: url)
print("saved \(url.path)")
