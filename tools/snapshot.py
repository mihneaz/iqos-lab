#!/usr/bin/env python3
"""Snapshot (read-only): read a fixed set of registers, save them with a label, diff later.

Used for the smoke / charge test in docs/REGISTERS.md. Every frame here was already read on
our devices in the sweeps and payload probes (docs/REGISTERS.md), except one: the event-log
entry 3 (C9 0x09 sub 03), which sits between entries we've read.

Usage (Terminal.app, project folder):
    .venv/bin/python tools/snapshot.py ILUMA baseline
    .venv/bin/python tools/snapshot.py "ILUMA ONE" baseline
    .venv/bin/python tools/snapshot.py diff     # compare all snapshots, per device, in time order
Output: docs/captures/snap-<device>-<label>-<timestamp>.json (gitignored)
"""
import asyncio
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

CAPTURES = Path(__file__).resolve().parent.parent / "docs" / "captures"
SCP = "e16c6e20-b041-11e4-a4c3-0002a5d5c51b"
EPOCH = datetime(2010, 1, 1, tzinfo=timezone.utc)
REPLY_WINDOW = 2.5
QUIET_GAP = 0.3


def crc8(data: bytes) -> int:
    crc = 0
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def plain(addr: int, reg: int) -> bytes:
    body = bytes([reg & 3, reg >> 2])
    return bytes([0, addr]) + body + bytes([crc8(body)])


def sub(addr: int, reg: int, s: int) -> bytes:
    body = bytes([(reg & 3) | 0x04, reg >> 2, s, 0, 0, 0])
    return bytes([0, addr]) + body + bytes([crc8(body)])


C0, C9 = 0xC0, 0xC9
COMMON = [
    ("counters", plain(C9, 0x86)),
    ("last_session", plain(C9, 0x85)),
    ("clock_c9", plain(C9, 0x04)),
    ("stick_state", plain(C0, 0x81)),
    *[(f"log{n}", sub(C9, 0x09, n)) for n in (0, 1, 2, 3, 4)],
    ("blob_0a_0", sub(C9, 0x0A, 0)),
    ("blob_0a_1", sub(C9, 0x0A, 1)),
    ("blob_15_1", sub(C9, 0x15, 1)),
]
PLAN = {
    "ILUMA": COMMON + [("battery", plain(C9, 0x90))],
    "ILUMA ONE": COMMON + [("battery", plain(C0, 0x90))],
}
NEW_FRAMES = {sub(C9, 0x09, 3)}  # the only frame not read before
for frames in PLAN.values():
    for _k, f in frames:
        assert f[2] & 0x50 == 0, f.hex()  # no write bit, no extended frame


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


def join(chunks):
    return b"".join(d if i == 0 else d[1:] for i, d in enumerate(chunks))


def payload(j: bytes):
    """Payload of a valid data reply, else None."""
    if len(j) < 5 or crc8(j[2:-1]) != j[-1] or j[2] & 0x20:
        return None
    return j[4:-1]


def u16(p, i):
    return p[i] | p[i + 1] << 8


def u32(p, i):
    return u16(p, i) | u16(p, i + 2) << 16


def when(s):
    return (EPOCH + timedelta(seconds=s)).strftime("%m-%d %H:%M:%S")


def decode(key: str, p: bytes) -> str:
    try:
        if key == "counters":
            if len(p) >= 24:
                return f"sticks {u16(p, 0)} puffs {u32(p, 10)} heat {u32(p, 6) / 4:.0f}s"
            return f"sticks {u32(p, 0)} heat {u32(p, 4) / 4:.0f}s"
        if key == "last_session":
            at = 4 if len(p) >= 24 else 2
            return f"#{u16(p, 0)} at {when(u32(p, at))} (device clock)"
        if key == "clock_c9":
            return f"device clock {when(u32(p, 0))}"
        if key.startswith("log"):
            return f"entry {p[0]} at {when(u32(p, 2))} type {p[6]:02X}"
        if key == "battery":
            return f"{u16(p, 0)} %"
    except IndexError:
        pass
    return ""


