#!/usr/bin/env python3
"""Decode an IQOS BLE capture into a readable list of GATT writes/notifications.

Input: a Bluetooth HCI capture from either
  - Apple PacketLogger (.pklg)  -- iPhone live trace or Mac trace, or
  - Android HCI snoop log (btsnoop_hci.log, "btsnoop" format).

It needs nothing but the Python 3 standard library and never talks to a device.

Output (stdout): one line per ATT operation on the IQOS core service, e.g.

    12.345  APP->DEV  WRITE   e16c6e20 SCP-ctl   00 C0 00 21 E7      | a=C0 op=00 reg=21 crc8 ok
    12.391  DEV->APP  NOTIFY  ecdfa4c0 status    00 C0 88 21 ...     | a=C0 op=88 reg=21 crc8 ok

plus a summary of distinct request frames and pairing (SMP) activity.
With --jsonl FILE every ATT event is also written as JSON lines (for test fixtures;
captures may contain serial numbers, keep them in docs/captures/ which is gitignored).

The SCP annotation ("a= op= reg= crc8") applies OUR working hypothesis from
docs/PROTOCOL.md section 3. It is a guess to be confirmed or refuted by the capture,
so the raw hex is always printed in full.

Usage:
    python3 tools/decode_capture.py docs/captures/activation.pklg
    python3 tools/decode_capture.py capture.pklg --all          # every ATT op, any service
    python3 tools/decode_capture.py capture.pklg --jsonl out.jsonl
    python3 tools/decode_capture.py --selftest
"""
import argparse
import json
import struct
import sys

SUFFIX = "-11e4-"  # every IQOS vendor UUID has this group (…-b041-11e4-…-0002a5d5c51b)
KNOWN = {
    "daebb240": "IQOS-svc",
    "e16c6e20": "SCP-ctl",
    "ecdfa4c0": "status",
    "f8a54120": "battery",
    "fe272aa0": "fe272aa0",
    "04941060": "04941060",
    "15c32c40": "15c32c40",
}

ATT_OPS = {
    0x01: "ERROR", 0x02: "MTU_REQ", 0x03: "MTU_RSP",
    0x04: "FIND_INFO_REQ", 0x05: "FIND_INFO_RSP",
    0x08: "READ_TYPE_REQ", 0x09: "READ_TYPE_RSP",
    0x0A: "READ", 0x0B: "READ_RSP", 0x0C: "READ_BLOB", 0x0D: "READ_BLOB_RSP",
    0x10: "READ_GROUP_REQ", 0x11: "READ_GROUP_RSP",
    0x12: "WRITE", 0x13: "WRITE_RSP", 0x16: "PREP_WRITE", 0x17: "PREP_WRITE_RSP",
    0x18: "EXEC_WRITE", 0x19: "EXEC_WRITE_RSP",
    0x1B: "NOTIFY", 0x1D: "INDICATE", 0x1E: "CONFIRM", 0x52: "WRITE_CMD",
}
# opcodes whose first two bytes after the opcode are an attribute handle
HANDLE_OPS = {0x0A, 0x0C, 0x12, 0x16, 0x1B, 0x1D, 0x52}


def hx(b):
    return " ".join(f"{x:02X}" for x in b)


def uuid_str(raw):
    """Little-endian UUID bytes (2 or 16) -> lowercase string."""
    if len(raw) == 2:
        return f"0000{struct.unpack('<H', raw)[0]:04x}-0000-1000-8000-00805f9b34fb"
    h = raw[::-1].hex()
    return f"{h[0:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def short(uuid):
    head = uuid[:8]
    if SUFFIX in uuid:
        return head
    if uuid.endswith("-0000-1000-8000-00805f9b34fb"):
        return "0x" + uuid[4:8]
    return head


# --- our own framing hypothesis (docs/PROTOCOL.md §3) -------------------------

def crc8(data, poly=0x07):
    c = 0
    for b in data:
        c ^= b
        for _ in range(8):
            c = ((c << 1) ^ poly) & 0xFF if c & 0x80 else (c << 1) & 0xFF
    return c


