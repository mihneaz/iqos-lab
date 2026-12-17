# USB: what the ILUMA charger exposes over the cable

Checked 2026-12-14 on macOS, ILUMA charger **M0001** plugged in
with a data cable. Method: read-only enumeration only (`system_profiler SPUSBDataType`,
`ioreg -p IOService -l`, `ls /dev/cu.*`). **Nothing was sent to the device** and no port
was opened.

## Result: it enumerates as a vendor-defined HID device

| Field | Value |
|---|---|
| Product string | `THS 3.0 - IQOS 4.0I - M0001` |
| Manufacturer string | `Philip Morris Products S.A.` |
| Serial string | none (`iSerialNumber = 0`) |
| VID:PID | **`0x2759:0x0003`**, bcdDevice `0x0100` |
| USB version | 2.1 (`bcdUSB 0x0210`), full speed 12 Mb/s, EP0 32 bytes |
| Device class | 0/0/0 (defined per interface), 1 configuration |
| Power | bus-powered, 500 mA allocated |
| Interfaces | **one**: interface 0, class `0x03` HID, subclass 0, protocol 0, 2 endpoints (interrupt IN + OUT) |
| macOS driver | `AppleUserUSBHostHIDDevice` (built-in HID driver, already bound) |
| Serial ports | none: no `/dev/cu.*` entry appeared (only the Bluetooth ones) |
| CDC / mass storage / DFU interface | **none** |

HID report descriptor (raw):

```
06 00 FF  09 01  A1 01        Usage Page 0xFF00 (vendor), Usage 1, Collection (Application)
85 3F  95 1F  75 08           Report ID 0x3F, 31 × 8-bit
25 01  15 01  09 01  81 02    Input  (data, var, abs)
85 3F  95 1F  75 08
25 01  15 01  09 01  91 02    Output (data, var, abs)
C0                            End Collection
```

So: one input and one output report, both **report ID `0x3F`, 31 data bytes** (32 on the
wire with the ID). No feature reports. The logical min/max of 1/1 is a sloppy descriptor
and doesn't matter: the OS passes raw bytes through.

The product string's "THS 3.0" (heat-not-burn platform) and "IQOS 4.0I" (internal name for
ILUMA) match the BLE model naming in `DEVICES.md`.

This matches what others found for the ILUMA i ONE (`PRIOR_ART.md`: iqos-bar uses
`2759:0003`, report `0x3F`), so the PID looks shared across ILUMA models and the model has
to be read from the product string or the DUSN, as over BLE.

## What the official web app does over USB

m.iqos.com offers USB HID as an alternative to Web Bluetooth and sends **the same SCP
frames** (same CRC-8, same `C0`/`C9` addressing). Over HID it prefixes the frame with
`3F 04` and byte 0 carries the length. ✅ Confirmed by our own test below.

## Feasibility in the browser

| API | Verdict | Why |
|---|---|---|
| **WebHID** | ✅ **Yes** (Chrome/Edge desktop) | Vendor usage page `0xFF00` is not on Chrome's HID blocklist (that covers FIDO/keyboards). Filter `{vendorId: 0x2759, productId: 0x0003, usagePage: 0xFF00}`; `sendReport(0x3F, 31 bytes)`, replies via `inputreport`. HTTPS required (we have it). |
| WebUSB | ❌ | The only interface is HID, which WebUSB refuses to claim (protected class), and macOS has already bound its HID driver. |
| WebSerial | ❌ | No CDC/serial interface, no `/dev/cu.*` device. |
| iPhone (Bluefy/Safari) | ❌ | No WebHID on iOS. Bluetooth stays the only route there. |

## Safety notes

- **DFU / firmware update:** no DFU interface is exposed in normal mode. If the device
  ever enumerates with a **different PID or an extra interface**, that is most likely a
  bootloader/update mode: stop and touch nothing. The WebHID filter must stay pinned to
  `2759:0003` + usage page `0xFF00`.
- Every USB write must go through the same guard as BLE: catalogue reads only, anything
  else needs an explicit confirm.
