#!/usr/bin/env python3
"""Compare two ble_survey.py scans to find a device that just woke up. Read-only: reads JSON only.

Usage:  python3 tools/ble_diff.py docs/captures/survey-...-off.json docs/captures/survey-...-awake.json

Lists advertisers seen only in the second scan, plus advertisers present in both whose
manufacturer/service data changed. Flags likely IQOS candidates: names containing IQOS, ILUMA
or ONE, the IQOS service UUID, or manufacturer data that is new in the second scan.
"""
import json
import sys

IQOS_SERVICE = "daebb240-b041-11e4-9e45-0002a5d5c51b"


def load(path):
    d = json.load(open(path))
    advs = d.get("advertisers") or d.get("named_advertisers") or []
    return {a["address"]: a for a in advs}


def flags(a, before=None):
    f = []
    words = (a.get("name") or "").upper().replace("_", " ").split()
    for word in ("IQOS", "ILUMA", "ONE"):
        if word in words:  # whole words, so "iPhone" doesn't match ONE
            f.append(f"name:{word}")
    if IQOS_SERVICE in [u.lower() for u in a.get("service_uuids") or []]:
        f.append("iqos-service")
    new_mfr = set(a.get("manufacturer_data") or {}) - set((before or {}).get("manufacturer_data") or {})
    if new_mfr:
        f.append("new-mfr:" + ",".join(sorted(new_mfr)))
    return f


def show(a, f):
    print(f"  {a.get('rssi', 0):>4} {a.get('name') or '(no name)':<32} {a['address']}"
          + (f"  <-- {' '.join(f)}" if f else ""))
    for k, v in (a.get("manufacturer_data") or {}).items():
        print(f"         mfr {k}: {v}")
    for k, v in (a.get("service_data") or {}).items():
        print(f"         svc-data {k}: {v}")
    if a.get("service_uuids"):
        print(f"         services: {', '.join(a['service_uuids'])}")


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    old, new = load(sys.argv[1]), load(sys.argv[2])
    only_new = [new[k] for k in new if k not in old]
    changed = [new[k] for k in new if k in old and (
        new[k].get("manufacturer_data") != old[k].get("manufacturer_data")
        or new[k].get("service_data") != old[k].get("service_data")
        or new[k].get("name") != old[k].get("name"))]
    key = lambda a: (-len(flags(a)), -(a.get("rssi") or -999))
    print(f"{len(old)} advertisers before, {len(new)} after\n")
    print(f"ONLY IN SECOND SCAN ({len(only_new)}):")
    for a in sorted(only_new, key=key):
        show(a, flags(a))
    print(f"\nCHANGED ADVERTISING DATA ({len(changed)}):")
    for a in sorted(changed, key=lambda a: -(a.get("rssi") or -999)):
        show(a, flags(a, old[a["address"]]))


if __name__ == "__main__":
    main()
