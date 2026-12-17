#!/usr/bin/env python3
"""Read-only test: what clears ATT error 0x90, and which read commands answer?

Background: our web app reads 0x2A24 at connect and R7 was still refused with 0x90, but
tools/serial_read.py saw the serial read succeed right after a 0x2A24 read. So either
(a) the 0x2A24 read unlocks SCP, (b) the first SCP write after subscribing always fails,
(c) some time must pass, or (d) R7/R5 are refused while the serial read isn't.

Per device, one connection:
  phase 1  subscribe SCP, then send the serial read TWICE, no 0x2A24 read yet   -> tests (b)
  phase 2  send R7 before 0x2A24                                                -> tests (d)
  phase 3  read 0x2A24, then every read command below                          -> tests (a)
Each command is sent once. Every frame is a READ (opcodes 00/01/02/07/10) from
docs/PROTOCOL.md §4. Nothing that writes a setting is sent.

Usage (Terminal.app, project folder):  .venv/bin/python tools/reads_retry.py
Output: console + docs/captures/reads-<timestamp>.json
"""
import asyncio
import json
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner

IQOS_SERVICE = "daebb240-b041-11e4-9e45-0002a5d5c51b"
SCP_CHAR = "e16c6e20-b041-11e4-a4c3-0002a5d5c51b"
MODEL_NUMBER = "00002a24-0000-1000-8000-00805f9b34fb"
SCAN_SECONDS = 12
REPLY_TIMEOUT = 2.0

SERIAL = ("serial (device)", "00C0010015")
R7 = ("R7 battery voltage", "00C00021E7")
READS = [
    SERIAL,
    ("serial (holder/inner)", "00C9010015"),
    ("R3 codentify (device)", "00C0000309"),
    ("R4 codentify (holder)", "00C9000309"),
    ("R5 firmware (device)", "00C00000000000"),
    ("R6 firmware (holder)", "00C90000000000"),
    R7,
    ("R8 telemetry", "00C91002010175D6"),
    ("R9 days used", "00C01002000438EF"),
    ("R10 brightness", "00C00223C3"),
    ("R11 vibration settings", "00C90023E9"),
    ("lock state? (reg 04 read)", "00C900041C"),
    ("R12 charge-start vibration", "00C907040400000008"),
    ("R17 smart gesture", "00C90724040000006C"),
]


def hx(b):
    return " ".join(f"{x:02X}" for x in b)


def crc8(data):
    c = 0
    for b in data:
        c ^= b
        for _ in range(8):
            c = ((c << 1) ^ 0x07) & 0xFF if c & 0x80 else (c << 1) & 0xFF
    return c


# refuse to run if a frame isn't a read opcode (bit 6 set = write)
for _label, _h in READS:
    assert bytes.fromhex(_h)[2] & 0x40 == 0, f"not a read: {_label}"


async def send(client, label, frame_hex, replies, t0, phase):
    frame = bytes.fromhex(frame_hex)
    replies.clear()
    r = {"phase": phase, "label": label, "sent": hx(frame), "t": round(time.monotonic() - t0, 2)}
    try:
        await client.write_gatt_char(SCP_CHAR, frame, response=True)
    except Exception as e:  # noqa: BLE001
        r["result"] = "0x90" if "0x90" in repr(e) else f"write error {e!r}"
        print(f"  [{phase}] {label:<28} {hx(frame):<27} -> {r['result']}")
        return r
    end = time.monotonic() + REPLY_TIMEOUT
    while time.monotonic() < end and not replies:
        await asyncio.sleep(0.05)
    await asyncio.sleep(0.3)
    r["replies"] = [hx(v) for v in replies]
    if not replies:
        r["result"] = "no reply"
    else:
        v = replies[0]
        err = len(v) > 2 and bool(v[2] & 0x20)
        crc = len(v) > 3 and crc8(v[2:-1]) == v[-1]
        r["result"] = ("error-flag reply" if err else "ok") + ("" if crc else " (crc mismatch)")
    print(f"  [{phase}] {label:<28} {hx(frame):<27} -> {r['result']}")
    for v in replies:
        print(f"        <- {hx(v)}")
    return r


async def test_device(dev, adv):
    rec = {"name": adv.local_name or dev.name, "results": []}
    print(f"\n=== {rec['name']} rssi={adv.rssi}")
    replies = []
    try:
        async with BleakClient(dev, timeout=20) as client:
            t0 = time.monotonic()
            await client.start_notify(SCP_CHAR, lambda _s, d: replies.append(bytes(d)))
            res = rec["results"]
            res.append(await send(client, *SERIAL, replies, t0, "1a"))
            res.append(await send(client, *SERIAL, replies, t0, "1b"))
            res.append(await send(client, *R7, replies, t0, "2"))
            v = await client.read_gatt_char(MODEL_NUMBER)
            print(f"  [3] read 0x2A24 = {v.decode('utf-8', 'replace')!r}")
            for label, h in READS:
                res.append(await send(client, label, h, replies, t0, "3"))
    except Exception as e:  # noqa: BLE001
        rec["error"] = repr(e)
        print(f"  ERROR {e!r}")
    return rec


async def main():
    print(f"scanning {SCAN_SECONDS}s ... (wake the device now: hold the button ~4 s)")
    found = await BleakScanner.discover(timeout=SCAN_SECONDS, return_adv=True)
    cands = [(d, a) for d, a in found.values()
             if IQOS_SERVICE in [u.lower() for u in (a.service_uuids or [])]
             or "IQOS" in (a.local_name or d.name or "").upper()]
    print(f"{len(cands)} IQOS device(s) found")
    results = [await test_device(d, a) for d, a in cands]
    out_dir = Path(__file__).resolve().parent.parent / "docs" / "captures"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = out_dir / f"reads-{stamp}.json"
    out.write_text(json.dumps({"when": stamp, "devices": results}, indent=2))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    asyncio.run(main())