def crc16(data, poly=0x755B):
    c = 0
    for b in data:
        c ^= b << 8
        for _ in range(8):
            c = ((c << 1) ^ poly) & 0xFFFF if c & 0x8000 else (c << 1) & 0xFFFF
    return c


def scp_note(v):
    if len(v) < 5:
        return ""
    parts = [f"f={v[0]:02X} a={v[1]:02X} op={v[2]:02X} reg={v[3]:02X}"]
    if crc8(v[2:-1]) == v[-1]:
        parts.append("crc8 ok")
    elif len(v) >= 6 and crc16(v[2:-2]) == struct.unpack(">H", v[-2:])[0]:
        parts.append("crc16 ok")
    else:
        parts.append("crc ?")
    return " ".join(parts)


# --- capture file readers ------------------------------------------------------
# Each yields (timestamp_seconds, direction, kind, payload) where direction is
# "out" (host -> controller, i.e. phone/Mac sending) or "in", and kind is
# "acl", "cmd" or "evt".

def read_pklg(buf):
    # Record: u32 length (covers ts+type+data), u64 timestamp, u8 type, data.
    # Files exist in both byte orders; pick the one whose first length is sane.
    le = struct.unpack("<I", buf[:4])[0]
    be = struct.unpack(">I", buf[:4])[0]
    order = "<" if 9 <= le <= len(buf) and (be > len(buf) or le <= be) else ">"
    pos, t0 = 0, None
    while pos + 13 <= len(buf):
        (ln,) = struct.unpack(order + "I", buf[pos:pos + 4])
        if ln < 9 or pos + 4 + ln > len(buf):
            break
        ts_raw = struct.unpack(order + "Q", buf[pos + 4:pos + 12])[0]
        ts = (ts_raw >> 32) + (ts_raw & 0xFFFFFFFF) / 1e6  # secs:usecs
        typ = buf[pos + 12]
        data = buf[pos + 13:pos + 4 + ln]
        pos += 4 + ln
        t0 = ts if t0 is None else t0
        kind = {0x00: ("out", "cmd"), 0x01: ("in", "evt"),
                0x02: ("out", "acl"), 0x03: ("in", "acl")}.get(typ)
        if kind:
            yield ts - t0, kind[0], kind[1], data


def read_btsnoop(buf):
    if buf[:8] != b"btsnoop\0":
        raise ValueError("not a btsnoop file")
    (dlt,) = struct.unpack(">I", buf[12:16])
    pos, t0 = 16, None
    while pos + 24 <= len(buf):
        _orig, incl, flags, _drops, ts = struct.unpack(">IIIIq", buf[pos:pos + 24])
        data = buf[pos + 24:pos + 24 + incl]
        pos += 24 + incl
        sec = ts / 1e6
        t0 = sec if t0 is None else t0
        direction = "in" if flags & 1 else "out"
        if dlt == 1002:  # H4: first byte is packet type
            ptype, data = data[0], data[1:]
            kind = {1: "cmd", 2: "acl", 4: "evt"}.get(ptype)
        else:  # 1001 = unencapsulated; flag bit1 = command/event
            kind = ("cmd" if direction == "out" else "evt") if flags & 2 else "acl"
        if kind:
            yield sec - t0, direction, kind, data


def open_capture(path):
    with open(path, "rb") as f:
        buf = f.read()
    return read_btsnoop(buf) if buf[:8] == b"btsnoop\0" else read_pklg(buf)


# --- L2CAP reassembly + ATT decoding --------------------------------------------