- The firmware-update path in the official app also runs over this channel (frames sent
  from PMI's cloud), so the guard matters as much here as on BLE.

## Framing, confirmed 2026-12-14 (one DUSN read, `tools/usb_dusn_read.swift`)

One read was sent. Nothing else.

```
OUT  3f 04 c0 01 00 15 00 … 00          report 0x3F, len 4, frame, zero-padded to 31 bytes
IN   3f 12 c0 89 00 33 00 5a … 00 6c 00 … 00   (about 4 ms later)
```

- **Host to device:** report `0x3F`, then a **length byte**, then the BLE frame **without
  its leading `00`** (the BLE "multi-part" byte), then zero padding to 31 data bytes.
- **Device to host:** same shape. Length `0x12` = 18 bytes `c0 89 00 … 6c`, which is
  **byte-for-byte the BLE reply** (`00 C0 89 00 …` in
  `captures/serial-20261212T133949Z.json`) minus the leading `00`. CRC-8 `0x6c` checks out.
  Bytes past the length are padding (others report a background status stream there on
  some models; we saw none in 2 s of passive listening).
- So the protocol layer is unchanged: strip/add the leading byte, swap it for a length.
- macOS needed no permission prompt to open the device (vendor usage page), and sharing
  it with Chrome was fine.

## Other devices

### M0011 (HEETS-branded, no Bluetooth seen), 2026-12-14

Enumeration only, nothing sent. Product string **`IQOS ORIGINAL ONE`**, same
manufacturer string, **same VID:PID `2759:0003`**, bcdDevice `0x0100`, USB 2.1 full speed,
no serial string. One HID interface with a **byte-identical report descriptor** (usage page
`0xFF00`, report `0x3F`, 31 bytes in/out); no CDC, no DFU, no `/dev/cu.*`.

So the no-Bluetooth model has the same USB data channel as the ILUMA charger, and USB
(WebHID) is its only route into the app. Telling models apart has to use the product
string, since the PID is shared. **It speaks the same SCP protocol** (one DUSN read, same script): reply
`3f 12 c0 89 00 36 00 5e …` arrived ~4 ms after the send, same framing, CRC-8
`0xe1` valid. Serial kind (platform/product) = **54/94**, a new kind, now in
`src/lib/protocol/dusn.ts` as M0011. Nothing else was sent.

### lil (label S-MONO-21), 2026-12-14

Plugged in: **no USB device enumerates at all** (no new entry in `ioreg -p IOUSB`, no
`/dev/cu.*`), so nothing was sent. Either a charge-only cable/port or the device has no USB
data link (lil is made by KT&G, not PMI). Re-checked with the same cable and port that
worked for the M0011, and with a second lil (also S-MONO-21): neither enumerates. **Conclusion:
the lil's USB port is charge-only; no USB data route.**

### ILUMA i (not ours; from okhsunrog's USB branch, PRIOR_ART.md)

The vendor and product IDs are the same (2759:0003), but the reports are **64 bytes**.
Report `0x3F` carries one whole frame and report `0x40` carries one segment of a longer frame
(byte 1 = length, byte 2 = segments left, with bit 7 set on the first segment). Our M0001,
M0011 and DUO only ever needed 31-byte `0x3F` reports. Before the app talks to an ILUMA i
over USB, it should take the report size from the HID descriptor rather than assume 31.

### Report size by model (ours plus others, 2026-12-14)

| Device | `0x3F` size | `0x40` segments | History reads |
|---|---|---|---|
| ILUMA charger M0001 (ours) | 31 | no | **no reply** to `01 01` or `00 06`, sent to the charger (C0) and to the holder (C9), 2026-12-14 22:17. The holder answered its serial read over USB right after, so it was reachable |
| IQOS ORIGINAL ONE M0011 (ours) | 31 | no | **no reply** to `01 01` or `00 06` (2026-12-14 22:12); serial answers, no reboot |
| **ILUMA ONE M0004 (ours)** | **31** | no | **no reply** to `C0 10 02 01 01` (2026-12-14 22:05, `usb-history-*`); serial read answers normally (kind 52/92) |
| ILUMA ONE (iqos-stats) | 63 | yes | **work** |
| ILUMA i ONE (nikopol666, NiccoloSalvini) | 63 | yes | **work** |
| ILUMA i, two-piece (okhsunrog: 64; titafox: 63; iqos-stats' C1502: 31) | varies | varies | none on the 31-byte one |

So the app takes the report size from the HID descriptor (`webhid.ts`), and must reassemble
`0x40` segments before 63-byte ILUMA ONE units can use extended reads over USB.

### Not checked yet

ILUMA ONE (M0004), IQOS 3.1 DUO, Originals DUO.
