#!/usr/bin/env python3
"""Read-only test: ask an IQOS device for its serial number (DUSN).

Sends ONE read command, `00 C0 01 00 15` (read register 01 = DUSN), to the SCP
characteristic. The official web app sends exactly this before any cloud sync, so it
should be allowed on a device that was never activated. It changes nothing on the device.

Test sequence per device:
  1. connect, subscribe to notifications on the SCP characteristic (e16c6e20)
  2. send the serial read            -> did it answer, or ATT error 0x90?
  3. read Device Information 0x2A24  (the official app's "is it paired?" check;
                                       macOS may show a pairing prompt: click Connect)
  4. send the serial read again      -> did pairing/encryption change the answer?
  5. with --holder: also read the holder's serial (00 C9 01 00 15)

It never sends anything else. Output: console + docs/captures/serial-<timestamp>.json

Usage (from Terminal.app, project folder):
    .venv/bin/python tools/serial_read.py            # all IQOS devices found
    .venv/bin/python tools/serial_read.py --holder   # ILUMA pocket charger: also the holder
"""
import asyncio
import json
import struct
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner

IQOS_SERVICE = "daebb240-b041-11e4-9e45-0002a5d5c51b"
SCP_CHAR = "e16c6e20-b041-11e4-a4c3-0002a5d5c51b"
MODEL_NUMBER = "00002a24-0000-1000-8000-00805f9b34fb"
READ_SERIAL = {"device": bytes.fromhex("00C0010015"), "holder": bytes.fromhex("00C9010015")}
SCAN_SECONDS = 12
REPLY_TIMEOUT = 3.0


def hx(b):
    return " ".join(f"{x:02X}" for x in b)


def crc8(data):
    c = 0
    for b in data:
        c ^= b
        for _ in range(8):
            c = ((c << 1) ^ 0x07) & 0xFF if c & 0x80 else (c << 1) & 0xFF
    return c


def parse_reply(v):
    """Our reading of the response (see docs/PROTOCOL.md)."""
    if len(v) < 5:
        return {"note": "too short"}
    r = {"source": {0xC0: "device", 0x08: "holder"}.get(v[1], f"0x{v[1]:02X}"),
         "error_flag": bool(v[2] & 0x20), "crc_ok": crc8(v[2:-1]) == v[-1]}
    p = v[4:-1]
    if len(p) >= 10 and not r["error_flag"]:
        plat, prod, site, num = struct.unpack("<HHHI", p[:10])
        r["dusn"] = f"0x{plat:04x}{prod:04x}{site:04x}{num:08x}"
        r["platform_code"], r["product_code"] = plat, prod
    return r


async def scp_read(client, frame, replies, label):
    replies.clear()
    print(f"  -> {label}: {hx(frame)}")
    res = {"sent": hx(frame), "label": label}
    try:
        await client.write_gatt_char(SCP_CHAR, frame, response=True)
    except Exception as e:  # noqa: BLE001
        res["write_error"] = repr(e)
        print(f"     write refused: {e!r}")
        return res
    t_end = time.monotonic() + REPLY_TIMEOUT
    while time.monotonic() < t_end and not replies:
        await asyncio.sleep(0.05)
    await asyncio.sleep(0.3)  # collect any trailing parts
    res["replies"] = [hx(r) for r in replies]
    if not replies:
        print("     no reply within 3 s")
    for r in replies:
        parsed = parse_reply(r)
        res.setdefault("parsed", []).append(parsed)
        print(f"  <- {hx(r)}   {parsed}")
    return res


async def test_device(dev, adv, holder):
    rec = {"name": adv.local_name or dev.name, "address": dev.address, "steps": []}
    print(f"\n=== {rec['name']} ({dev.address}) rssi={adv.rssi}")
    replies = []
    try:
        async with BleakClient(dev, timeout=20) as client:
            print("  connected")
            await client.start_notify(SCP_CHAR, lambda _s, d: replies.append(bytes(d)))
            rec["steps"].append(await scp_read(client, READ_SERIAL["device"], replies,
                                               "serial, before 0x2A24"))
            try:
                v = await client.read_gatt_char(MODEL_NUMBER)
                rec["model_number"] = v.decode("utf-8", "replace")
                print(f"  0x2A24 = {rec['model_number']!r}")
            except Exception as e:  # noqa: BLE001
                rec["model_number_error"] = repr(e)
                print(f"  0x2A24 read failed: {e!r}")
            rec["steps"].append(await scp_read(client, READ_SERIAL["device"], replies,
                                               "serial, after 0x2A24"))
            if holder:
                rec["steps"].append(await scp_read(client, READ_SERIAL["holder"], replies,
                                                   "holder serial"))
    except Exception as e:  # noqa: BLE001
        rec["error"] = repr(e)
        print(f"  ERROR {e!r}")
    return rec


async def main():
    holder = "--holder" in sys.argv
    print(f"scanning {SCAN_SECONDS}s ... (wake the device now: hold the button ~4 s)")
    found = await BleakScanner.discover(timeout=SCAN_SECONDS, return_adv=True)
    cands = [(d, a) for d, a in found.values()
             if IQOS_SERVICE in [u.lower() for u in (a.service_uuids or [])]
             or "IQOS" in (a.local_name or d.name or "").upper()]
    print(f"{len(cands)} IQOS device(s) found")
    results = [await test_device(d, a, holder) for d, a in cands]
    out_dir = Path(__file__).resolve().parent.parent / "docs" / "captures"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = out_dir / f"serial-{stamp}.json"
    out.write_text(json.dumps({"when": stamp, "devices": results}, indent=2))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    asyncio.run(main())