def l2cap_frames(records):
    """Yield (ts, direction, cid, payload) for complete L2CAP frames."""
    partial = {}  # (conn handle, direction) -> [ts, cid, needed, bytes]
    for ts, d, kind, data in records:
        if kind == "evt" and data[:1] == b"\x05":   # disconnect: drop partials
            partial.clear()
        if kind != "acl" or len(data) < 4:
            continue
        hf, dlen = struct.unpack("<HH", data[:4])
        conn, pb = hf & 0x0FFF, (hf >> 12) & 0x3
        body = data[4:4 + dlen]
        key = (conn, d)
        if pb == 0x1:  # continuation
            if key in partial:
                p = partial[key]
                p[3] += body
                if len(p[3]) >= p[2]:
                    yield p[0], d, p[1], bytes(p[3][:p[2]])
                    del partial[key]
            continue
        if len(body) < 4:
            continue
        ln, cid = struct.unpack("<HH", body[:4])
        payload = body[4:]
        if len(payload) >= ln:
            yield ts, d, cid, bytes(payload[:ln])
        else:
            partial[key] = [ts, cid, ln, bytearray(payload)]


class Gatt:
    """Builds handle -> UUID from the discovery traffic seen in the capture."""

    def __init__(self):
        self.char = {}      # value handle -> uuid
        self.cccd = {}      # cccd handle -> uuid of owning characteristic
        self.services = []  # (start, end, uuid)
        self.pending = None

    def learn(self, d, op, p):
        if d == "out" and op in (0x08, 0x10, 0x04):
            self.pending = (op, p)
            return
        if d != "in" or not self.pending:
            return
        req, rp = self.pending
        if op == 0x09 and req == 0x08 and rp[4:] == b"\x03\x28":  # char declarations
            n = p[0]
            for i in range(1, len(p) - n + 1, n):
                e = p[i:i + n]
                self.char[struct.unpack("<H", e[3:5])[0]] = uuid_str(e[5:])
        elif op == 0x11 and req == 0x10:  # primary services
            n = p[0]
            for i in range(1, len(p) - n + 1, n):
                e = p[i:i + n]
                s, en = struct.unpack("<HH", e[:4])
                self.services.append((s, en, uuid_str(e[4:])))
        elif op == 0x05 and req == 0x04:  # descriptors
            fmt, step = p[0], (4 if p[0] == 1 else 18)
            for i in range(1, len(p) - step + 1, step):
                h = struct.unpack("<H", p[i:i + 2])[0]
                if p[i + 2:i + step] == b"\x02\x29":
                    owner = max((v for v in self.char if v < h), default=None)
                    if owner is not None:
                        self.cccd[h] = self.char[owner]

    def name(self, h):
        if h in self.char:
            return self.char[h]
        if h in self.cccd:
            return self.cccd[h] + " (CCCD)"
        return None


