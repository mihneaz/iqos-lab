# Register map (from our read-only sweeps)

Register = 10-bit number, frame `00 <addr> <reg & 3> <reg >> 2> <crc8>` (PROTOCOL.md §3).
Sweep: plain reads 0x00–0x9F on C0 and C9, no payload. Tool: `tools/sweep.py`.

## Error codes (replies with bit 0x20)

| Code | Seen on | Best reading |
|---|---|---|
| 2 | most registers | no such register on this unit |
| 3 | 0x05, 0x0D–0x0F, 0x13, 0x15, 0x8B, 0x93 … | register exists but needs a payload (e.g. 0x93 is the Auto Start / Pause / Smart Gesture group, 0x13 the charge-start vibration, both read with a 4-byte sub-id in [R]) |
| 4 | 0x02, 0x06, C9 0x8B | unknown (exists, refused differently) |
| `0x0103` | (others, ILUMA i ONE C0 0x93 sub 2–4) | register exists, this sub-id doesn't |
| `0x0400` | (others, 0x89 sub 2 and 4) | read-only field (on a write) |

Error codes are a u32 in the first 4 payload bytes (MartialBE, PRIOR_ART.md).

## ILUMA charger (M0001), 2026-12-13

Log: `docs/captures/sweep-IQOS-ILUMA-20261213T002128Z.json`. 44 data, 17 error 3, 4 error 4, 255 error 2.

| Reg | C0 (charger) | C9 (holder) | Meaning |
|---|---|---|---|
| 0x00 | 14 B | 14 B | version block (firmware read R5/R6 is this register) |
| 0x01 | 14 B | 14 B | DUSN / serial (S1/S2) |
| 0x03 | `DA 07 01 01` | same | **2010-01-01, the clock epoch** |
| 0x04 | u32 | u32 | **clock: u32 seconds since 2010-01-01 UTC** (matched the sweep time within minutes) |
| 0x07, 0x08 | zeros | 0x07 zeros | ? |
| 0x09 | `02 00 0C 0F DA 1F 03 00…` | error 3 | ? |
| 0x0B | 2 | `55 00 00 00` | ? |
| 0x0C | 14 ASCII chars (redacted) | 14 ASCII chars (redacted) | Codentify (R3/R4) |
| 0x10 | 2 | zeros | lock state (R18) |
| 0x11 | `00 00 04 43` | `00 00 00 81` | ? |
| 0x17 / 0x06 | empty payload | C9 0x06 empty | ? |
| 0x80 | `0B 02 00 00` = **voltage factor 523** (see below) | 24 B: `00 00 4F 00 14 50 D5 0E 54 08 …` (u16 @6 = 3797) | status block? |
| 0x81 | `E8 01 47 1B` | `00 00 FF 07` | C0: **charger battery: raw 488, 71 %, 27 °C** (see below) |
| 0x82 | 0 | 0 | error state |
| 0x83 | 2 | `52 0B 69 0E` (u16 @2 = 3689) | holder voltage, mV (in @2, not @0 as on ILUMA i ONE) |
| 0x84 | 14 B: `F3 CC 69 02 A4 99 00…` | `69 0E` = 3689 | C9: holder voltage mV. C0: different layout from the ONE |
| 0x85 | `00 83 00 00` | 14 B | C0: **holder link: byte 1 bits 4–5 = 0, holder in** (see below). C9: **last session**; u32 @2 = timestamp of the last session |
| 0x86 | 24 B, all zero but `00 80` | 14 B | C9: **usage counters** (U1) |
| 0x87 | u32 | 14 B | ? (C0: a lifetime count?) |
| 0x89 | zeros | 2 | ? |
| 0x8A | 14 B, `01` at @4 | 2 | ? |
| 0x8C | zeros | `03 00 00 00` | C9: vibration settings (R11) |
| 0x8D | 2 | `F4 01 39 0E` (500, 3641) | ? (3641 mV?) |
| 0x8E | `3C 00 00 00` | 2 | C0: brightness (R10); 0x3C = 60 isn't one of [R]'s two values |
| 0x8F | 2 | 14 B zeros | ? |
| 0x90 | 2 | `3C 00 00 00` = 60 | **not battery %** on our devices: 60 on both, unchanged through smoking and charging (13 Dec test). Meaning unknown |
| 0x91 | 2 | `64 61 BB 00` | C9: **holder cell: 100 %, health 97, capacity 187** (units unknown) |

### Decoded 2026-12-14 from okhsunrog's USB branch (docs/PRIOR_ART.md)

The frames below were already in this sweep, so the app reads them on the M0001 without any
new frames going to the device. Layouts come from okhsunrog's branch (validated there on one
ILUMA i, P1_41M) and fit our values:

- **C0 0x81 = charger battery:** u16 raw voltage, byte 2 = charge %, byte 3 = °C. Our charge
  test saw byte 2 climb 56 → 67, and the DUO over USB matches its GATT battery bytes 2–3 (see
  "Originals DUO over USB"). On the ILUMA ONE, 0x81 is something else (byte 2 = `FF`).
