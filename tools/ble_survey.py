#!/usr/bin/env python3
"""Read-only BLE survey of nearby IQOS devices.

What it does:
  1. Scans for SCAN_SECONDS and lists every advertiser. IQOS candidates are those
     whose name contains "IQOS"/"ILUMA" or that advertise the IQOS core service.
  2. For each candidate: connects, lists all services/characteristics/properties,
     READS every readable characteristic, and listens to every notify/indicate
     characteristic for LISTEN_SECONDS, logging raw hex.

What it never does:
  - It never writes to any characteristic. The only GATT write is the standard
    notification subscription (CCCD), which the OS performs on start_notify.
  - No pairing is initiated.

Output: docs/captures/survey-<timestamp>.json plus a readable log on stdout.

Usage:  pip install bleak && python3 tools/ble_survey.py [--scan-only] [--label NAME] [name-filter]

  --scan-only  only scan and save every advertiser (no connections at all)
  --label      tag added to the output filename, e.g. "off" or "awake"
  --skip       comma-separated address prefixes to ignore (devices already surveyed)

Compare two scans with tools/ble_diff.py.
"""
import argparse
import asyncio
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner

IQOS_SERVICE = "daebb240-b041-11e4-9e45-0002a5d5c51b"
SCAN_SECONDS = 30
WAIT_SECONDS = 60  # connect mode: how long to wait for an IQOS to appear
LISTEN_SECONDS = 20


def hx(b: bytes) -> str:
    return " ".join(f"{x:02X}" for x in b)


def is_candidate(dev, adv, name_filter):
    name = (adv.local_name or dev.name or "").upper()
    if name_filter:
        return name_filter.upper() in name
    uuids = [u.lower() for u in (adv.service_uuids or [])]
    return "IQOS" in name or "ILUMA" in name or IQOS_SERVICE in uuids


async def survey_device(dev, adv):
    rec = {
        "address": dev.address,  # macOS shows a per-host UUID, not the MAC
        "name": adv.local_name or dev.name,
        "rssi": adv.rssi,
        "adv_service_uuids": adv.service_uuids,
        "manufacturer_data": {str(k): hx(v) for k, v in (adv.manufacturer_data or {}).items()},
        "service_data": {k: hx(v) for k, v in (adv.service_data or {}).items()},
        "services": [],
        "notifications": [],
        "error": None,
    }
    print(f"\n=== {rec['name']} ({dev.address}) rssi={adv.rssi}")
    try:
        async with BleakClient(dev, timeout=20) as client:
            print("connected")
            t0 = time.monotonic()
            notify_chars = []
            for svc in client.services:
                s = {"uuid": svc.uuid, "description": svc.description, "characteristics": []}
                print(f"  service {svc.uuid} ({svc.description})")
                for ch in svc.characteristics:
                    c = {"uuid": ch.uuid, "description": ch.description,
                         "properties": ch.properties, "value": None, "read_error": None}
                    if "read" in ch.properties:
                        try:
                            v = await client.read_gatt_char(ch)
                            c["value"] = hx(v)
                            c["value_ascii"] = v.decode("ascii", "replace")
                        except Exception as e:  # noqa: BLE001
                            c["read_error"] = repr(e)
                    if "notify" in ch.properties or "indicate" in ch.properties:
                        notify_chars.append(ch)
                    print(f"    char {ch.uuid} {ch.properties} value={c['value']} err={c['read_error']}")
                    s["characteristics"].append(c)
                rec["services"].append(s)

            def make_cb(uuid):
                def cb(_sender, data: bytearray):
                    entry = {"t": round(time.monotonic() - t0, 3), "uuid": uuid, "hex": hx(data)}
                    rec["notifications"].append(entry)
                    print(f"  notify {entry['t']:>7}s {uuid[:8]} {entry['hex']}")
                return cb

            for ch in notify_chars:
                try:
                    await client.start_notify(ch, make_cb(ch.uuid))
                except Exception as e:  # noqa: BLE001
                    print(f"  start_notify failed on {ch.uuid}: {e!r}")
            print(f"  listening {LISTEN_SECONDS}s (try inserting/removing the holder) ...")
            await asyncio.sleep(LISTEN_SECONDS)
    except Exception as e:  # noqa: BLE001
        rec["error"] = repr(e)
        print(f"  ERROR {e!r}")
    return rec


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("name_filter", nargs="?")
    ap.add_argument("--scan-only", action="store_true")
    ap.add_argument("--label", default="")
    ap.add_argument("--skip", default="",
                    help="comma-separated address prefixes to ignore, e.g. A1B2C3D4,E5F60718")
    args = ap.parse_args()
    name_filter = args.name_filter
    skip = [p.strip().upper() for p in args.skip.split(",") if p.strip()]

    def wanted(dev, adv):
        if any(dev.address.upper().startswith(p) for p in skip):
            return False
        return is_candidate(dev, adv, name_filter)

    if skip:
        print(f"skipping addresses starting with: {', '.join(skip)}")
    # Collect every advertisement. Unless --scan-only, stop as soon as an IQOS shows up,
    # so we connect while it is still awake (it only advertises briefly after a wake).
    found = {}
    hit = asyncio.Event()

    def on_adv(dev, adv):
        found[dev.address] = (dev, adv)
        if not args.scan_only and wanted(dev, adv):
            hit.set()

    if args.scan_only:
        print(f"scanning {SCAN_SECONDS}s ...")
    else:
        print(f"waiting up to {WAIT_SECONDS}s for an IQOS: wake it now ...")
    async with BleakScanner(detection_callback=on_adv):
        try:
            await asyncio.wait_for(hit.wait(), timeout=SCAN_SECONDS if args.scan_only else WAIT_SECONDS)
        except asyncio.TimeoutError:
            pass
    all_adv = []
    candidates = []
    for dev, adv in found.values():
        all_adv.append({
            "address": dev.address,  # macOS: per-host UUID, stable across scans on this Mac
            "name": adv.local_name or dev.name,
            "rssi": adv.rssi,
            "tx_power": adv.tx_power,
            "service_uuids": adv.service_uuids,
            "manufacturer_data": {str(k): hx(v) for k, v in (adv.manufacturer_data or {}).items()},
            "service_data": {k: hx(v) for k, v in (adv.service_data or {}).items()},
        })
        if wanted(dev, adv):
            candidates.append((dev, adv))
    print(f"{len(found)} advertisers, {len(candidates)} IQOS candidates")
    for a in sorted(all_adv, key=lambda a: -(a["rssi"] or -999)):
        mfr = ",".join(f"{k}:{v[:23]}" for k, v in a["manufacturer_data"].items())
        print(f"  {a['rssi']:>4} {a['name'] or '(no name)':<32} {a['address'][:8]} {mfr}")

    results = [] if args.scan_only else [await survey_device(d, a) for d, a in candidates]

    out_dir = Path(__file__).resolve().parent.parent / "docs" / "captures"
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    label = f"-{args.label}" if args.label else ""
    out = out_dir / f"survey-{stamp}{label}.json"
    out.write_text(json.dumps({"when": stamp, "label": args.label, "scan_seconds": SCAN_SECONDS,
                               "advertisers": all_adv, "devices": results}, indent=2))
    print(f"\nsaved {out}")


if __name__ == "__main__":
    asyncio.run(main())
