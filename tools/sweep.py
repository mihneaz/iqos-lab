#!/usr/bin/env python3
"""Register sweep (read-only): plain register reads 0x00-0x9F on C0 and C9.

WARNING: research tool. Plain reads can still reboot older firmware: register 0x02 dropped the
link on an IQOS 3 DUO and rebooted an ORIGINAL ONE (M0011), so it is skipped here. Sweeps also
rebooted DUO firmware at random points. Don't sweep a device you can't afford to have restart.

Frame = 00, addr, reg & 3, reg >> 2, crc8. Header byte is 00-03 only: no write bit, no
payload, no extended frame. These are the same kind of read as U1 (counters) and R3
(Codentify). An error reply (code 2 = no such register) is harmless and still tells us
the register isn't there. The full list is in tools/SWEEP_FRAMES.txt.

Usage (Terminal.app, project folder):
    .venv/bin/python tools/sweep.py "ILUMA ONE"
    .venv/bin/python tools/sweep.py ILUMA
Output: console summary + docs/captures/sweep-<name>-<timestamp>.json (gitignored)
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
ADDRS = (0xC0, 0xC9)
SKIP = {0x02}  # rebooted IQOS 3-era firmware (docs/REGISTERS.md)
REGS = [r for r in range(0x00, 0xA0) if r not in SKIP]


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


FRAMES = [(a, r, read_frame(a, r)) for a in ADDRS for r in REGS]
for _a, _r, f in FRAMES:  # hard rule: plain reads only
    assert len(f) == 5 and f[0] == 0 and f[2] <= 0x03, f.hex()
ALLOWED = {f for _a, _r, f in FRAMES}


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


def join(chunks):
    return b"".join(d if i == 0 else d[1:] for i, d in enumerate(chunks))


def classify(tx: bytes, j: bytes) -> str:
    if len(j) < 5:
        return "no reply"
    if not (j[2] & 0x80) or (j[2] & 3) != tx[2] or j[3] != tx[3]:
        return "other frame"
    if crc8(j[2:-1]) != j[-1]:
        return "bad crc"
    return f"error {j[4]}" if j[2] & 0x20 else "data"


async def main():
    global FRAMES
    args = sys.argv[1:]
    if not args:
        raise SystemExit('usage: sweep.py "ILUMA ONE" | ILUMA')
    if "--list" in args:
        for a, r, f in FRAMES:
            print(f"{hx(f)}   {a:02X} reg 0x{r:02X}")
        return
    if "--half" in args:  # older firmware: send 0x00-0x4F first, then 0x50-0x9F
        h = args[args.index("--half") + 1]
        lo, hi = {"1": (0x00, 0x50), "2": (0x50, 0xA0)}[h]
        FRAMES = [(a, r, f) for a, r, f in FRAMES if lo <= r < hi]
        print(f"half {h}: registers 0x{lo:02X}-0x{hi - 1:02X} only")
    def opt(flag):
        return args[args.index(flag) + 1] if flag in args else None

    def key(t):  # "C0:02" -> (0xC0, 0x02)
        a, r = t.split(":")
        return int(a, 16), int(r, 16)

    global REPLY_WINDOW
    if opt("--window"):  # DUO firmware stays silent on unknown registers: a shorter wait helps
        REPLY_WINDOW = float(opt("--window"))
    if opt("--addr"):  # only one target, e.g. C0 (charger) when the holder was already swept
        only = int(opt("--addr"), 16)
        FRAMES = [(a, r, f) for a, r, f in FRAMES if a == only]
        print(f"address {only:02X} only")
    if opt("--from"):  # resume after a dropped link
        start_at = key(opt("--from"))
        FRAMES = FRAMES[[(a, r) for a, r, _f in FRAMES].index(start_at) :]
    if opt("--skip"):  # registers that dropped the link, e.g. C0:02
        skip = {key(t) for t in opt("--skip").split(",")}
        FRAMES = [(a, r, f) for a, r, f in FRAMES if (a, r) not in skip]
        print("skipping " + ", ".join(f"{a:02X}:{r:02X}" for a, r in sorted(skip)))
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
    out = Path(__file__).resolve().parent.parent / "docs" / "captures" / f"sweep-{safe}-{when}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    print(f"found {name} ({dev.address})")

    async def find():
        fut = asyncio.get_event_loop().create_future()

        def on(d, a):
            n = (a.local_name or d.name or "").upper()
            if n in (name_filter, f"IQOS {name_filter}") and not fut.done():
                fut.set_result(d)

        async with BleakScanner(on):
            return await asyncio.wait_for(fut, WAIT_SECONDS)

    t0 = time.monotonic()
    counts: dict[str, int] = {}
    todo = list(FRAMES)
    confirmed = False
    drops = 0
    while todo:
        if confirmed:
            print(f"\nreconnecting ({drops} drop(s) so far): wake it again (DUO: holder out and back in) ...")
            try:
                dev = await find()
            except asyncio.TimeoutError:
                a2, r2, _ = todo[0]
                print(f"not found; resume later with: --from {a2:02X}:{r2:02X}")
                break
        try:
            async with BleakClient(dev, timeout=20) as client:
                inbox: list[bytes] = []
                last = [0.0]

                def cb(_s, data: bytearray):
                    inbox.append(bytes(data))
                    last[0] = time.monotonic()

                await client.start_notify(SCP, cb)
                if not confirmed:
                    print(f"connected. {len(todo)} plain reads on C0 and C9")
                    print(f"first {hx(todo[0][2])}, last {hx(todo[-1][2])} (full list: tools/SWEEP_FRAMES.txt)")
                    answer = await asyncio.to_thread(input, 'Type "send" to start, anything else to quit: ')
                    if answer.strip().lower() != "send":
                        print("nothing sent")
                        return
                    confirmed = True
                while todo and client.is_connected:
                    addr, reg, tx = todo[0]
                    if tx not in ALLOWED:
                        raise SystemExit("refusing a frame that is not on the allow-list")
                    r = {"addr": f"{addr:02X}", "reg": f"0x{reg:02X}", "tx": hx(tx)}
                    for _attempt in (1, 2):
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
                    if not client.is_connected:
                        drops += 1
                        print(f"  {addr:02X} reg 0x{reg:02X}  link dropped, will retry this register")
                        rec.setdefault("drops", []).append(f"{addr:02X}:{reg:02X}")
                        if rec["drops"].count(f"{addr:02X}:{reg:02X}") >= 2:
                            print(f"  dropped twice on {addr:02X}:{reg:02X}, skipping it")
                            todo.pop(0)
                        break
                    todo.pop(0)
                    j = join(inbox)
                    r["rx"] = [hx(c) for c in inbox]
                    r["result"] = classify(tx, j) if r.get("write") == "ok" else "write refused"
                    if r["result"] == "data":
                        r["payload"] = hx(j[4:-1])
                    counts[r["result"]] = counts.get(r["result"], 0) + 1
                    rec["results"].append(r)
                    if r["result"] != "error 2":
                        print(f"  {addr:02X} reg 0x{reg:02X}  {r['result']:<12} {r.get('payload', ' | '.join(r['rx']))}")
                    out.write_text(json.dumps(rec, indent=2))  # keep partial results
        except Exception as e:  # noqa: BLE001 - connect failed or link lost mid-call
            drops += 1
            print(f"  connection problem: {e!r}")
            if drops > 20:
                print("too many drops, stopping")
                break
    rec["summary"] = counts
    print(f"\nsummary: {counts}  drops: {drops}  ({round(time.monotonic() - t0)} s)")
    out.write_text(json.dumps(rec, indent=2))
    print(f"saved {out}")


if __name__ == "__main__":
    asyncio.run(main())