- **C0 0x80 = voltage factor** (u16). Volts ≈ (factor + 1) × raw / 65536, an estimate:
  524 × 488 / 65536 = **3.90 V** here.
- **C0 0x85 byte 1 = holder link:** bits 4–5 are 0 when the holder is in and 3 when it's out,
  and bits 0–3 hold a state (3 here; it doesn't mean "full"). The app uses this to skip C9
  reads when the holder is out instead of waiting for them to time out.
- **C9 0x91 = holder cell:** byte 0 = holder %, byte 1 = health (raw), u16 @2 = capacity
  (units unknown).
- C0 0x03 `DA 07 01 01` (the 2010-01-01 epoch) is confirmed: their branch reads it the same way.

### Others' layouts that fill our gaps (wider sweep, PRIOR_ART.md)

- **Counters C9 0x86 (24-byte format):** sticks are u32 @0 (the app reads u32 since 2026-12-14)
  and count **heating starts**, aborted ones included. Time u32 @6 ticks at ≈2.35 per second
  (0.43 s), which matches our 0.44 s.
- **Last session C9 0x85 (ILUMA i ONE):** u16 @11 = session length in seconds (candidate), u16 @13
  = that session's time-counter increment. **Checked 2026-12-17 against our 13 Dec stick test:**
  same layout relative to the timestamp. ONE u16 @11 = 365 s, @13 = +752 (the counter delta);
  charger u16 @9 = 365 s, @11 = +756. Both test sticks ran a full ~6-minute heating, so 365 s
  fits. The app shows it as "heated m:ss" under Last stick. iqos-monitor says the timestamp is
  the *previous* record's; on our ONE it was the start of the stick just smoked (14 s before
  the noted start), so we keep "last stick".
- **Event log C9 0x09:** the official app reads sub-ids up to `0x121`, in 15-byte entries. ILUMA charger holder: 137 entries (see "Full event log" below).

## Last-session record (register 0x85 on C9)

| | ILUMA ONE | ILUMA charger (holder) |
|---|---|---|
| u16 @0 | lifetime sticks (session number) | a smaller count (?) |
| timestamp | u32 @4, seconds since 2010 | u32 @2, seconds since 2010 |
| other | u16 @2 = 3720 (battery mV at start?) | rest unknown |

The device does keep a **timestamp of the last stick**, not only lifetime totals.

## ILUMA ONE (M0004), 2026-12-13

Log: `docs/captures/sweep-IQOS-ILUMA-ONE-20261213T003517Z.json`. 32 data, 14 error 3, 3 error 4, 271 error 2.

Differences from the charger:

| Reg | C0 | C9 | Note |
|---|---|---|---|
| 0x04 | clock | clock | **ONE clock is ~22 min fast** (charger ~2 min slow). Clocks aren't synced by us. |
| 0x0C | 14 ASCII chars (redacted) | same | one-piece: same Codentify on both addresses |
| 0x10 | zeros | 2 | lock state lives on **C0** here (R18 asks C9, hence error 2) |
| 0x13 | error 3 | 2 | charge-start-vibration-style register, on C0 |
| 0x80 | 24 B `00 00 1E 05 1E 82 FD 05 EF 07 …` | 14 B `4F 00 4F 00 0A 3C 1A 0D 28 05 …` | status blocks? |
| 0x81 | `02 00 FF 07` | `00 00 FF 3F` | stick state (02 = no stick?) |
| 0x83 / 0x84 | – / `12 06` | `74 09` / `89 09` (2420 / 2441) | C0 0x84 = R7 |
| 0x88 | 2 | ASCII `42PT` | model code |
| 0x89 | 2 | error 3 | FlexPuff-like register, needs payload |
| 0x90 | 60 | 2 | **not battery %** (60 with a near-full battery, unchanged through smoking and charging) |
| 0x8C, 0x8E | 2 | 2 | **no plain brightness or vibration registers on the ONE** (explains error 2 on R10/R11) |

Counters between two ONE reads 31 min apart: sticks +2, puffs +18,
heating time +373.5 s. So puffs and time do count per stick.

### Last-session record, three samples

| idx | 0-1 | 2-3 | 4-7 (ONE) / 2-5 (charger) | … | u16 | u16 |
|---|---|---|---|---|---|---|
| ONE, read 1 | N | 3720 | last session start (device clock) | `00 00 00` | @11 = 263 | @13 = 565 |
| ONE, read 2 | N + 2 | 2690 | a later session start | `00 00 00` | @11 = 365 | @13 = 728 |
| charger | M | – | last session start | `90 00 00` | @9 = 365 | @11 = 756 |

The two trailing u16s are probably durations (365 s ≈ a full 6-minute session; @13 might be
half-seconds incl. preheat). To pin them down: note the start/end time and puff count of one
stick, then re-read 0x85 and 0x86.

