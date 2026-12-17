#!/usr/bin/env python3
"""Payload probe (read-only): the registers that answered "error 3" in the plain sweep,
read again with a 4-byte payload, the way [R] reads Auto Start / Pause / Smart Gesture
(header 07, payload <sub-id> 00 00 00) and charge-start vibration (07 04 04 …).

Frame = 00, addr, (reg & 3) | 0x04, reg >> 2, sub, 00, 00, 00, crc8. Header 04-07 only:
bit 6 (write) clear, bit 4 (extended) clear. Sub-ids tried: 00, 01, 02, 04 (the values
known from the 0x93 group). The full list is in tools/PAYLOAD_FRAMES.txt.

Usage (Terminal.app, project folder):
    .venv/bin/python tools/payload_probe.py "ILUMA ONE" --stage1   # the 2 safest frames
    .venv/bin/python tools/payload_probe.py "ILUMA ONE"            # all 60 (ONE targets)
    .venv/bin/python tools/payload_probe.py ILUMA --charger        # 72 (charger targets)
Output: console summary + docs/captures/payload-<name>-<timestamp>.json (gitignored)
"""
import asyncio
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner

IQOS_SERVICE = "daebb240-b041-11e4-9e45-0002a5d5c51b"
SCP = "e16c6e20-b041-11e4-a4c3-0002a5d5c51b"
WAIT_SECONDS = 60
REPLY_WINDOW = 2.5
QUIET_GAP = 0.3
# Registers that gave error 3 on the ILUMA ONE sweep (2026-12-13, docs/REGISTERS.md).
TARGETS = {
    0xC0: (0x05, 0x09, 0x0D, 0x0E, 0x0F, 0x13, 0x15),
    0xC9: (0x05, 0x09, 0x0A, 0x0D, 0x0E, 0x15, 0x89),
}
SUBS = (0x00, 0x01, 0x02, 0x04)


def crc8(data: bytes) -> int:
    """CRC-8/SMBUS, poly 0x07 (PROTOCOL.md §3)."""
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def read_frame(addr: int, reg: int, sub: int) -> bytes:
    body = bytes([(reg & 3) | 0x04, (reg >> 2) & 0xFF, sub, 0, 0, 0])
    return bytes([0x00, addr]) + body + bytes([crc8(body)])


FRAMES = [(a, r, read_frame(a, r, s)) for a, regs in TARGETS.items() for r in regs for s in SUBS]
# C9 0x89 answered sub 03 in stage 1: try the rest of 00-07 there too.
FRAMES += [(0xC9, 0x89, read_frame(0xC9, 0x89, s)) for s in (0x03, 0x05, 0x06, 0x07)]

# ILUMA charger (M0001): registers that gave error 3 in its own sweep (docs/REGISTERS.md).
# C9 0x93 is [R]'s 0x24 settings group (sub 01 Auto Start, 02 Pause, 04 Smart Gesture),
# C9 0x13 holds charge-start vibration (sub 04). Error-4 registers stay excluded.
CHARGER_TARGETS = {
    0xC0: (0x05, 0x0D, 0x0E, 0x0F, 0x15, 0x8B),
    0xC9: (0x05, 0x08, 0x09, 0x0A, 0x0D, 0x0E, 0x0F, 0x13, 0x14, 0x15, 0x93),
}
CHARGER_FRAMES = [
    (a, r, read_frame(a, r, s)) for a, regs in CHARGER_TARGETS.items() for r in regs for s in SUBS
]
CHARGER_FRAMES += [(0xC9, 0x93, read_frame(0xC9, 0x93, s)) for s in (0x03, 0x05, 0x06, 0x07)]
# sanity: the three known settings reads come out byte-identical to [R]'s R15/R16/R17 / R12
_known = {f for _a, _r, f in CHARGER_FRAMES}
for _hex in ("00C9072401000000" "22", "00C9072402000000" "18", "00C9072404000000" "6C", "00C9070404000000" "08"):
    assert bytes.fromhex(_hex) in _known, _hex
if "--charger" in sys.argv:
    FRAMES = CHARGER_FRAMES
# Stage 1: two frames that mirror known reads exactly.
#   C0 reg 0x13 sub 04 = R12 charge-start vibration read form (R12 asks C9).
#   C9 reg 0x89 sub 03 = R13 FlexPuff read form (R13 asks D2).
STAGE1 = [(0xC0, 0x13, read_frame(0xC0, 0x13, 0x04)), (0xC9, 0x89, read_frame(0xC9, 0x89, 0x03))]
assert STAGE1[0][2] == bytes.fromhex("00C0070404000000" "08")
assert STAGE1[1][2][2:] == bytes.fromhex("0522030000" "0017")  # same body + CRC as R13
if "--stage1" in sys.argv:
    FRAMES = STAGE1
