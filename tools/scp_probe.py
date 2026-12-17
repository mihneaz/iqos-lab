#!/usr/bin/env python3
"""Send ONE read-only SCP command (R7 battery voltage, or R5 stick firmware) and report
exactly what happens.

Why: in Chrome the R7 write failed with "GATT operation failed for unknown reason",
which hides the ATT error code. CoreBluetooth via bleak reports the real code
(e.g. insufficient authentication / encryption, write not permitted, application error).

What it does:
  1. Waits for an IQOS (core service) to advertise, connects.
  2. Subscribes to SCP notifications (e16c6e20).
  3. Shows the exact bytes and asks you to type "send".
  4. Writes the chosen command once (with response). No retries, no other commands.
  5. Listens 2 s and prints any notification, then the full error if the write failed.

Usage:  .venv/bin/python tools/scp_probe.py [name] [--cmd r7|r5] [--skip PREFIX,PREFIX]
        name is the exact advertised name, "IQOS " optional: ILUMA (charger) or "ILUMA ONE"
Output: docs/captures/scp-probe-<timestamp>.json (gitignored)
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


def crc8(data: bytes) -> int:
    """CRC-8/SMBUS (PROTOCOL.md §3)."""
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def frame(address: int, opcode: int, register: int, payload: bytes = b"") -> bytes:
    body = bytes([opcode, register]) + payload
    return bytes([0x00, address]) + body + bytes([crc8(body)])


# The only frames this tool may ever send. Both are reads (PROTOCOL.md §4).
COMMANDS = {
    "r7": ("R7 battery voltage", frame(0xC0, 0x00, 0x21), bytes.fromhex("00C00021E7")),
    "r5": ("R5 stick firmware", frame(0xC0, 0x00, 0x00, b"\x00\x00"), bytes.fromhex("00C00000000000")),
}
for _name, (_label, built, documented) in COMMANDS.items():
    assert built == documented, (_name, built.hex())
ALLOWED = {documented for (_l, _b, documented) in COMMANDS.values()}


def parse_reply(cmd: str, data: bytes) -> str | None:
    """Decode a matching reply per PROTOCOL.md §4, else None."""
    if cmd == "r7" and len(data) >= 7 and data[2:4] == b"\x88\x21":
        return f"battery voltage {(data[5] | data[6] << 8) / 1000:.3f} V"
    if cmd == "r5" and len(data) >= 10 and data[:4] == bytes.fromhex("00C08800"):
        return f"stick firmware v{data[6]}.{data[7]}.{data[8]}.{data[9]}"
    return None


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


async def main():
    args = sys.argv[1:]
    cmd = "r7"
    if "--cmd" in args:
        i = args.index("--cmd")
        if i + 1 >= len(args) or args[i + 1].lower() not in COMMANDS:
            raise SystemExit("--cmd must be r7 or r5")
        cmd = args[i + 1].lower()
        del args[i : i + 2]
    skip: list[str] = []
    if "--skip" in args:
        i = args.index("--skip")
        if i + 1 >= len(args):
            raise SystemExit("--skip needs comma-separated address prefixes")
        skip = [p.strip().upper() for p in args[i + 1].split(",") if p.strip()]
        del args[i : i + 2]
    name_filter = args[0].upper() if args else None
    label, _built, TX = COMMANDS[cmd]
    print(f"waiting up to {WAIT_SECONDS}s for an IQOS ...")
    found = asyncio.get_event_loop().create_future()

    def on_adv(dev, adv):
        if any(dev.address.upper().startswith(p) for p in skip):
            return
        name = (adv.local_name or dev.name or "").upper()
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        # Exact match on the full name, with or without the "IQOS " prefix, so that
        # "ILUMA" picks the charger and not "IQOS ILUMA ONE".
        if name_filter:
            ok = name in (name_filter, f"IQOS {name_filter}")
        else:
            ok = IQOS_SERVICE in uuids or "IQOS" in name
        if ok and not found.done():
            found.set_result((dev, adv))

    async with BleakScanner(on_adv):
        dev, adv = await asyncio.wait_for(found, WAIT_SECONDS)
    name = adv.local_name or dev.name
    rec = {"when": datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"), "name": name,
           "cmd": cmd, "tx": hx(TX), "write_error": None, "notifications": []}
    print(f"found {name} ({dev.address})")

    async with BleakClient(dev, timeout=20) as client:
        print("connected")
        t0 = time.monotonic()

        def cb(_s, data: bytearray):
            e = {"t": round(time.monotonic() - t0, 3), "hex": hx(data)}
            rec["notifications"].append(e)
            decoded = parse_reply(cmd, bytes(data))
            if decoded:
                e["decoded"] = decoded
            print(f"  RX {e['t']:>7}s {e['hex']}" + (f"  -> {decoded}" if decoded else ""))

        await client.start_notify(SCP, cb)
        print("subscribed to SCP notifications")
        print(f"\nAbout to send {label} (read-only per PROTOCOL.md): {hx(TX)}")
        answer = await asyncio.to_thread(input, 'Type "send" to send it once, anything else to quit: ')
        if answer.strip().lower() != "send":
            print("nothing sent")
            return
        tx = TX
        if tx not in ALLOWED:  # hard allow-list
            raise SystemExit("refusing to send a frame that is not on the allow-list")
        try:
            await client.write_gatt_char(SCP, tx, response=True)
            print("write acknowledged")
        except Exception as e:  # noqa: BLE001
            rec["write_error"] = repr(e)
            rec["write_error_args"] = [repr(a) for a in e.args]
            print(f"WRITE FAILED: {e!r}")
            for i, a in enumerate(e.args):
                print(f"  arg[{i}]: {a!r}")
        await asyncio.sleep(2)

    out = Path(__file__).resolve().parent.parent / "docs" / "captures" / f"scp-probe-{rec['when']}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rec, indent=2))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    asyncio.run(main())
