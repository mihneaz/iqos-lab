#!/usr/bin/env python3
"""History probe over BLE (read-only). docs/PROTOCOL.md "Extended reads".

Sends ONLY these frames (hard allow-list), in this order:
  00 C0 01 00 15                       serial (known-good control: proves the link answers)
  00 C0 10 02 01 01 75 D6              history metadata, extended id 01 01, on C0
  00 C0 10 07 01 02 00 01 <idx> <crc>  newest history record, only if the metadata answered
A 0x90 refusal is retried once (first SCP write after idle, PROTOCOL.md). Multi-part replies
are joined (first chunk starts 01, continuation chunks carry one extra leading 00).

Usage (Terminal.app, project folder):
    .venv/bin/python tools/ble_history.py "ILUMA ONE"
    .venv/bin/python tools/ble_history.py charger            nameless ILUMA charger (M0001), by service UUID
    add --holder to send the history reads to C9 (holder) instead of C0
Output: console + docs/captures/ble-history-<name>-<timestamp>.json (gitignored)
"""
import asyncio
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner

SCP = "e16c6e20-b041-11e4-a4c3-0002a5d5c51b"
WAIT_SECONDS = 60
REPLY_WINDOW = 4.0
QUIET_GAP = 0.5


def crc8(data: bytes) -> int:
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def crc16(data: bytes) -> int:
    crc = 0
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x755B) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


CORE_SVC = "daebb240-b041-11e4-9e45-0002a5d5c51b"
ADDR = 0xC9 if "--holder" in sys.argv else 0xC0


def ext(body: bytes) -> bytes:
    c = crc16(body)
    return bytes([0x00, ADDR]) + body + bytes([c & 0xFF, c >> 8])


SERIAL = bytes.fromhex("00C0010015")
META = ext(bytes([0x10, 0x02, 0x01, 0x01]))
assert ADDR == 0xC9 or META == bytes.fromhex("00C010020101" "75D6"), META.hex()


def record(i: int) -> bytes:
    assert 0 <= i <= 0xFFFFFF
    return ext(bytes([0x10, 0x07, 0x01, 0x02, 0x00, 0x01, i & 0xFF, (i >> 8) & 0xFF, i >> 16]))


def allowed(f: bytes) -> bool:
    if f in (SERIAL, META):
        return True
    return len(f) == 13 and f[:8] == bytes([0x00, ADDR]) + bytes.fromhex("100701020001") and f == record(
        f[8] | f[9] << 8 | f[10] << 16
    )


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


async def main():
    if len(sys.argv) < 2:
        raise SystemExit('usage: ble_history.py "ILUMA ONE"')
    want = [a for a in sys.argv[1:] if a != "--holder"][0].upper()
    print(f"waiting up to {WAIT_SECONDS}s for {want} (short press to wake) ...")
    found = asyncio.get_event_loop().create_future()
    seen: set[str] = set()

    def on_adv(dev, adv):
        name = (adv.local_name or dev.name or "").upper()
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        if CORE_SVC in uuids or "IQOS" in name or "ILUMA" in name:
            if dev.address not in seen:
                seen.add(dev.address)
                print(f"  seen: {name or '(no name)'} {dev.address[:8]} svc={CORE_SVC in uuids} rssi={adv.rssi}")
        # Charger: any IQOS advert that isn't the ILUMA ONE (its name may be empty or cached by macOS).
        is_charger = want == "CHARGER" and (CORE_SVC in uuids or "ILUMA" in name) and "ONE" not in name
        hit = is_charger or name in (want, f"IQOS {want}")
        if hit and not found.done():
            found.set_result((dev, adv))

    async with BleakScanner(on_adv):
        dev, adv = await asyncio.wait_for(found, WAIT_SECONDS)
    name = adv.local_name or dev.name or ("ILUMA charger" if want == "CHARGER" else None)
    if ADDR == 0xC9:
        name = f"{name} holder"
    when = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    rec = {"when": when, "name": name, "exchanges": [], "all_notifications": []}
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

        async def send(label: str, tx: bytes) -> bytes:
            if not allowed(tx):
                raise SystemExit("refusing a frame that is not on the allow-list")
            ex = {"label": label, "tx": hx(tx), "attempts": []}
            joined = b""
            for attempt in (1, 2):
                inbox.clear()
                print(f"\nTX {hx(tx)}  {label}" + ("  (retry)" if attempt == 2 else ""))
                a = {"attempt": attempt}
                try:
                    await client.write_gatt_char(SCP, tx, response=True)
                    a["write"] = "ok"
                except Exception as e:  # noqa: BLE001
                    a["write"] = repr(e)
                    print(f"    write failed: {e!r}")
                start = time.monotonic()
                while time.monotonic() - start < REPLY_WINDOW:
                    await asyncio.sleep(0.05)
                    if inbox and time.monotonic() - t0 - inbox[-1][0] > QUIET_GAP:
                        break
                joined = b"".join(d if i == 0 else d[1:] for i, (_t, d) in enumerate(inbox))
                a["joined"] = hx(joined)
                ex["attempts"].append(a)
                if a["write"] == "ok":
                    break
            rec["exchanges"].append(ex)
            print(f"    joined: {hx(joined) or 'no reply'}")
            return joined

        await send("serial (control)", SERIAL)
        meta = await send("history metadata", META)
        # Reply: 00 C0 90 <len> 01 01 ... ; next index u24 at frame offset 10 (with the 00).
        if len(meta) >= 13 and meta[2] & 0x90 == 0x90 and not meta[2] & 0x20:
            nxt = meta[10] | meta[11] << 8 | meta[12] << 16
            print(f"\nnext index = {nxt}")
            if nxt > 0:
                await send(f"history record {nxt - 1}", record(nxt - 1))
        await asyncio.sleep(1)

    safe = "".join(c if c.isalnum() else "-" for c in (name or "iqos"))
    out = Path(__file__).resolve().parent.parent / "docs" / "captures" / f"ble-history-{safe}-{when}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rec, indent=2))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    asyncio.run(main())