for _a, _r, f in FRAMES:  # hard rule: reads only (header 04-07), 4-byte payload
    assert len(f) == 9 and f[0] == 0 and 0x04 <= f[2] <= 0x07, f.hex()
ALLOWED = {f for _a, _r, f in FRAMES}


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


def join(chunks):
    return b"".join(d if i == 0 else d[1:] for i, d in enumerate(chunks))


def classify(tx: bytes, j: bytes) -> str:
    if len(j) < 5:
        return "no reply"
    if not (j[2] & 0x80) or (j[2] & 3) != (tx[2] & 3) or j[3] != tx[3]:
        return "other frame"
    if crc8(j[2:-1]) != j[-1]:
        return "bad crc"
    return f"error {j[4]}" if j[2] & 0x20 else "data"


async def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit('usage: payload_probe.py "ILUMA ONE"')
    if "--list" in args:
        for a, r, f in FRAMES:
            print(f"{hx(f)}   {a:02X} reg 0x{r:02X} sub {f[4]:02X}")
        return
    name_filter = args[0].upper()
    print(f"waiting up to {WAIT_SECONDS}s for {name_filter} (short press to wake) ...")
    found = asyncio.get_event_loop().create_future()

    def on_adv(dev, adv):
        name = (adv.local_name or dev.name or "").upper()
        if name in (name_filter, f"IQOS {name_filter}") and not found.done():
            found.set_result((dev, adv))

    async with BleakScanner(on_adv):
        dev, adv = await asyncio.wait_for(found, WAIT_SECONDS)
    name = adv.local_name or dev.name
    when = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    rec = {"when": when, "name": name, "results": []}
    safe = "".join(c if c.isalnum() else "-" for c in (name or "iqos"))
    out = Path(__file__).resolve().parent.parent / "docs" / "captures" / f"payload-{safe}-{when}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    print(f"found {name} ({dev.address})")

    async with BleakClient(dev, timeout=20) as client:
        t0 = time.monotonic()
        inbox: list[bytes] = []
        last = [0.0]

        def cb(_s, data: bytearray):
            inbox.append(bytes(data))
            last[0] = time.monotonic()

        await client.start_notify(SCP, cb)
        print(f"connected. {len(FRAMES)} reads with a 4-byte payload (full list: tools/PAYLOAD_FRAMES.txt)")
        print(f"first {hx(FRAMES[0][2])}, last {hx(FRAMES[-1][2])}")
        answer = await asyncio.to_thread(input, 'Type "send" to start, anything else to quit: ')
        if answer.strip().lower() != "send":
            print("nothing sent")
            return
        counts: dict[str, int] = {}
        for addr, reg, tx in FRAMES:
            if tx not in ALLOWED:
                raise SystemExit("refusing a frame that is not on the allow-list")
            r = {"addr": f"{addr:02X}", "reg": f"0x{reg:02X}", "sub": f"{tx[4]:02X}", "tx": hx(tx)}
            for attempt in (1, 2):
                if not client.is_connected:
                    break
                inbox.clear()
                try:
                    await client.write_gatt_char(SCP, tx, response=True)
                    r["write"] = "ok"
                except Exception as e:  # noqa: BLE001
                    r["write"] = repr(e)
                    continue  # 0x90 after idle: retry once
                start = time.monotonic()
                while time.monotonic() - start < REPLY_WINDOW:
                    await asyncio.sleep(0.03)
                    if inbox and time.monotonic() - last[0] > QUIET_GAP:
                        break
                break
            j = join(inbox)
            r["rx"] = [hx(c) for c in inbox]
            r["result"] = classify(tx, j) if r.get("write") == "ok" else "write refused"
            if r["result"] == "data":
                r["payload"] = hx(j[4:-1])
            counts[r["result"]] = counts.get(r["result"], 0) + 1
            rec["results"].append(r)
            print(f"  {addr:02X} reg 0x{reg:02X} sub {tx[4]:02X}  {r['result']:<12} {r.get('payload', ' | '.join(r['rx']))}")
            out.write_text(json.dumps(rec, indent=2))  # keep partial results
            if not client.is_connected:
                print("disconnected, stopping")
                break
        rec["summary"] = counts
        print(f"\nsummary: {counts}  ({round(time.monotonic() - t0)} s)")
    out.write_text(json.dumps(rec, indent=2))
    print(f"saved {out}")


if __name__ == "__main__":
    asyncio.run(main())