async def take(name_filter: str, label: str):
    from bleak import BleakClient, BleakScanner

    frames = PLAN[name_filter]
    print(f"waiting up to 60s for {name_filter} (short press to wake) ...")
    found = asyncio.get_event_loop().create_future()

    def on_adv(dev, adv):
        n = (adv.local_name or dev.name or "").upper()
        if n in (name_filter, f"IQOS {name_filter}") and not found.done():
            found.set_result((dev, adv))

    async with BleakScanner(on_adv):
        dev, adv = await asyncio.wait_for(found, 60)
    stamp = datetime.now(timezone.utc)
    rec = {"device": name_filter, "label": label, "host_utc": stamp.isoformat(), "reads": {}}
    async with BleakClient(dev, timeout=20) as client:
        inbox: list[bytes] = []
        last = [0.0]

        def cb(_s, data):
            inbox.append(bytes(data))
            last[0] = time.monotonic()

        await client.start_notify(SCP, cb)
        print(f"connected. {len(frames)} reads:")
        for k, f in frames:
            print(f"  {hx(f)}   {k}" + ("   (new: log entry 3)" if f in NEW_FRAMES else ""))
        if (await asyncio.to_thread(input, 'Type "send" to read them: ')).strip().lower() != "send":
            print("nothing sent")
            return
        for k, f in frames:
            for _attempt in (1, 2):
                inbox.clear()
                try:
                    await client.write_gatt_char(SCP, f, response=True)
                except Exception:  # noqa: BLE001 - 0x90 after idle, retry once
                    continue
                t = time.monotonic()
                while time.monotonic() - t < REPLY_WINDOW:
                    await asyncio.sleep(0.03)
                    if inbox and time.monotonic() - last[0] > QUIET_GAP:
                        break
                break
            j = join(inbox)
            p = payload(j)
            rec["reads"][k] = {"tx": hx(f), "rx": hx(j), "payload": hx(p) if p is not None else None}
            print(f"  {k:<13} {decode(k, p) if p is not None else 'error/no reply ' + hx(j)}")
    safe = name_filter.replace(" ", "-")
    out = CAPTURES / f"snap-{safe}-{label}-{stamp.strftime('%Y%m%dT%H%M%SZ')}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(rec, indent=2))
    print(f"saved {out.name}")


def diff():
    snaps = sorted(
        (json.loads(p.read_text()) for p in CAPTURES.glob("snap-*.json")),
        key=lambda r: (r["device"], r["host_utc"]),
    )
    by_dev: dict[str, list] = {}
    for r in snaps:
        by_dev.setdefault(r["device"], []).append(r)
    for dev, rs in by_dev.items():
        print(f"\n=== {dev}: " + ", ".join(f"{r['label']} ({r['host_utc'][11:19]}Z)" for r in rs))
        for a, b in zip(rs, rs[1:]):
            print(f"--- {a['label']} -> {b['label']}")
            for k, rb in b["reads"].items():
                ra = a["reads"].get(k, {})
                if ra.get("payload") != rb.get("payload"):
                    pa = bytes.fromhex((ra.get("payload") or "").replace(" ", ""))
                    pb = bytes.fromhex((rb.get("payload") or "").replace(" ", ""))
                    da = decode(k, pa) if ra.get("payload") else ra.get("rx", "-")
                    db = decode(k, pb) if rb.get("payload") else rb.get("rx", "-")
                    print(f"  {k:<13} {da or ra.get('payload')}\n  {'':<13} -> {db or rb.get('payload')}")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["diff"]:
        diff()
    elif len(a) == 2 and a[0].upper() in PLAN:
        asyncio.run(take(a[0].upper(), a[1]))
    else:
        raise SystemExit('usage: snapshot.py ILUMA|"ILUMA ONE" <label>   or   snapshot.py diff')