## Payload probe, stage 1 (ILUMA ONE, 2026-12-13)

| Frame | Reply | Reading |
|---|---|---|
| `00 C0 07 04 04 00 00 00 08` (C0 reg 0x13, sub 04) | `00 C0 A7 04 02 01 00 00 C0` | error 2: register exists, sub-id 04 doesn't |
| `00 C9 05 22 03 00 00 00 17` (C9 reg 0x89, sub 03) | `00 08 85 22 03 00 00 00 FB` | **data**: echoes sub 03, value 00. Same form as [R]'s FlexPuff read (where 00 = off); the ONE has no FlexPuff in the official feature lists, so the meaning is open |

No side effects seen. The script's "other frame" label was a classifier bug (fixed).

## Payload probe, full (ILUMA ONE, 2026-12-13)

Log: `docs/captures/payload-IQOS-ILUMA-ONE-20261213T005934Z.json`. 31 data, 19 error 3, 10 error 2.
No side effects seen (0x89 sub 03 still reads 0, same as stage 1).

Error codes with a payload: **error 2 = this sub-id doesn't exist**, error 3 = still the wrong
shape (or the sub-id isn't readable this way).

| Reg | Sub | Reply | Reading |
|---|---|---|---|
| **C9 0x89** | 01 / 02 / 03 / 04 / 05 | `<sub> <value> 00 00`: 0 / 0 / 0 / **1** / 0 | **a settings group** (on/off flags keyed by sub-id, like [R]'s 0x24 group on the holder models). Which setting each sub-id is still needs one toggle in the official app or a known-state device. |
| C9 0x89 | 00, 06, 07 | error 3 | not in the group |
| C0 0x09 / C0 0x0D / C9 0x09 | various | contain the same u32 timestamp (C9: 2 s later) | **a date years before the project** on the device clock. Likely first-use / activation date. |
| C9 0x0D | 00 | 24 B; u32 @3 = a recent device time | event record with a recent timestamp (last wake or charge?) |
| C0 0x0E | 00 / 01 / 02 | 14 B each, different | ? (01 and 02 look like counters: `A4 0C 30 43 01`, `B2 24 40 27 01`) |
| C0 0x05, C0 0x0F | 00–04 | echo the sub-id | nothing stored |
| C9 0x0A | 00 / 01 | 16 high-entropy bytes + 1 byte | **stable while idle, new value after each smoke** (13 Dec test): usage-bound, maybe a signed or encrypted usage record. Not copied here; raw only in the gitignored capture. Don't publish. |
| C9 0x15 | 01 | 16 high-entropy bytes + `10 01` | **changes on its own** (charger: new value on every read; ONE: changed once in 30 min): a rotating nonce or challenge. Raw only in captures. |
| C0 0x13 | 00–04 | error 2 | exists, but none of these sub-ids |
| C0 0x15 | 00 / 01 | zeros (4 B / 24 B) | empty buffer? |

## Payload probe, ILUMA charger (2026-12-13 01:05 UTC)

Log: `docs/captures/payload-IQOS-ILUMA-20261213T010529Z.json`. 42 data, 17 error 3, 13 error 2. No side effects seen.

## ONE vs charger, side by side

| What | ILUMA ONE (M0004) | ILUMA charger (M0001) |
|---|---|---|
| Usage counters, C9 0x86 | 24 B: sticks, puffs, time | 14 B: sticks, time, no puffs |
| Last session, C9 0x85 | 24 B, timestamp @4 | 14 B, timestamp @2 |
| Clock, 0x04 | ~22 min fast | ~2 min slow |
| 0x90 (60) | on C0 | on C9 (holder); **not battery %** |
| Lock, 0x10 | on C0 | on C9 |
| **Settings group** | **C9 0x89**, sub 01–05 (04 = on, rest off). 01 = Auto Start? (off; the ONE needs a button press) | **C9 0x93**, only sub 01 = **Auto Start, on** (confirmed: the holder starts when a stick goes in); sub 02 and 04 give error 3 |
| Charge-start vibration, C9 0x13 | not present | **sub 02** (not [R]'s 04); value byte `09` = off in [R]'s coding |
| Brightness, 0x8E | not present | on C0 (`3C`) |
| Vibration settings, 0x8C | not present | on C9 (`03 00 00 00`) |
| **Event log, C9 0x09** (sub = entry, newest first) | entries 0–1: type 02, both on the first-use date, 2 s apart; 2+ empty | 0–2: type 02; 3–4: type 13 (times below, "Smoke and charge test") |
| Early date stamp, C0 0x0D sub 02 u32 @4 | = first-use date | a date ~1 month after the ONE's |
| 16-byte high-entropy blobs | C9 0x0A sub 00/01, C9 0x15 sub 01 | same registers | 

Log entry layout (14 B): `<index> 00 <u32 time> <type> 00 00 <…>`. Charger entries 0–2 end `14 7A 03`, the ONE's `0C 64 14` / `14 64 14`.

Open questions: what the log records (not smoking, charging or holder docking; see below), what each settings
sub-id is, and whether the charger's "sticks" count is really sticks (it looks high for the time since the
date stamp).

## Smoke and charge test (2026-12-13, ILUMA ONE + charger)

Tool: `tools/snapshot.py` (13 reads per device; only new frame: log entry 3). Snapshots
`docs/captures/snap-*` (gitignored). Device times corrected by the measured clock offset
(ONE +22 min, charger −142 s; both stable to a few seconds over hours).

Steps (minutes from baseline): baseline → idle (+5) → charger stick (holder out +7.5, ~5.5 min
heating, 9 puffs, back in +15) → ONE stick (+18, ~4.5 min, 5 puffs) → USB charge (ONE 6 min,
charger 14 min) → snapshots after each.

| Register | Result |
|---|---|
| C9 0x86 counters | +1 stick on each. ONE puffs **+3** for 5 noted puffs. Time counter +752 (ONE) / +784 (charger) units |
| C9 0x85 last session | new record per stick; the time is the **session start**: ONE 14 s before the noted start. Charger reads 3.5 min before the noted holder-out: unexplained |
| Session length field (ONE u16 @13, charger u16 @11) | equals the counter increase exactly. Unit is **not ¼ s**: 752 units for a ~277 s session (≈0.37 s), 784 for ~334 s (≈0.43 s). Unit unverified; the app no longer shows hours |
| C9 0x09 event log | **unchanged** by smoking, holder out/in, and USB charging, on both devices |
| C9 0x0A blobs | identical over 30 min idle (5 reads), **new value after smoking** on both devices, unchanged by charging |
| C9 0x15/01 blob | charger: new value on every read; ONE: changed once in 30 min idle, changed after the stick and again after charging |
| 0x90 | 60 on both, every read, with both batteries near full: **not battery %** |
| Charger C0 0x81 `xx 01 yy zz` | `yy` 56 → 67 over the 15-min charge (charger battery?), `zz` 28/29 → 36 after the stick (temperature?). Unverified |

### Event log times vs our connections

The charger's five entries (types 02 and 13, spread over two days) were checked against our
connection history and the macOS `bluetoothd` log. Three predate our first scan; one came 39 s
after a disconnect, with no connection at that moment; one had no Bluetooth contact within
±8 min. Dozens of other connections left no entry. So it is **not a pairing or connection log**.
Later work (below) shows type 02 = boot record, type 13 = power-up after reset.

## Full event log, ILUMA charger holder (2026-12-14 22:22Z, USB, `tools/usb_eventlog.swift`)

Read C9 0x09 sub 0, 1, 2… one at a time (plain reads, same frame as EV0–EV2 with a bigger index).
**137 entries (0–136); index 137 → error 3** (out of range). No reboot, nothing new logged by the read.
Reply: `08 89 02 | idx 00 | u32 time | type | 7-byte tail | crc`. Times below are relative.

| Entries | When (day 1 = oldest) | Type | Tail |
|---|---|---|---|
| 0–9 | days 3–6, 2–4 a day | 02 | `00 00 14 7A 03 00 00` |
| 10–13 | day 3: 02, then 13 `0A` + 13 `0E` 7 s later, then 13 `08` 9 min later | 02 / 13 | 13: `00 00 00 xx 00 00 00` |
| 14–22 | days 1–3 | 02 | as above |
| 23–26 | day 1: the same 02 → 13 `0A`/`0E` (40 s) → 13 `08` (9 min) sequence | 02 / 13 | same pattern |
| 27–136 | **day 1, one per second for 110 s** | 02 | as above: 110 boots in 110 s |

Reading (type 02 = boot record, type 13 = power-up after reset, from the DUO work above):
- The **ILUMA holder restarts 2–6 times a day** in normal use. Not caused by our connections.
- **The 02 → 13 `0A`+`0E` (≈ 7–40 s later) → 13 `08` (≈ 9 min later) sequence happened twice**, identically.
  Looks like one kind of event with stages; the `08/0A/0E` byte is probably a reset cause or stage code.
- **Day 1: a boot loop**, 110 restarts at 1 s intervals. Probably a flat or failing holder battery
  in the charger.
- 137 entries cover only ~5 days here, and 110 of them are the loop: the log is a ring and the loop pushed
  older entries out.

## Event log, ILUMA ONE (2026-12-14 22:28Z, USB)

Only **2 entries**, both type 02 on the first-use date (2 s apart, tails `0C 64 14` and
`14 64 14`); entries 2+ are all zeros. **The ONE has not restarted once since first use**, while the
ILUMA charger's holder restarts 2–6 times a day. So the holder restarts are specific to the two-piece
ILUMA (most likely each time the holder is docked or undocked, or runs flat), not normal firmware behaviour.

## Full event logs, Originals DUO (2026-12-14 22:32Z, USB, holder docked)

Same reader, C9 then C0. Both stop at all-zero entries (no error code), so the ring isn't full.
Reads caused **no restart**: newest entries are ~7 h older than the charger clock read right after
(C0 0x04 = 2023-11-17 10:57:17; the C9 02 + 13 pair at 03:38:55/58 is the documented mid-sweep reboot of 15:14Z).

| Log | Entries | Types (count) |
|---|---|---|
| Holder C9 0x09 | 122 | **03 (102)**, 13 (12), 02 (6), 14 (2) |
| Charger C0 0x09 | 81 | **03 (53)**, 02 (26), 10 (1), 20 (1) |

- **Holder times are mostly 2010-01-01/02**: its clock restarts at 0 after power loss (see "Holder clock" above),
  so the holder log order is by index, not time.
- **New type 03 dominates both logs and comes in pairs**: one entry with tail `00 00 00 00 00 00 00`, one with a
  flag at tail byte 5: holder `01` or `10`, charger `20`, `40`, `48`, `02` (some charger ones carry an extra u16 at
  tail byte 1–2: `FD 01`, `7D 38`, `BB 3C`, `3F 00`, `0A 00`). Holder `01` pairs are 0–14 s apart; holder `10` pairs
  are **exactly 20 min apart**. Reading: a fault/status flag raised and
  cleared. Too rare for one per stick (charger: ~2 pairs a week in mid-2023).
- Type 02 tails carry firmware bytes as before (holder `0A 04 03`, charger `15 02 01`), with `0C`/`14`/`04` in byte 2
  and once `80` in byte 1. Type 13 tails: `08`, `06`, or `13 10` at bytes 1–2. Types 10, 14, 20 once or twice each.
- Charger log spans about 5 months on its (years-behind) clock, then the DUO was unused until this project.

## Full event log, plain DUO charger (2026-12-14 22:36Z, USB, no holder)

C0 0x09: **283 entries** (stops at zeros, 285). Charger clock read after: 9 h 7 min since 2010-01-01, so it
**restarted from zero after its last power loss**; all log times are 2010-01-01…15 and only order is usable.
Newest entries (02 at 01:55:24 / :27, ~7 h before the clock read) are the documented sweep reboots: no restart
from tonight's read.

| Type | Count | Tail |
|---|---|---|
| 03 | 166 | pairs as on the Originals: `00…` + flag `48` (19), `20` (10), `02` (7), `01` (1); new form **`00 40 00 04`** (44) |
| 02 | 97 | boot record, `xx 14 07 02` = firmware; many at time 0 = **booted after going flat** |
| 11 | 15 | new: `00 11 <u16> <2 bytes> 79 <byte>`, e.g. `11 0E 01 C2 79 89`. Unknown |
| 10 | 4 | as the Originals' single 10 |
| 01 | 1 | new |

Compared with the Originals DUO charger (81 entries, 26 boots), the plain DUO has many more boots from a flat
battery, which fits a charger that sat unused and drained repeatedly.

## Charger without holder (ILUMA M0001, 2026-12-14)

Charger on USB, holder **out** (battery notify: holder not connected), 19 info reads after connect:

- **Every C0 read answered**: S1 serial, R3 Codentify, R5 firmware, R10 brightness, R7 (reg 0x84),
  DT early date stamp (C0 0x0D sub 02).
- **Every C9 read timed out (no reply, no error frame)**: U1 counters, CLK clock, U2 last stick,
  S2/R4/R6 holder serial/Codentify/firmware, R11 vibrations, R18 lock, EV0–EV2 event log,
  R16 Auto Start flag (0x93/01), CV charge-start vibration (0x13/02).

**Reading (🔬, one observation):** on the two-piece ILUMA, address **C9 is the holder itself**,
reached by the charger relaying over the holder contacts. C0 is the charger. So the stick and
time counters, last-stick record, clock, event log and the settings in C9 0x93 / 0x13 are
**stored on the holder**, not the charger. Fits that the charger's high "sticks" count was
read with the holder inside: it's the holder's count.

Consequences:
- Swapping holders between chargers should carry the counters with the holder (untested).
- Auto Start and charge-start vibration sit in the holder's register space even though they
  sound like charger features. Unverified: whether the charger keeps its own copy.
- The ILUMA ONE (M0004) answers C9 too; it's one unit, so no difference there.
- App: after the first C9 timeout with holder out, the remaining C9 reads
  are not sent and show "holder not in charger".

The event log (C9 0x09) is therefore the holder's log, not the charger's. Opening the cap with
the holder inside already drops the holder link (PROTOCOL.md, 2026-12-12), and C9 does time out
then too: confirmed 2026-12-14 (lid open, holder inside, all C0 reads fine, U1
timed out). C9 needs the holder linked, i.e. inserted **and** lid closed. Holder taken out and put back without smoking: **last stick (U2)
unchanged**. So 0x85 records heat sessions, not undocking or lid opening (fits the smoke test).

Open: does C9 come back the moment the
holder is reinserted, or only after a wake?

## IQOS 3 DUO / Originals DUO (2026-12-14, from the app's read-info, raw logs)

Two pocket chargers (model A1505). Advertised names `DUO` and `IQOS Originals DUO`; 0x2A24
`DUO` / `IQOS 3.1`; firmware strings "IQOS 3.1 (DUO) SW Charger v20.7.2" and "IQOS 3.1 SW
Charger v21.2.1". Same SCP framing, same CRC, same first-write refusal (retry works).

- **C0 answers:** serial (S1), Codentify (R3), firmware (R5), brightness R10 (`55` = 85), R7 (14 B).
  C0 0x0D sub 02 (date stamp): no reply.
- **C9 (holder) answers only when the holder has charge.** With a flat holder every C9 read got no
  reply at all (not even an error), even with the holder docked. After ~1 h on USB: S2, R4,
  firmware R6 (holder v10.4.3.112), R11 (`03 00 00 00`), U1, CLK, U2, EV0, EV2 answer. R18 (lock)
  and EV1 (C9 0x09 sub 01): no reply.
- **U1 (C9 0x86), 14 B** (raw values redacted). The ILUMA-charger decode (u32 sticks @0) gives an
  impossibly large number: wrong. Candidates: u16 @0 = sticks, u16 @2 = unknown,
  u32 @4 = time counts (≈ 5.7 min per stick at 0.4 s/count, close to the IQOS 3 session
  length), u32 @8 = puffs? (≈ 5.8 per stick). Unverified; the app shows raw for non-ILUMA models.
- **Holder clock (C9 0x04)** reads 2023-11-17: ~3 years behind. Most likely the clock **stopped
  while the holder was flat** and resumed when charged.
- **Event log (C9 0x09):** entry 0 = type **13**, 2088 s before the clock read (when the flat holder
  had charged enough to wake). Entry 2 = type 13 at **t = 3 s** (written before the
  clock was ever set: first power-up). Last session (U2) = `40 00 …` (time 0: none recorded).
  → **Type 13 looks like "holder powered up after a dead battery / reset".** That fits the ILUMA
  charger's type-13 entries. Type 02 is still unknown.

### Holder swap (2026-12-14, Originals DUO holder → DUO charger → back)

- Through the other charger the holder's S2, R4, R6, R11, U1, U2 and event log (C9 0x09) were
  **byte-identical**: those live in the holder. Docking into another charger wrote **no event**.
- **C9 0x04 (clock) belongs to the charger**, even though the reply comes from source 08: in the DUO
  charger it read 4 534 s (≈ that charger's uptime since its flat battery was charged); back in
  the Originals DUO it read exactly 613 s more than 10 min earlier, matching real time. So the
  Originals DUO charger's clock is ~3 years behind (it stopped while flat), and the holder's events
  are stamped with whatever charger clock it sat in.
- Event 1 (C9 0x09 sub 01) answered in both later reads: **type 03**, 704 s before the type-13 entry
  (its earlier timeout was a one-off). Types seen so far: 02, 03, 13.
- Lock (R18) and date stamp (C0 0x0D sub 02): no reply on either DUO charger.

### DUO counters confirmed (2026-12-14)

A ~30 s heat with no puffs moved U1 by: **sticks u16 @0** (+1), **time counter u32 @4** (+69 ≈ 28 s at
0.4 s/count, supports that unit), u32 @8 unchanged (puffs? confirm with a stick with puffs). u16 @2
unknown. The app decodes this for models `DUO` / `IQOS 3.1`, puffs shown with "?".
Sweep note: the Originals DUO **dropped the link (connection timeout) on C0 reg 0x02**; its clock
showed no reset. Unknown registers get no reply at all on DUO firmware. Sweep stopped; don't resume.
Wake: the DUO chargers start advertising (show up in Chrome's device picker) when the holder is
**removed or inserted**, not on a short button press like the ILUMAs.

### Originals DUO sweep (2026-12-14, `sweep-IQOS-Originals-DUO-20261214T15*.json`)

Plain reads 0x00–0x9F on C0 and C9, three runs (link dropped at random points: C0 0x02, 0x3A, 0x20,
C9 0x1B; clock checks showed no reboot). Unknown registers: **no reply** (217); error 2 only 3×,
error 3 on C9 0x0A and C9 0x8B (sub-id registers, like the ILUMAs).

| Reg | C0 (charger) | C9 (holder) |
|---|---|---|
| 0x00 / 0x01 / 0x0C | firmware / serial / Codentify | same, holder's own |
| 0x03 | `DA 07 01 01` (epoch) | – |
| 0x04 | **charger clock** | same clock |
| 0x09 | 14 zero bytes | event log, entry 1 (plain read) |
| 0x0A / 0x8B | – | error 3 (needs sub-id) |
| 0x11 | `00 01 01 43` | `80 00 00 84` |
| 0x16 | copy of 0x00 | – |
| 0x80 | `1E 05 00 00` | 24 B status block |
| 0x81 | `B8 00 19 1E` | `00 00 FF 07` |
| 0x84 | R7 (14 B) | `E3 03 00 00` (= 995; also in 0x83) |
| 0x85 | `00 03 00 00` | last-session-style record, **now holds a timestamp ≈ the link drop** (was all zero before) |
| 0x86 | 24 B, mixed values (raw only in capture) | **usage counters** (see above) |
| 0x87 | `60 27 01 00` | `09 06 00 10 02 02 00 10 …` |
| 0x8C | `00 00 00 00` | vibration `03` |
| 0x8D | – | `DC 05 39 0E` (1500, 3641: mV?) |
| 0x8E | brightness `55` | – |
| 0x90 | – | **`64` = 100: holder battery %** (matches GATT holder 100%) — unlike the ILUMAs' constant 60 |
| 0x91 / 0x92 | – | `64 56 A4 00` / `80 C2 00 00` |

**After the sweep (read at 15:21:42Z):** the holder event log gained two entries, both during the
sweep: **type 02 at 15:14:19Z**, then **type 13 (power-up) 3 s later**. So the holder **rebooted**
once mid-sweep; that is what dropped the link at C9 0x1B. The type 02 time equals the clock value read
from C9 0x04 a few registers earlier and the new C9 0x85 / U2 timestamp. Its payload `00 00 14 0A 04 03 00`
contains `0A 04 03`, the same bytes as the holder firmware field in C9 0x00. Guess: type 02 = reset
cause or firmware/boot record. Charger clock continuous (+912 s over 912 s real); counters unchanged.

### Plain DUO charger sweep (2026-12-14, `sweep-DUO-20261214T152447Z.json`, C0 only, fw v20.7.2)

Same answering set as the Originals charger, small differences: 0x11 = zeros, copy of 0x00 at **0x12**
(Originals: 0x16), 0x83/0x88 silent. 0x98–0x9F: "write refused" ×8 at the end (link degrading, not
retried). Four link drops (0x02, 0x03, 0x1C, 0x59).

**Type 02 = boot record, confirmed.** C0 0x09 (plain read) returned `00 00 | 0F 1B 00 00 | 02 | 00 00 14
14 07 02 00`: entry 0, time 6927 s, type 02, and `14 07 02` = this charger's firmware bytes from C0 0x00.
Time 6927 s is 2 s before the 0x04 clock read (6929 s), i.e. the drop at 0x03 was a **charger reboot**,
which logged a type 02 with its firmware version. Same pattern as the holder (type 02 with holder fw bytes,
then type 13). The RTC survives these reboots (continuous across the run). This charger's clock reads
~2 h since 2010: it restarted from zero when its battery was last flat.

**Conclusion: sweeps reboot DUO firmware (charger and holder).** Harmless so far (no counter or setting
changes), but no more DUO sweeps.

### Originals DUO over USB (2026-12-14, `usb-snapshot-Originals-DUO-*`, `usb-sweep-Originals-DUO-*`)

Read-only, `tools/usb_probe.swift`. No reboots or link drops over USB (unlike the BLE sweeps).

- **C0 0x81 = `<u16 ?> <charger %> <temp °C>`.** Bytes 2–3 are identical to bytes 2–3 of the GATT
  battery characteristic `f8a54120` (`0F 00 44 24 …` vs `D2 00 44 24`), and stepped 68→71→73 % and
  36↔35 °C within one 30 s read of the BLE notifications (a parallel BLE log). Bytes 0–1
  (`D1`/`D2 00`, 209/210) unknown. **This is the charger battery % over USB.**
- **C9 0x90 = holder battery %** (`64` = 100), as in the BLE sweep; matches GATT byte 6.
- C0 0x84 bytes 0–3: u32 rising ~1/s while charging (4 361 097 → 4 361 710 in 603 s), slowing as %
  rose. Unknown (charge counter?). C9 0x83 / 0x84 jitter (6696–6700, 996–997): holder voltages?
- **0xA0–0x3FF on C0 and C9: no reply at all** (1 728 plain reads), device still answering
  afterwards. So on DUO firmware the plain-read register space ends at 0x9F.

### M0011 "IQOS ORIGINAL ONE" over USB (2026-12-14, `usb-snapshot-M0011-*`)

No Bluetooth; USB only. One-piece device: **everything answers on C0, nothing on C9** (all 18 C9
reads silent for 10 min). Its C0 looks like a DUO **holder**, not a DUO charger:

- **C0 0x90 = battery %** (`50` = 80), the register that holds the holder % on the DUO (C9 0x90).
- **C0 0x84 u16 rose 782 → 796 over 10 min on USB** (one read later: 792). Same register as the DUO
  holder's C9 0x84 (996–997 at 100 %). 🔬 Guess: battery in 0.1 % steps (79.6 % vs 80 % from 0x90).
- C0 0x81 = `05 00 FF 07` (DUO holder C9 0x81 = `00 00 FF 07`), C0 0x80 = 24-byte holder-style status
  block, C0 0x92 = `80 C2 00 00` (same as DUO holder). C0 0x86/0x87/0x12/0x16/0x83/0x8D/0x91: silent.
- C0 0x04 clock reads 2025-12-04 (u32 seconds since 2010): running, about a year behind real time.
- Serial kind 54/94, firmware bytes `16 00 3C 04 0B …`.

### M0011 full plain-read sweep over USB (2026-12-14, `usb-sweep-M0011-*`)

C0 `0x000`–`0x3FF` (C9 is silent on this model). **Reading C0 `0x002` rebooted the device**: it
answered `C0 82 00` (empty), then dropped off USB and re-enumerated a few seconds later (clock and
battery unchanged). Same register that dropped the DUO's BLE link: **never read 0x002 on IQOS 3-era
firmware.** Resumed from `0x003`; no further drops. 43 registers answer:

| Reg | Reply payload | Notes |
|---|---|---|
| 0x000 / 0x001 / 0x00C | firmware / DUSN (kind 54/94) / Codentify | |
| 0x003 | `DA 07 01 01` | epoch 2010-01-01, as on DUO |
| 0x004 | clock u32 | 2025-12-04, running |
| 0x005, 0x007, 0x010 | 4 zero bytes | |
| 0x008 | empty | |
| 0x009 | error 3 | event log, needs sub-id (as on DUO holder) |
| 0x011 | `00 00 00 48` | |
| 0x080 | 24 B holder-style status block | |
| 0x081 | `00/05 00 FF 07` | holder layout, not the charger battery layout |
| 0x082, 0x08E | 14 zero bytes | |
| 0x084 | u16 rising while charging (782–796) | battery in 0.1 %? |
| 0x085 | 14 B, last byte `25` | last-session style |
| 0x089 | `01 00 00 00` | |
| 0x08A | empty | |
| 0x08C | `03` | vibration? (DUO holder: `03`) |
| **0x090** | `50` = **80 %** | **battery %** |
| 0x092 | `80 C2 00 00` | same as DUO holder |
| 0x0A0 | 4 zero bytes | |
| 0x0A1–0x0AD, 0x0AF | empty replies | register exists, no data |
| **0x181** | `5E 00 5F 1E` | the one-piece battery register from prior art. Byte 3 `1E` = 30 °C fits; bytes 0–2 don't match the 2 mV / % layout (95 ≠ 80 %). 🔬 |
| 0x184 | `00 00 00 00 0B 00 00 00 65 00 64 00 00 00` | 101, 100 |
| **0x186** | 24 B: `00 05`, the DUSN device number, u32 time (a date before the project; since 2010), u16 365, `00 02`, u16 693 | candidate: first-use / activation record plus counters (365 sticks? 693?). 🔬 |
| 0x187 | `60 27 01 00` | same as DUO C0 0x87 |
| 0x18C | 4 zero bytes | |

No register in the plain space looks like the DUO-style counter block (C9 0x86). Counters and history
may need the extended reads (`00 06` supported-commands list, `01 01` history metadata on C0).

### Event log across firmwares (2026-12-14)

Every type 02 entry seen so far has payload `00 00 <r> <f0 f1 f2>`, where `f0 f1 f2` equal bytes 2–4 of
that unit's firmware register (0x00): ILUMA holder `7A 03 00`, ILUMA ONE `64 14 00`, DUO holder
`0A 04 03`, DUO charger `14 07 02`. `<r>` is `14` in all but one entry (ILUMA ONE: `0C`); maybe the
reset reason. So **type 02 = boot, with the firmware that booted**, and the ILUMA type 02 entries
were reboots, not pairings. Type 13 = power-up after a flat battery. With enough history,
a change in `f0 f1 f2` between entries would show a firmware update.

### Session-time counter unit (2026-12-14)

Stopwatch stick on the ILUMA charger: button 0 s → fully lit 21 s → end-of-session vibration at
337 s → LEDs off at 367 s; 13 puffs taken (count uncertain: 10 or 13). Last-session record: session count u16 @11 = **768**. Together with 13 Dec
(782 counts, ~334 s to the end): **≈0.44 s per count, measured to the end-of-session vibration**
(2.28 and 2.34 counts/s). DUO short heat (69 counts / ~30 s) fits. ONE gave ~0.37 with rough times.
The app now uses 0.44 s (`HEAT_COUNT_S`) for lifetime hours and the average session per stick.
Byte 1 of the record was 08 (9 puffs, 13 Dec) and 06 now: maybe detected puffs, unconfirmed.