def decode(path, show_all=False, jsonl=None):
    gatt = Gatt()
    out = open(jsonl, "w") if jsonl else None
    last_read = {}
    requests, smp, mtu, errors = {}, 0, None, []
    for ts, d, cid, p in l2cap_frames(open_capture(path)):
        if cid == 0x0006:
            smp += 1
            print(f"{ts:9.3f}  {'APP->DEV' if d == 'out' else 'DEV->APP'}  SMP     "
                  f"pairing/bonding pdu code=0x{p[0]:02X}")
            continue
        if cid != 0x0004 or not p:
            continue
        op, body = p[0], p[1:]
        gatt.learn(d, op, body)
        if op in (0x02, 0x03):
            mtu = struct.unpack("<H", body[:2])[0]
        handle, value, uuid = None, b"", None
        if op in HANDLE_OPS and len(body) >= 2:
            handle = struct.unpack("<H", body[:2])[0]
            value = body[4:] if op == 0x16 else body[2:]
            uuid = gatt.name(handle)
            if op in (0x0A, 0x0C):
                last_read[d] = handle
        elif op in (0x0B, 0x0D):
            handle = last_read.get("out")
            uuid = gatt.name(handle) if handle is not None else None
            value = body
        elif op == 0x01:
            req, eh, code = body[0], struct.unpack("<H", body[1:3])[0], body[3]
            errors.append((ts, eh, code))
            handle, uuid = eh, gatt.name(eh)
            value = bytes([req, code])
        iqos = uuid is not None and SUFFIX in uuid
        if not (show_all or iqos or (op == 0x01)):
            continue
        if handle is None and not show_all:
            continue
        label = KNOWN.get(uuid[:8], "") if uuid else ""
        uid = short(uuid) if uuid else (f"h=0x{handle:04X}" if handle is not None else "-")
        arrow = "APP->DEV" if d == "out" else "DEV->APP"
        if op == 0x01:
            note = f"ATT error 0x{value[1]:02X} on request {ATT_OPS.get(value[0], hex(value[0]))}"
            shown = ""
        else:
            note = scp_note(value) if iqos and "CCCD" not in (uuid or "") else ""
            shown = hx(value)
        print(f"{ts:9.3f}  {arrow}  {ATT_OPS.get(op, f'0x{op:02X}'):<8}{uid:<9} "
              f"{label:<9} {shown}" + (f"   | {note}" if note else ""))
        if d == "out" and op in (0x12, 0x52, 0x16) and iqos:
            requests.setdefault((uid, value), 0)
            requests[(uid, value)] += 1
        if out:
            out.write(json.dumps({"t": round(ts, 6), "dir": arrow, "op": ATT_OPS.get(op, op),
                                  "handle": handle, "uuid": uuid, "hex": value.hex()}) + "\n")
    print("\n--- summary ---")
    print(f"handles learned from discovery: {len(gatt.char)}"
          + ("" if gatt.char else "  (none: phone used cached GATT; uuids shown as handles,"
             " re-run with --all and match by order)"))
    for h, u in sorted(gatt.char.items()):
        if SUFFIX in u:
            print(f"  0x{h:04X} -> {u}  {KNOWN.get(u[:8], '')}")
    print(f"MTU exchanged: {mtu}")
    print(f"SMP (pairing) PDUs: {smp}")
    print(f"ATT errors: {len(errors)}" + "".join(
        f"\n  t={t:.3f} handle=0x{h:04X} code=0x{c:02X}" for t, h, c in errors))
    print(f"distinct writes to IQOS characteristics: {len(requests)}")
    for (uid, v), n in sorted(requests.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        print(f"  {n:3}x  {uid:<9} {hx(v)}   | {scp_note(v)}")
    if out:
        out.close()


# --- self test: synthesise a tiny pklg file and decode it ----------------------

def _selftest():
    import os
    import tempfile

    def acl(direction, att, conn=0x40):
        l2 = struct.pack("<HH", len(att), 4) + att
        return (0x02 if direction == "out" else 0x03,
                struct.pack("<HH", conn | 0x2000, len(l2)) + l2)

    def u128(u):
        return bytes.fromhex(u.replace("-", ""))[::-1]

    scp_h = 0x0010
    pkts = [
        acl("out", bytes([0x08]) + struct.pack("<HH", 1, 0xFFFF) + b"\x03\x28"),
        acl("in", bytes([0x09, 21]) + struct.pack("<HBH", 0x000F, 0x1A, scp_h)
            + u128("e16c6e20-b041-11e4-a4c3-0002a5d5c51b")),
        acl("out", bytes([0x12]) + struct.pack("<H", scp_h) + bytes.fromhex("00C00021E7")),
        acl("in", bytes([0x01, 0x12]) + struct.pack("<H", scp_h) + b"\x90"),
        acl("in", bytes([0x1B]) + struct.pack("<H", scp_h) + bytes.fromhex("00C0882102D20F")),
    ]
    blob = b""
    for i, (typ, data) in enumerate(pkts):
        rec = struct.pack(">QB", (1000 + i) << 32, typ) + data
        blob += struct.pack(">I", len(rec)) + rec
    fd, path = tempfile.mkstemp(suffix=".pklg")
    os.write(fd, blob)
    os.close(fd)
    decode(path)
    os.unlink(path)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("capture", nargs="?")
    ap.add_argument("--all", action="store_true", help="show every ATT op, not just IQOS ones")
    ap.add_argument("--jsonl", help="also write events as JSON lines to this file")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest:
        _selftest()
    elif a.capture:
        decode(a.capture, a.all, a.jsonl)
    else:
        ap.print_help()
        sys.exit(1)
