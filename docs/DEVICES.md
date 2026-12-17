# Supported devices

What we expect this app to work with, and what we have actually tested. "Model" is the
number on the label, which is also what the device reports in DIS `2A24` (that match is
checked only on M0001 and M0004).

Legend: ✅ tested with this app · 🟡 expected to work (same family, not tested) ·
❔ has Bluetooth but different protocol, unknown · ❌ no Bluetooth

| Device | Model (label) | Bluetooth | Status | Notes |
|---|---|---|---|---|
| IQOS ILUMA (pocket charger + holder) | M0001 (charger), C1402 (holder) | yes | ✅ tested | Our "charger". Read-only: info, counters, event log, Auto Start flag. |
| IQOS ILUMA ONE | M0004 | yes | ✅ tested | Our "ONE". Read-only: info, counters incl. puffs, settings flags. |
| IQOS ILUMA PRIME | C1502 (charger), C1402 (holder) | yes | 🟡 expected | Same holder as ILUMA. Charger model is C-prefixed, so model gating won't match M0001. |
| IQOS ILUMA i | ? | yes | 🟡 expected | Supported by the Rust reference [R]. |
| IQOS ILUMA i PRIME | ? | yes | 🟡 expected | Supported by [R]. |
| IQOS ILUMA i ONE | ? | **no** (per IQOS support pages) | ❌ | Our counter layout came from a USB tool for this model, not BLE. |
| IQOS 3 DUO / ORIGINALS DUO | A1505 | yes (wakes when the holder is removed or inserted) | ✅ tested | Same SCP protocol and CRC. Bluetooth and USB. Counters decoded (puffs unconfirmed). Register sweeps reboot it: don't sweep. |
| IQOS 3 MULTI, 2.4 Plus | ? | yes | ❔ | Listed by the official web app; older protocol ([J] era). |
| IQOS ORIGINAL ONE | M0011 | none | ✅ USB only | No Bluetooth. Same SCP protocol over USB (WebHID, Chrome desktop). Reading register 0x002 reboots it. |

**Count:** 4 tested (ILUMA, ILUMA ONE, 3 DUO, ORIGINAL ONE), 3 more expected (ILUMA PRIME,
ILUMA i, ILUMA i PRIME), 2 unknown older models (3 MULTI, 2.4 Plus). Over USB, all four tested
models show up as the same HID device (`2759:0003`), see [`USB.md`](USB.md).

## How the app treats a model

- Discovery filters on the IQOS core service UUID, so any device that advertises it shows
  up in the chooser.
- Reads gated by model (settings flags, charge vibration) are only sent to the model they
  were read on. Every other read in the info plan was read on both tested models.
- Untested models get the same fixed list of read-only commands; nothing else is sent.

## Sources

- IQOS support pages listing Bluetooth models and the ILUMA i ONE exception:
  [iqos.com (CZ)](https://www.iqos.com/cz/cs/podpora/iqos-app.html),
  [iqos.com (DE FAQ)](https://www.iqos.com/de/de/support/faq/welches-iqos-device-kann-ich-mit-der-iqos-app-verbinden.html)
- Model numbers M0001, C1402, C1502, M0004: user guides on
  [manuals.plus](https://manuals.plus/m/33a4d162d581d39084bd6e32e5e869c9e204745a1080c31a73575516fe0482e1),
  [ILUMA ONE guide](https://manualshive.com/en/manual/iqos/iluma-one-m0004/2089808?page=12)
- [R] / [J]: see PROTOCOL.md.

## TODO

- Fill in model numbers for ILUMA i / i PRIME and the older devices when we see a label or DIS read.

## Capabilities per model (🔬 unverified, from the reference repos; no longer shown in the UI)

| Model | Capabilities |
|---|---|
| ILUMA charger (M0001) | brightness, vibration, lock, findMy, holder, chargeStartVibration, smartGesture |
| ILUMA ONE (M0004) | brightness, vibration, lock, findMy |
| IQOS 3 DUO / Originals DUO | brightness, vibration, holder |

Holder event log (C9 0x09): reboots and power-ups only; it does not record sticks, charging or
pairing (REGISTERS.md). This note used to be shown under the timeline in the app.
