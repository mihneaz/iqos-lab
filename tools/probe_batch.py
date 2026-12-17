#!/usr/bin/env python3
"""Probe batch 1 (read-only): the USB-known registers, sent over BLE.

Source of the register numbers: docs/PRIOR_ART.md (iqos-scope / iqos-bar, USB, ILUMA i ONE).
Frame = 00, addr, reg & 3, reg >> 2, crc8. All six are plain register READS
(header bit 6 clear, no payload). Nothing else can be sent: hard allow-list below.

What it does, per run (one device):
  1. Waits for the named IQOS to advertise, connects, subscribes to SCP (e16c6e20).
  2. Prints the frames and waits for you to type "send".
  3. Sends each frame once, waits for the reply. A 0x90 refusal is retried once
     (the first SCP write after idle is refused, see PROTOCOL.md).
  4. Logs every raw notification with a timestamp. Long replies (the counters reply is
     ~29 bytes) arrive split over several notifications; all are kept and joined.

Usage (Terminal.app, project folder):
    .venv/bin/python tools/probe_batch.py "ILUMA ONE"
    .venv/bin/python tools/probe_batch.py ILUMA          # the charger
Output: console + docs/captures/batch1-<name>-<timestamp>.json (gitignored)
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
REPLY_WINDOW = 3.0   # idle reads take ~1.6 s
QUIET_GAP = 0.4      # stop collecting this long after the last notification


def crc8(data: bytes) -> int:
    """CRC-8/SMBUS, poly 0x07 (PROTOCOL.md §3)."""
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def read_frame(addr: int, reg: int) -> bytes:
    body = bytes([reg & 3, (reg >> 2) & 0xFF])
    return bytes([0x00, addr]) + body + bytes([crc8(body)])


# (key, label, addr, reg, documented frame). The documented hex is what was approved before sending.
BATCH = [
    ("counters", "lifetime counters", 0xC9, 0x86, "00C90221CD"),
    ("session", "last session", 0xC9, 0x85, "00C90121F2"),
    ("battery", "battery %", 0xC0, 0x90, "00C00024FC"),
    ("stick", "stick inserted", 0xC0, 0x81, "00C00120F5"),
    ("error", "error state", 0xC0, 0x82, "00C00220CA"),
    ("model", "model code", 0xC9, 0x88, "00C90022EE"),
]
ALLOWED = set()
for _k, _l, a, r, doc in BATCH:
    built = read_frame(a, r)
    assert built == bytes.fromhex(doc), (_k, built.hex())
    assert built[2] & 0x40 == 0 and len(built) == 5  # read, no payload
    ALLOWED.add(built)


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


def u16(p: bytes, i: int):
    return p[i] | p[i + 1] << 8 if len(p) >= i + 2 else None


def decode(key: str, joined: bytes, tx: bytes) -> dict:
    """Best-effort decode. Looks for a reply header matching the request register."""
    out: dict = {}
    for i in range(len(joined) - 3):
        h, reg = joined[i + 2], joined[i + 3]
        if h & 0x80 and (h & 0x03) == (tx[2] & 0x03) and reg == tx[3]:
            out["header_at"] = i
            out["header"] = hx(joined[i : i + 4])
            out["error_bit"] = bool(h & 0x20)
            p = joined[i + 4 : -1]  # drop trailing CRC
            out["payload"] = hx(p)
            out["crc_ok"] = crc8(joined[i + 2 : -1]) == joined[-1]
            if h & 0x20:
                out["error_code"] = p[0] if p else None
                return out
            if key == "counters":
                out["sticks"] = u16(p, 0)
                out["puffs"] = (u16(p, 10) | u16(p, 12) << 16) if len(p) >= 14 else u16(p, 10)
                lo, hi = u16(p, 6), u16(p, 8)
                if lo is not None and hi is not None:
                    out["usage_hours"] = round(((hi << 16) | lo) / 4 / 3600, 1)
            elif key == "session":
                out["last_duration_raw"] = u16(p, 13)
            elif key in ("battery", "error"):
                out["value"] = u16(p, 0)
            elif key == "stick":
                out["value"] = p[0] if p else None
            elif key == "model":
                out["ascii"] = p.rstrip(b"\x00").decode("ascii", "replace")
            return out
    return out


async def main():
    args = sys.argv[1:]
    if not args:
        raise SystemExit('usage: probe_batch.py "ILUMA ONE" | ILUMA')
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
    rec = {"when": when, "name": name, "results": [], "all_notifications": []}
    print(f"found {name} ({dev.address})")

    async with BleakClient(dev, timeout=20) as client:
        t0 = time.monotonic()
        inbox: list[tuple[float, bytes]] = []

        def cb(_s, data: bytearray):
            t = round(time.monotonic() - t0, 3)
            inbox.append((t, bytes(data)))
            rec["all_notifications"].append({"t": t, "hex": hx(data)})
            print(f"    RX {t:>7}s {hx(data)}")

        await client.start_notify(SCP, cb)
        print("connected, subscribed to SCP\n\nFrames to send (all reads):")
        for _k, label, _a, _r, doc in BATCH:
            print(f"  {hx(bytes.fromhex(doc))}   {label}")
        answer = await asyncio.to_thread(input, '\nType "send" to send them, anything else to quit: ')
        if answer.strip().lower() != "send":
            print("nothing sent")
            return

        for key, label, addr, reg, doc in BATCH:
            tx = bytes.fromhex(doc)
            if tx not in ALLOWED:
                raise SystemExit("refusing a frame that is not on the allow-list")
            r = {"key": key, "label": label, "tx": hx(tx), "attempts": []}
            for attempt in (1, 2):
                inbox.clear()
                print(f"\nTX {hx(tx)}  {label}" + ("  (retry)" if attempt == 2 else ""))
                a = {"attempt": attempt, "t": round(time.monotonic() - t0, 3)}
                try:
                    await client.write_gatt_char(SCP, tx, response=True)
                    a["write"] = "ok"
                except Exception as e:  # noqa: BLE001
                    a["write"] = repr(e)
                    print(f"    write failed: {e!r}")
                # collect until quiet or window over
                start = time.monotonic()
                while time.monotonic() - start < REPLY_WINDOW:
                    await asyncio.sleep(0.05)
                    if inbox and time.monotonic() - t0 - inbox[-1][0] > QUIET_GAP:
                        break
                a["rx"] = [{"t": t, "hex": hx(d)} for t, d in inbox]
                # Multi-part: first chunk has byte 0 = 01, each continuation chunk starts
                # with one extra 00 byte that is not part of the frame (CRC proves it).
                joined = b"".join(d if i == 0 else d[1:] for i, (_t, d) in enumerate(inbox))
                a["joined"] = hx(joined)
                a["decoded"] = decode(key, joined, tx) if joined else {}
                if a["decoded"]:
                    print(f"    -> {a['decoded']}")
                r["attempts"].append(a)
                refused = a["write"] != "ok"
                if not refused:
                    break
            rec["results"].append(r)
        await asyncio.sleep(1)

    safe = "".join(c if c.isalnum() else "-" for c in (name or "iqos"))
    out = Path(__file__).resolve().parent.parent / "docs" / "captures" / f"batch1-{safe}-{when}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rec, indent=2))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    asyncio.run(main())
