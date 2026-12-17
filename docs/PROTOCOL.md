# IQOS BLE protocol notes

Status: working notes. Marked 🔬 where unverified; dated sections record what we tested on
our own devices (ILUMA, ILUMA ONE, 3 DUO, ORIGINAL ONE).

This document describes the protocol in our own words, first based on reading two open-source
projects, then on our own read-only tests. It's a description of observed facts such as UUIDs, byte values and field
positions. It doesn't copy their code. Our implementation is written from this document; no code was copied or translated, so the
project can be licensed independently of them.

## Sources

| Key | Project | Language | Version / commit | Date | Licence |
|---|---|---|---|---|---|
| **[R]** | [V-VX/iqos](https://github.com/V-VX/iqos) | Rust | 1.1.1 / `0651c53` | 2026-04-22 | GPL-3.0 |
| **[J]** | [mluis/iQOS.js](https://github.com/mluis/iQOS.js) (`@0x77/iqos`) | JS, Web Bluetooth | 1.0.2 / `eae9251` | 2019-09-19 | GPL-3.0 |


[R] is the main source. It targets the ILUMA family, is actively maintained, and has a
hardware test harness. [J] is about 80 lines, predates ILUMA (IQOS 2.4 / 3 era), and
only reads battery notifications. It is still useful because it confirms the GATT
layout has stayed the same since about 2019, and that Web Bluetooth works at all.

**Confidence tags** used below:

- ✅ **both**: [R] and [J] agree.
- 🟢 **R-tested**: only in [R], and exercised by its hardware test harness with read-back.
- 🟡 **R-only**: only in [R], with no read-back verification.
- 🔬 **ours**: our own inference from the data (for example the checksum). Needs verification.
- ⚠️ **suspect**: a value that looks inconsistent. Don't send it until verified.

---

## 1. Discovery

### Advertised name → model ([R] 🟡)

[R] picks the model by a case-insensitive *substring* match on the BLE local name. The
order of the checks matters, most specific first:

| Name contains | Model | Form factor |
|---|---|---|
| `ILUMA I PRIME` | ILUMA i PRIME | holder + stick |
| `ILUMA I ONE` | ILUMA i ONE | one-piece |
| `ILUMA I` | ILUMA i | holder + stick |
| `ILUMA PRIME` | ILUMA PRIME | holder + stick |
| `ILUMA ONE` | ILUMA ONE | one-piece |
| `ILUMA` | ILUMA | holder + stick |
| anything else | Unknown | n/a |

Example from [R]'s tests: `IQOS ILUMA i PRIME`. The full names, including any serial
suffix, are **not documented**. Non-ILUMA models (IQOS 3 / 3 DUO / MULTI / ORIGINALS,
lil SOLID) aren't classified by [R]. [J] used `acceptAllDevices` with no name filter.

**Observed advertisement** (2026-12-12, ILUMA ONE, model M0004, before its first OS pairing, macOS scan
`docs/captures/survey-20261212T*-awake.json`):

| Field | Value |
|---|---|
| Local name | `IQOS ILUMA ONE` (no serial suffix) |
| Advertised service | `daebb240-b041-11e4-9e45-0002a5d5c51b` (core service) |
| Manufacturer data | company ID 547 (0x0223), payload `01 00` (meaning unknown) |
| When | after a wake. Early tests suggested a **full power-on (hold ~4 s)** was needed, but on 2026-12-12 we found a **short press (<1 s) is enough on both the ILUMA charger (M0001) and the ILUMA ONE (M0004)** |

**Web Bluetooth note:** filter by the **service UUID** (an ILUMA charger advertised without
a name, see Tested devices). `namePrefix: "IQOS"` is only an extra filter. The device must be powered on just before `requestDevice()`.

### GATT layout (✅ both)

**IQOS core service** `daebb240-b041-11e4-9e45-0002a5d5c51b`

| Characteristic | UUID | Use | Source |
|---|---|---|---|
| SCP control point | `e16c6e20-b041-11e4-a4c3-0002a5d5c51b` | Command write + response notify | ✅ |
| Battery information | `f8a54120-b041-11e4-9be7-0002a5d5c51b` | Read / notify battery | ✅ |
| Device status | `ecdfa4c0-b041-11e4-8b67-0002a5d5c51b` | Unknown, found by [J] but never used | [J] only |

**Device Information service** `0x180A` (standard, [R] 🟢)

| Char | Field |
|---|---|
| `0x2A24` | Model number |
| `0x2A25` | Serial number, **blocked in Web Bluetooth** (GATT blocklist) |
| `0x2A28` | Software revision |
| `0x2A29` | Manufacturer name |

In Web Bluetooth, list both the core service and `device_information` in `optionalServices`.

### Tested devices

#### ILUMA ONE, model M0004 (2026-12-12, `survey-20261212T094541Z.json`, gitignored)

Connected from macOS (bleak). **On the first connection macOS showed an OS pairing prompt
("Connect"), which we accepted**, so the device requests bonding at some point. Which
step triggers it (connect, a read, or subscribing) is unknown; see §2 and §8.1. No app-level
auth or handshake was needed; all reads then succeeded.

**Device Information** values. All strings are **NUL-terminated**, so strip the trailing `00`:

| Char | Raw (ASCII, NUL-terminated) |
|---|---|
| `2A24` model | `M0004` (= ISED model suffix on the label) |
| `2A25` serial | present, 20 characters (redacted here). Blocked in Web Bluetooth |
| `2A28` software | `IQOS 4.0M SW v141.4.1` |
| `2A29` manufacturer | `Philip Morris Products S.A.` |

**Core service** `daebb240-…`: 7 characteristics. Four of them aren't in either repo
(marked 🆕):

| UUID | Properties | Value read (idle, no stick) | Notes |
|---|---|---|---|
| `e16c6e20` SCP | write, notify | n/a | as documented |
| `f8a54120` battery | read, notify | `07 00 41 23 3E 0E` | 6 bytes (no holder byte). `byte[2]`=0x41 → **65 %**, consistent with [R]/[J]. 🔬 `u16le(bytes[4..5])`=0x0E3E=3646 → maybe **3.646 V** cell voltage (check against SCP R7). `byte[0]`=07, `byte[3]`=0x23 unknown |
| `ecdfa4c0` device status | read, notify | `03 00 00 02 00` | meaning unknown |
| 🆕 `0aff6f80` | read | `00 00 05 00 08 01` | unknown; maybe version/config |
| 🆕 `fe272aa0` | write | n/a | unknown. ⛔ **DO NOT WRITE**: purpose unknown, could be firmware update (DFU) or config |
| 🆕 `04941060` | read, write, write-no-resp | `00 00 00 00` | unknown. ⛔ **DO NOT WRITE**: purpose unknown, could be firmware update (DFU) or config |
| 🆕 `15c32c40` | read, notify | `00` | unknown, maybe a lock/state flag |

No notifications arrived during the 20 s listen (idle, no stick inserted or removed). Next: listen while charging,
heating, or during a puff session to see which characteristics change.

#### ILUMA charger (pocket charger + holder), model M0001 (2026-12-12, `survey-20261212T094805Z.json`, gitignored)

The second device we tested is a **two-piece ILUMA** (holder + pocket charger). Our guess is
plain ILUMA, since that is the generation the "4.0" software string points to. The exact
variant (ILUMA vs PRIME) isn't confirmed.

- **Advertisement: no local name was captured.** The advertisement contained the core
  service UUID `daebb240-…` (✅ confirmed in the JSON) plus manufacturer data 547 (0x0223)
  `01 00`. Same manufacturer data as the ILUMA ONE;
  TX power 6. 🟡 The script stops scanning at the first hit, so a name in a later
  scan-response may have been missed. **Implications:** name-based model detection ([R]) fails
  here. Web Bluetooth must filter by service UUID (and/or `manufacturerData`
  `companyIdentifier: 0x0223`). Take the model from DIS `2A24` (`M0001` / `M0004`), not
  from the name.
- Connect and read work with no app-level auth (the OS pairing prompt was already accepted, see §2), same GATT table as the ILUMA ONE (7 core chars).
- DIS: `2A24` = `M0001`, `2A28` = `IQOS 4.0 SW Charger v131.5.0`, `2A29` = Philip Morris
  Products S.A., `2A25` = serial (redacted). So `2A28` tells charger vs one-piece
  (`4.0M` on the ONE).
- `0aff6f80` = `00 00 05 00 08 01`, the same value as on the ILUMA ONE. `04941060` =
  `00 00 00 00`, `15c32c40` = `00`.

**Notifications while the holder was removed and reinserted twice** (no app-level step needed;
they start once you subscribe):

| t (s) | `f8a54120` battery | `ecdfa4c0` status | Event (inferred) |
|---|---|---|---|
| read | `0F 00 35 1E 64 0E 00` | `5B 00 00 00 01 00 00 48 0E` | holder in charger |
| 3.9 | `0F 00 35 1E 64 0E 64` | `5B 00 00 00 03 00 00 48 0E` | holder in |
| 8.3 | `07 00 35 1E 64 0E` | `03 00 00 00 30` | holder **removed** |
| 16.1 | `0F 00 35 1E 64 0E 00` | `1B … 00` → `1B … 05` → `5B … 05 … 48 0E` | holder **inserted** (detect, then handshake?) |
| 16.7 | `0F 00 35 1E 64 0E 64` | `5B 00 00 00 03 00 00 48 0E` | holder settled |
| 17.8 | `0F 00 35 1D 64 0E 64` | n/a | `byte[3]` 0x1E→0x1D |
| 21.7 | `07 00 35 1D 64 0E` | `03 00 00 00 30` | holder removed |

**Battery `f8a54120`: updated reading** (🔬 unless noted):

| Byte | Meaning | Evidence |
|---|---|---|
| 0 | flags. Bit 3 (`0x08`) = **holder connected to the charger contacts** (cleared when the cap opens, see below) | `0F` in / `07` out, here and `07` on the ONE (no holder) |
| 1 | `00` always | n/a |
| 2 | charger / device battery % | 0x35 = 53 %. ✅ matches [R]/[J] |
| 3 | 🔬 slowly drifting value, maybe **temperature °C** | 0x1E→0x1D (30→29); 0x23 = 35 on the ONE |
| 4–5 | 🔬 u16le **battery voltage, mV** | 0x0E64 = 3684 here; 0x0E3E = 3646 on the ONE |
| 6 | **holder battery %**, only present while the holder is in | `64` = 100 %. ✅ matches [J] (7-byte frame). Reads `00` right after insertion, then updates |

**Device status `ecdfa4c0`** (🔬): `byte[0]` looks like a state bitfield. `0x03` = no holder,
`0x1B` = holder detected (bits 3–4 added), `0x5B` = holder ready (bit 6 added). `byte[4]`
changes during insertion (`00`→`05`→`03`/`01`), maybe a holder/charge state code. The
9-byte form ends in `48 0E` = 0x0E48 = 3656, maybe the **holder voltage in mV**. The short
form while the holder is out ends in `30`. Short forms vary in length (5 / 7 / 9 bytes), so
the parser must handle variable lengths.

---

#### First Web Bluetooth session (2026-12-12, Chrome on macOS, `rawlog-20261212T101209Z-live.json`, gitignored)

Our app (M1, GATT reads + notifications only, no SCP) connected to both devices.

- **ILUMA ONE (M0004)** stayed connected for **159.6 s** and then disconnected without any
  action from us. Idle, nothing written. Battery notifications came at 31 s and 134 s, and
  only `byte[3]` changed: 0x22 → 0x21 → 0x20 (34 → 33 → 32). That fits the 🔬 temperature
  hypothesis (a device cooling down). `u16le(bytes[4..5])` stayed at 0x0E2F = 3631 mV at 59 %.
  Whether ~160 s is a fixed idle timeout or the device going to sleep is not known yet.
- **Second ILUMA ONE run** (`rawlog-20261212T102141Z-live-heat.json`, keep-alive off): idle
  for **221 s** with no disconnect, so the earlier ~160 s drop was **not** a fixed idle
  timeout. We then started a heating session and the link **dropped almost
  immediately** (one observation). No status (`ecdfa4c0`) or `15c32c40` notification arrived
  before the drop. **Hypothesis:** the one-piece device ends the BLE connection when heating
  starts. Open: whether it still advertises or accepts a connection while heating, and
  whether the charger (M0001) does the same. `byte[3]` again drifted down while idle
  (0x1F → 0x1E).
- **During that heating session** the ILUMA ONE did **not appear** in Chrome's device
  chooser, so it doesn't advertise while heating. The ILUMA charger (M0001), idle nearby, did
  appear but the connection failed (error not captured yet). A few minutes later the charger **connected
  without any button press**, picked straight from Chrome's chooser. So the charger seems to
  advertise while idle, unlike the ILUMA ONE (which needs the ~4 s power-on). Whether that
  depends on the holder being docked, or on the earlier OS bond, is not known yet.
- **ILUMA ONE right after the heating session ended** (`rawlog-20261212T102742Z-live-one-afterheat.json`):
  it **advertised again by itself** (no button press) and connected normally. Compared with
  the idle reading before the session (10:17):

  | Field | Before (idle) | After heating | Reading |
  |---|---|---|---|
  | battery `byte[2]` | 0x3B = 59 % | 0x35 = 53 % | one session ≈ 6 % |
  | battery `byte[3]` | 0x1F = 31 | 0x27 = **39** | 🔬 rises after heating: **strong support for °C** |
  | battery `u16le[4..5]` | 0x0E35 = 3637 | 0x0E1E = 3614 | 🔬 drops with charge: fits mV |
  | status `ecdfa4c0` | `03 00 00 02 00` | `03 00 00 0A 00` | `byte[3]` gains bit 3 (0x08): see below |

  At 67.7 s into the same connection we **pulled the used stick out**, and a status
  notification arrived: `03 00 00 0A 00` → `03 00 00 02 00`. 🔬 So on the ILUMA ONE,
  **status `byte[3]` bit 3 (0x08) = stick inserted** (one observation of each transition;
  every earlier idle ONE reading, without a stick, was `02`). The stick was still in when the
  session ended, which is why the bit was set after heating. Battery `byte[3]` was 0x26 = 38
  at 10.7 s, still cooling.
- **ILUMA charger (M0001), cap opened and closed** (`rawlog-20261212T103103Z-live-charger-cap.json`).
  We opened the cap. The frames are **identical to the "holder removed /
  inserted" sequence** seen in the first survey:

  | t (s) | battery `f8a54120` | status `ecdfa4c0` |
  |---|---|---|
  | 5.48 (cap opened) | `07 … ` (bit 3 off, 6 bytes, no holder %) | `03 00 00 00 30` |
  | 8.01 (closed) | `0F … 00` | `1B 00 00 00 00 00 00` |
  | 8.51 | | `1B 00 00 00 05 00 00` |
  | 8.60 | | `5B 00 00 00 05 00 00 48 0E` |
  | 8.63 | `0F … 64` (holder 100 %) | `5B 00 00 00 03 00 00 48 0E` (settled) |

  **The holder stayed in the charger; only the cap was opened.** So battery
  flags bit 3 (and the status `1B`/`5B` handshake) mean **"holder connected to the charger's
  contacts"** (cap closed and holder linked), not physical presence. Opening the cap breaks
  the link. Closing it triggers an observed ~0.6 s sequence on status:
  `1B…00` → `1B…05` → `5B…05` → `5B…03` (settled), with holder % reading `00` before `64`.
  Still unknown: whether removing the holder while the cap is already open gives a
  different signal, so the earlier "holder removed / inserted" events may have been
  cap events too.

- **ILUMA charger (M0001), plugged into USB** (`rawlog-20261212T184831Z-live-charger-plugin.json`).
  After a cap open/close, we plugged the charger in at 100.68 s:

  | t (s) | battery `f8a54120` | status `ecdfa4c0` |
  |---|---|---|
  | 52.76 (idle) | `0F 00 26 18 D8 0D 64` (u16 3544) | `5B 00 00 00 03 00 00 49 08` |
  | 100.68 (plugged in) | `0F 00 26 18 18 0F 64` (u16 **3864**) | `5B 00 00 01 03 00 00 49 08` (byte 3 → 01) |
  | 106.27 | `0F 00 26 18 50 0E 64` (3664) | |
  | 109.47 / 111.86 | `… 18 18 0F 64` / `… 19 18 0F 64` (3864) | |

  🔬 **Status `byte[3]` bit 0 (0x01) = USB power connected** on the M0001 (one observation,
  plug-in only). The suspected-voltage u16 jumps by ~320 at the same moment and then
  fluctuates, which fits a charging voltage. Battery `byte[3]` (suspected °C) climbs
  23 → 24 → 25 while charging. Charger % stayed at 38 for the 11 s observed. While idle the
  battery characteristic still notifies when only bytes 3–5 change (about every 35–50 s here).
  **Unplug confirmed** (`rawlog-20261212T185605Z-live-charger-unplug.json`, ~8 min later): status
  went `5B 00 00 01 03 …` → `5B 00 00 00 03 …` at 227.6 s when we pulled the cable, with
  the u16 dropping 3964 → 3784. The bit **stays set while the cap is open** (`03 00 00 01 30`),
  so it is independent of the holder link. Charger % jumped 42 → 47 within 1.6 s while on USB.
  Battery `byte[3]` read 0x25–0x26 = 37–38 after ~8 min of charging (23 at plug-in), which
  again fits °C.
- **ILUMA ONE (M0004), plugged into USB** (`rawlog-20261212T190937Z-live-one-plugin.json`).
  Status went `03 00 00 02 00` → `03 00 00 01 00` at 22.3 s; battery u16 rose
  3555 → 3666 at 21.5 s, and battery `byte[3]` climbed 28 → 32 over the next minute. So the
  ONE uses the **same `byte[3]` bit 0 (0x01) for USB power** as the charger. 🔬 It also
  **clears bit 1 (0x02)**, which was set in every unplugged ONE reading so far: maybe "running
  on battery". The stick bit (0x08) is independent. Unplug on the ONE not captured yet.
- **ILUMA ONE (M0004), device metadata over SCP** (`rawlog-20261212T192527Z-live-one-metadata.json`,
  connected a few seconds after a 4 s power-on). First read at 6.8 s: the first
  write was refused (`NotSupportedError`, the 0x90 quirk), the retry worked, then S1, R3, R5,
  R7, S2, R4 and R6 all answered; R10, R11 and R18 gave error 2. So **SCP works on the ONE
  too**. Second read at 240.7 s, about 4 min later on the same connection (USB plugged in at
  86.9 s): the first write was **refused again**, this time after ~1.3 s. So the refusal is
  not only "first write of a connection" but also **"first write after a few idle minutes"**
  (or after the USB state change; not separated yet). Our client then had a bug: its 1 s
  timeout fired while Chrome's write was still pending, and the following eight writes all
  failed with `GATT operation already in progress`. Fixed: the client now waits for each
  write to settle (5 s write timeout, 1 s response timeout after the ack), retries any
  refused write once, and the metadata read stops at the first command still refused.
- **ILUMA charger (M0001), six metadata reads on one connection** (`rawlog-20261212T195900Z-live-charger-metadata.json`,
  woken with a short press). Reads at 3.9 s, 80 s, 164 s, 272 s, 465 s
  and 875 s (14.6 min) **all succeeded** with the fixed client. The connection stayed up the
  whole time (earlier idle connections dropped after ~2.5–4 min; whether the reads kept it
  alive is not tested yet). Every read after the first one had its **first write refused**
  (1.2–2.1 s to fail), and the retry went through: so the refusal follows idle time, and one
  retry is enough. On the charger R10, R11 and R18 answer (error 2 on the ONE).
  **Timing:** in the first read each write was acknowledged in 20–130 ms. In later reads
  each ack took **~1.6 s** (1.59–1.60 s, some 2.39 s) for the first 5–8 commands, about
  8–14 s in total, then dropped back to ~85 ms for the rest. The fixed ~1.6 s step looks like
  a **slow BLE connection interval (or peripheral latency) while idle**, which the device
  renegotiates to a fast one after a few seconds of traffic. The refused first write (one
  slow connection event) fits the same picture: the device may refuse writes that arrive
  while it is in its low-power link state. Web Bluetooth cannot request connection
  parameters, so the page can't speed this up.

- **ILUMA charger (M0001)**: Chrome reported the name **`IQOS ILUMA`**, although our macOS
  scan saw no name. The name probably comes from the scan response or the GAP Device Name.
  Reads matched the earlier survey: battery `0F 00 35 1B 78 0E 64` (holder in, 100 %),
  status `5B 00 00 00 03 00 00 48 0E`.

#### First SCP command (2026-12-12, Chrome on macOS, ILUMA charger M0001)

R7 battery voltage `00 C0 00 21 E7`, written with response to `e16c6e20` after subscribing
to its notifications:
- 1st try (`rawlog-20261212T104511Z-live-charger-r7.json`): no response, no notification on
  any characteristic for 8 s. (The app version then didn't log write acknowledgement.)
- 2nd try (`rawlog-20261212T104722Z-live-charger-r7-fail.json`): the write was **rejected
  after 46 ms**: `NotSupportedError: GATT operation failed for unknown reason`. Chrome uses
  this message for ATT errors it doesn't map, so the device (or macOS) refused the write.
  Candidates: insufficient authentication/encryption on the SCP characteristic, or an
  application-level ATT error from the device. To be narrowed down with `tools/scp_probe.py`
  (bleak reports the CoreBluetooth error code).
- 3rd try, `tools/scp_probe.py` via bleak (`scp-probe-20261212T105043Z.json`): the device
  answered the write with **ATT error 0x90, "Application-specific Error"**. So this isn't
  an OS/encryption problem (that would be 0x05 / 0x0F); the device's firmware accepted the
  bytes on the link and **rejected the command**. No notification followed.
- From [R] (facts only): it also writes SCP *with response*; its status snapshot reads
  stick firmware (R5) first and treats firmware failures as fatal, but **tolerates R7
  "transport failures"** (returns no voltage). That hints R7 can fail on some devices or
  firmware. Candidates for 0x90: R7 unsupported on this charger/firmware (`v131.5.0`), a
  required earlier step (e.g. R5 first), or an app-level session the official app sets up.
- 4th try, same probe on the **ILUMA ONE (M0004, `v141.4.1`)** (`scp-probe-20261212T105332Z.json`):
  **same ATT error 0x90.** So it's not specific to the charger or one firmware. Note: neither
  device has ever been paired with the official IQOS app (2026-12-12). Whether the
  firmware only accepts SCP commands after some setup by the official app is an open question.
- 5th try, **R5 stick firmware** `00 C0 00 00 00 00 00` (`scp-probe-20261212T105548Z.json`).
  Meant for the charger, but the probe's substring name filter picked the **ILUMA ONE**
  (fixed: exact names now). **Same ATT error 0x90.** So the ONE rejects both R7 and R5, the
  firmware read [R] treats as must-succeed. **Working hypothesis:** these devices refuse all
  SCP commands from us, probably until something the official app does (activation /
  registration / an app-level session). Not yet tested on the charger with R5.

- **ILUMA charger, later survey** (`survey-20261212T110006Z.json`, 11:00, idle, holder in):
  now advertises **with the name `IQOS ILUMA`**, and manufacturer data 547 is **`00 00`**
  (it was `01 00` in the first survey, right after a wake). 🔬 `byte[0]` of the
  manufacturer data may be a "just woken / discoverable" flag. GATT values unchanged.

#### Model M0011 (2026-12-12, HEETS-era device)

Our third device uses **HEETS** (blade-heated, pre-ILUMA generation), model number
**M0011** on the label. Exact product name not known yet. In a 60 s scan after a wake
attempt (`survey-20261212T110233Z.json`) **nothing advertised** the IQOS service or
manufacturer ID 547. Open: whether this model has BLE at all, and whether it needs a
specific action to advertise. [J] (IQOS 2.4 / 3 era) used the same core service UUID.

Off/on comparison (`*-m0011-off.json` vs `*-m0011-on.json`, 30 s each, button pressed and
held during the second scan): **no new advertiser with the IQOS service or company 547.**
The only new non-Apple entries were far away (RSSI −91 … −97), so none is the device on the
desk. **Conclusion so far: M0011 shows no BLE advertising.** It may have no Bluetooth, or
need a sequence we don't know.

## 2. Connection and handshake

- **Neither repo does any app-level authentication, key exchange or pairing step.** The
  sequence is: connect, discover services, subscribe to notifications on the SCP
  characteristic, then send commands. ([R] 🟢, [J] subscribes to battery only.)
- **OS-level bonding: observed, trigger unknown.** On macOS, the first connection to the device
  triggered an OS pairing prompt ("Connect"), which we accepted. So the device requests
  bonding at some point, but we don't know which step causes it: connect, a read, or
  subscribing to notifications. **Open question.** To check: remove the device under
  System Settings → Bluetooth, then rerun the survey and log the moment the prompt appears.
  No app-level authentication or handshake was needed on top of that.
- **Keeping the link alive: neither repo does it.** [R]'s CLI is one-shot (scan ~3 s,
  connect, run one command, exit) and has no keep-alive, disconnect handling or reconnect.
  [J] connects, subscribes to battery notifications and has no keep-alive or reconnect
  either. So nothing is known about idle timeouts. Our first Web Bluetooth session (§1)
  saw the ILUMA ONE drop an idle, listen-only link after ~160 s once, and keep one for
  221 s another time, until heating started (§1). Whether periodic GATT
  reads or SCP reads would keep it up is an open question.
- [J] notes that the holder must be reinserted into the charger before battery
  notifications start ("Reinsert holder to begin"). The device may only start
  notifying on a state change.
- **Request/response matching:** [R] writes the command (*with response*) and then takes
  the **next notification** as the reply. There's no request id. Responses identify
  themselves by their header bytes, so our layer should match by header and use a timeout.
  [R]'s harness uses 120 ms for status probes. Commands must be serialised (one in flight).
- **Writes:** [R] sends "set" commands with `send` (write, no response read). For several
  settings it then sends the matching *read* command, which seems to act as a commit or
  refresh step, as the official app presumably does.

---

## 3. Frame format (🔬 ours, inferred from [R]'s constants)

All SCP frames seen so far share this shape:

```
byte 0     : 0x00 = single frame. 0x01 = first part of a multi-part frame (see §5.6).
byte 1     : address / target
byte 2     : opcode / flags
byte 3     : register (parameter id)
bytes 4..n-2: payload (0, 2 or 4 bytes seen in requests)
byte n-1   : checksum
```

### Register addressing (confirmed 2026-12-13, see PRIOR_ART.md)

Bytes 2–3 of a classic frame are a **header byte and a register byte**, and the register
number is 10 bits: `register = (byte3 << 2) | (byte2 & 3)`. The rest of byte 2:

| Bits | Meaning |
|---|---|
| 0–1 | low bits of the register |
| 2–3 | payload length class: 0, 4, 14 or 24 bytes |
| 4 | extended frame (length byte + CRC-16) |
| 5 | error (replies only; payload byte 0 = code, 2 = no such register here) |
| 6 | write |
| 7 | reply |

So R3 is register `0x0C`, R7 is `0x84` (probably temperature, not voltage), R10 is `0x8E`, R11 is `0x8C`.
Replies longer than 20 bytes come in two notifications: `01 …` then `00 …`; drop the leading
byte of each continuation chunk before joining (the CRC proves it).

**U1, usage counters: `00 C9 02 21 CD` (holder register `0x86`).** Read on both our devices.
24-byte reply (ILUMA ONE): sticks `u16 @0`, time counter `u32 @6` (unit unverified: ≈0.4 s, not ¼ s; see REGISTERS.md), puffs `u32 @10`.
14-byte reply (ILUMA charger): sticks `u32 @0`, time counter `u32 @4` (same unit), no puffs.

**Sub-id reads.** Some registers answer error 3 to a plain read and want a 4-byte payload
`<sub> 00 00 00` with header class 1 (header = `(reg & 3) | 0x04`, write bit clear). Error 2 to
such a read means "no such sub-id". Seen so far: event log (C9 0x09, sub = entry number, newest
first, u32 timestamp @2), settings groups (ONE: C9 0x89 subs 01–05; ILUMA: C9 0x93 sub 01 only),
charge-start vibration (ILUMA: C9 0x13 sub 02). [R]'s per-model table is wrong for the original
ILUMA (its Pause / Smart Gesture reads give error 3) and doesn't cover the ONE's group at 0x89.
Clocks: register 0x04 = u32 seconds since 2010-01-01 UTC (0x03 reads `DA 07 01 01`), not synced.

**Event log, whole ring (2026-12-14, `tools/usb_eventlog.swift`).** Entry = `idx 00 | u32 time | type |
7-byte tail`. Read sub 0, 1, 2… until error 3 (out of range) or all-zero entries. Sizes: ILUMA charger
holder 137 (full, then error 3), ILUMA ONE 2, Originals DUO holder 122 / charger (C0 0x09) 81, plain DUO
charger 283. Types: **02 boot** (tail carries firmware bytes), **13 power-up after reset** (code `08`/`0A`/`0E`/`06`),
**03 paired flag events** (one plain, one with a code; IQOS 3 only), rare 01, 10, 11, 14, 20. No stick
events. Times are on the logging unit's clock, which restarts at 0 after a flat battery (IQOS 3 holder,
plain DUO). Details: `REGISTERS.md`.
Full map: `REGISTERS.md`.

### Serial families (from DUSN words 0 and 1)

okhsunrog's USB branch (PRIOR_ART.md) names the families as follows. P1_40 = ILUMA,
P1_41 = ILUMA i:

| platform/product (decimal) | Family | Ours |
|---|---|---|
| 51/87 | P1_40 | |
| 51/90 | P1_40M | ILUMA charger M0001 |
| 52/92 | P1_40D | ILUMA ONE M0004 |
| 51/105, 51/106, 52/104, 58/114 | P1_41P, P1_41M, P1_41J, P1_41A | |

Our 50/85 (holder), 41/100 (ONE inner unit), 54/94 (M0011) and 40/83 (DUO) aren't in their
list. The app shows the family next to the serial (`FAMILY_BY_KIND` in `dusn.ts`).

### Addresses (byte 1)

| Value | Seen as | Meaning (inferred) |
|---|---|---|
| `C0` | request + response | The pocket charger (two-piece ILUMA: its S1 serial reads "ILUMA pocket charger") / the device itself (ONE). [R] calls it "stick". |
| `C9` | request | Holder. On the two-piece ILUMA, C9 reads **time out when the holder is out of the charger** (2026-12-14, REGISTERS.md): counters, clock, event log and C9 settings live on the holder. |
| `51` | response | Reply to `D2` on the ILUMA i ONE (MartialBE); `90` elsewhere per [R]. |
| `08` | response | Reply from the holder (requests sent to `C9` come back as `08`). okhsunrog's USB branch reads byte 1 bits 3–5 as the hop (0 = charger, 1 = holder), which fits `C0` → `C0` and `C9` → `08` (PRIOR_ART.md). |
| `D2` | request | FlexPuff subsystem (heater controller?) |
| `90` | response | Reply to `D2` |

### Opcode (byte 2), observed pattern

| Pattern | Meaning (inferred) |
|---|---|
| Requests `00`–`07` | Read |
| Requests `44`–`47` | Write (bit 6 set) |
| Request `10` | Telemetry-class read (bit 4 seems to select a 16-bit checksum, see below) |
| Responses `80`–`8B`, `90` | Bit 7 set = response |

The low bits of the opcode vary (for example, register `23` is read with `00` or `02`
depending on the target, and the reply comes back as `84` or `86`). Their meaning isn't
understood. It may be a payload length or a type field.

### Checksum (🔬 ours, new finding)

[R] stores every command as a fixed byte string and doesn't know the checksum
algorithm. Its hardware harness even **brute-forces all 256 checksum values** to find
status-read commands. Fitting the data shows:

- **Normal frames: CRC-8, polynomial `0x07`, init `0x00`, no reflection, no xor-out
  (CRC-8/SMBUS), computed over bytes 2 … n-2** (that is, excluding bytes 0–1 and the
  checksum itself). This reproduces **31 of 37** constants in [R], including response
  frames, and explains [R]'s hand-written XOR table for vibration (CRC is linear).
- **Telemetry frames (opcode `0x10`): 16-bit checksum, CRC-16 polynomial `0x755B`,
  init `0x0000`, no reflection (CRC-16/OPENSAFETY-B), over bytes 2 … n-3, stored
  little-endian (low byte first).** For example `10 02 01 01` → 0xD675, sent as `75 D6`.
  (Corrected 2026-12-12: an earlier draft said big-endian; the unit tests show only
  low-byte-first reproduces the constants.) This matches both samples, but two samples
  are thin evidence.
- **Constants that don't fit** (⚠️ treat as suspect):
  - FlexPuff *disable* `00 D2 45 22 03 00 00 00 0A`. It has the same checksum as
    *enable*, which looks like a copy-paste error. CRC-8 predicts `0x61`.
  - Smart Gesture on/off `00 C9 47 24 04 01|00 00 00 3C|57`. CRC-8 predicts
    `71` / `1A`. [R] lists Smart Gesture status as *experimental*. If the device
    silently drops frames with a bad CRC, that would explain why.
  - Lock/unlock "confirmation" `00 C0 01 00 F6`. CRC-8 over `01 00` gives `15`.
    Unexplained. It may be a different frame type.
  - The two 20+10-byte multi-part frames in §5.6. Their structure is not understood.

If this holds on real hardware, we can **build frames from parameters** instead of
shipping opaque byte strings. That would be a big step up over [R]. Verifying it with a
read-only command is the first thing to do once we have a connection.

---

## 4. Read-only commands

All of these are reads. They don't change device state.

| # | What | Request | Response header | Parse | Models | Conf. |
|---|---|---|---|---|---|---|
| R1 | Battery % (GATT) | *read/notify `f8a54120`* | n/a | `byte[2]` = level 0–100 (charger/case). [J]: if the frame is 7 bytes long, `byte[6]` = holder charge. | all | ✅ |
| R2 | Device info | *read `0x180A` chars* | n/a | UTF-8 strings | all | 🟢 |
| R3 | Product number, stick | `00 C0 00 03 09` | `00 C0 88 03` | ASCII `bytes[4..n-1]` | all | 🟢 |
| R4 | Product number, holder | `00 C9 00 03 09` | `00 08 88 03` | ASCII `bytes[4..n]` (no trailing checksum stripped; ⚠️ probably a bug) | holder models | 🟢 |
| R5 | Firmware, stick | `00 C0 00 00 00 00 00` | `00 C0 88 00` | `bytes[6..9]` = major, minor, patch, build. Shown as `vA.B.C.D`. | all | 🟢 |
| R6 | Firmware, holder | `00 C9 00 00 00 00 00` | `00 08 88 00` | same | holder models | 🟢 |
| R7 | Battery voltage | `00 C0 00 21 E7` | `.. .. 88 21` | `u16le(bytes[5..7]) / 1000` V | all | 🟢 |
| R8 | Telemetry | `00 C9 10 02 01 01 75 D6` | `.. .. 90 22` | see below | all? | 🟢 |
| R9 | Timestamp / days used | `00 C0 10 02 00 04 38 EF` | `.. .. 80 02` | `u16le(bytes[4..6])` = days | all? | 🟡 |
| R10 | Brightness | `00 C0 02 23 C3` | `00 C0 86 23` | `byte[4]`: `64` = high (100), `1E` = low (30) | all ILUMA | 🟢 |
| R11 | Vibration settings | `00 C9 00 23 E9` | `00 08 84 23` | `byte[4]` = `10` (or `03` on holder models). `byte[6]`: bit0 = heating start, bit4 = starting to use. `byte[7]`: bit0 = puff end, bit4 = manually terminated. | all ILUMA | 🟢 |
| R12 | Charge-start vibration | `00 C9 07 04 04 00 00 00 08` | `00 08 8B 04 04 …` (19 B) | `byte[9]`: `00` = on, `09` = off ([R]'s fallback check of `byte[8]==1` disagrees ⚠️) | holder models | 🟢 |
| R13 | FlexPuff | `00 D2 05 22 03 00 00 00 17` | `00 90 85 22 03` | `byte[5]`: 1 = on, 0 = off | ILUMA i, i PRIME | 🟢 |
| R14 | FlexBattery mode | `00 C9 00 25 FB` | `00 08 84 25` | `byte[4]`: 0 = Performance, 1 = Eco | ILUMA i, i PRIME | 🟢 |
| R15 | Pause mode | `00 C9 07 24 02 00 00 00 18` | `00 08 87 24` | `byte[5]`: 1 = on | ILUMA i, i PRIME | 🟢 |
| R16 | Auto Start | `00 C9 07 24 01 00 00 00 22` | `00 08 87 24 01` | `byte[5]`: 1 = on | ILUMA i series | 🟢 |
| R17 | Smart Gesture | `00 C9 07 24 04 00 00 00 6C` | `00 08 87 24 04` | `byte[5]`: 1 = on | ILUMA, PRIME, i series | 🔬 (checksum predicted by us; [R] brute-forces it) |

**Register `0x24` on the holder is a group of boolean settings, keyed by sub-id in
`byte[4]`:** `01` Auto Start, `02` Pause Mode, `04` Smart Gesture. Read with opcode `07`,
write with `47`. The response is `00 08 87 24 <id> <0|1> 00 00 <crc>`.

### Battery and holder reads found 2026-12-14 (PRIOR_ART.md)

| # | What | Request | Parse | Models | Conf. |
|---|---|---|---|---|---|
| BF | Charger voltage factor, C0 `0x80` | `00 C0 00 20 E0` | u16 factor; volts ≈ (factor + 1) × raw / 65536 | ILUMA charger | 🟢 ours (sweep data) |
| BC | Charger battery, C0 `0x81` | `00 C0 01 20 F5` | u16 raw voltage, % (byte 2), °C (byte 3) | ILUMA charger, DUO | ✅ ours |
| HL | Holder link, C0 `0x85` | `00 C0 01 21 F2` | byte 1 bits 4–5: 0 = holder in, 3 = out | ILUMA charger | ✅ ours |
| HB | Holder cell, C9 `0x91` | `00 C9 01 24 E9` | %, health, u16 capacity | ILUMA charger | 🟢 ours (sweep data) |
| — | One-piece battery, C0 `0x181` | `00 C0 01 60 32` | u16 cell voltage in 2 mV units, %, °C | ILUMA i ONE (others' data). On our M0011: `5E 00 5F 1E`; our ILUMA ONE (on USB power, 2026-12-14): `BD 00 44 1F`. Both: byte 2 = % (95; 68 matches the ONE's LEDs, user-checked), byte 3 = °C (30, 31); u16 @0 (94, 189) is **not** 2 mV voltage, meaning unknown | 🔬 |
| — | Battery %, C0 `0x90` | `00 C0 00 24 FC` | byte 0 = % on M0011. On ILUMA (i) ONE models, `0x90` is LED **brightness** instead | M0011 | ✅ ours |

C0 `0x84` (our R7) isn't voltage on any model: hundredths of a °C on the ILUMA i ONE, a
counter that rises while charging on chargers, and maybe battery in 0.1 % on the M0011.

### Extended reads (header bit 4, CRC-16)

Body `10 <len> <id hi> <id lo> [args]`, then CRC-16/OPENSAFETY-B little-endian over the
body (from byte 2). Replies are `90 <len> <id> …`. Ids known so far:

| Id | What | Where | Status |
|---|---|---|---|
| `00 04` | Clock: `DA 07 01 01` (2010-01-01) + u32 seconds | C0 | Others' data; the official web app also **writes** it (sets the clock) |
| `00 06` | **List of supported classic commands** | C0 | yxod/iqos_cli. Our ILUMA ONE, M0011 and ILUMA charger (C0 and C9) over USB: **no reply** (2026-12-14) |
| `01 01` | **History metadata**: next record index (u24) | **C0** | iqos-stats, nikopol666 (MIT). Our ILUMA ONE (31-byte USB reports): **no reply on C0 over USB or BLE** (2026-12-14, `usb-history-*`, `ble-history-*`; the serial read answered on both just before), and none on C9. Our ILUMA charger M0001: no reply over USB (C0, C9, 2026-12-14) or BLE (C0, C9, 2026-12-17, `ble-history-IQOS-ILUMA-*`; the serial read answered first). No extended read has ever been answered on our devices |
| `01 02` | **History record** `01 02 00 01 <index u24>`: start time, N puffs, then per-puff time since start in 2 s units | C0 | Same. Two record layouts (version `0x0b` / `0x10`). Error 3 without the index |
| `00 00`, `00 01`, `00 02`, `01 00`, `02 00` | Config tables, undecoded | C0 | Official web app reads them at sync |

Over USB the history replies are longer than one report, so they arrive in `0x40` segments
(USB.md). On some ILUMA i chargers with 31-byte reports, the history reads get no answer.

### Telemetry response (R8)

`bytes[4..6]` must equal `01 01` (a marker). Then follow `(byte[3] - 2) / 8` blocks of
8 bytes each. In each block, `u16le(block[4..6])` is the value and `block[7]` is the
tag:

| Tag | Meaning |
|---|---|
| `8E` | Lifetime puff count |
| `17` | Day counter (days used) |
| others | Unknown, ignored by [R]. **Worth logging raw.** |

[R] sends the sequence telemetry, timestamp, telemetry, voltage. It sends telemetry
twice "to match the reference implementation". The reason is unknown; possibly the first
read primes the response.

---

## 5. Stateful commands (writes)

**Every one of these changes device state. The prototype must not send any of them
without an explicit confirm, and only one at a time.** None of them are firmware related.
Neither repo touches firmware updates, and we won't either.

| # | What | Sequence (in order) | Read-back | Models | Conf. |
|---|---|---|---|---|---|
| W1 | Brightness high | `00 C0 46 23 64 00 00 00 4F`, then R10, then `00 C9 44 24 64 00 00 00 34` | R10 | all ILUMA | 🟢 |
| W1 | Brightness low | same with `1E` (checksums `E1` / `9A`) | R10 | all ILUMA | 🟢 |
| W2 | Vibration settings | `00 C9 44 23 10 00 <hi> <lo> <crc>`. Register bits: `0x0100` heating start, `0x1000` starting to use, `0x0001` puff end, `0x0010` manually terminated. Holder models then also get the 7-frame charge-start sequence (§5.6). | R11 | all ILUMA | 🟢 |
| W3 | FlexPuff on / off | `00 D2 45 22 03 01 00 00 0A` / `… 00 00 00 0A` ⚠️ (off checksum probably `61`) | R13 | ILUMA i, i PRIME | 🟢 per [R], but see ⚠️ |
| W4 | FlexBattery Performance / Eco | `00 C9 44 25 00 00 00 00 5B` / `… 01 … 4D`, then R14 | R14 | ILUMA i, i PRIME | 🟢 |
| W5 | Pause mode on / off | `00 C9 47 24 02 01 00 00 05` / `… 00 … 6E`, then R15 | R15 | ILUMA i, i PRIME | 🟢 |
| W6 | Auto Start on / off | `00 C9 47 24 01 01 00 00 3F` / `… 00 … 54` | R16 | ILUMA i series | 🟢 |
| W7 | Smart Gesture on / off | `00 C9 47 24 04 01 00 00 3C` / `… 00 … 57` ⚠️ (CRC predicts `71` / `1A`) | R17 | ILUMA, PRIME, i series | ⚠️ |
| W8 | Lock | `00 C9 44 04 02 FF 00 00 5A`, `00 C9 00 04 1C`, `00 C0 01 00 F6` | **none** | all ILUMA | 🟡 |
| W9 | Unlock | `00 C9 44 04 00 00 00 00 5D`, `00 C9 00 04 1C`, `00 C0 01 00 F6` | **none** | all ILUMA | 🟡 |
| W10 | Find-my vibrate start / stop | `00 C0 45 22 01 1E 00 00 C3` / `00 C0 45 22 00 1E 00 00 D5` | n/a | all ILUMA | 🟢 |

Notes:

- **W8 lock has no read-back.** If lock works but unlock doesn't, the device stays locked
  until the official app unlocks it. Treat it as the highest-risk write. [R]'s harness
  always finishes in the unlocked state.
- W10 is "stateful" only briefly (it vibrates until stopped), but it's the safest write
  to start with. `1E` looks like a duration or intensity of 30.
- `00 C9 00 04 1C` (read register `04`) is part of both lock and unlock. It's probably a
  status read whose response [R] ignores. **Lock state may be readable this way.** Try it
  read-only.

### 5.5 Writes captured from the official app (iqos-monitor, MIT)

[nikopol666/iqos-monitor](https://github.com/nikopol666/iqos-monitor) (MIT) recorded the
official IQOS desktop app over USB (USBPcap) on two **ILUMA i ONE** (model `42PT`, fw
150.6.1 / 150.7.1) and replays only those frames, each followed by the app's own read-back.
Facts from their `docs/protocol.md` (2026-12-17), written in our notation (leading `00`,
CRC-8 over the bytes after the address). **We recomputed every checksum with our CRC-8 and
all match**, so these frames are self-consistent. None have been sent by us. Same rule as
above: one at a time, explicit confirm, never firmware.

| What | Frames (in order) | Read-back | vs [R] (table above) |
|---|---|---|---|
| FlexPuff on / off | `00 D2 45 22 03 01 00 00 0A` / `00 D2 45 22 03 00 00 00 61` | `00 D2 05 22 03 …` | **off checksum is `61`**, as we predicted (W3 ⚠️ resolved) |
| Brightness high / low | `00 C0 46 23 64 00 00 00 4F` / `… 1E … E1`, plus `00 C9 44 24 64 00 00 00 34` / `… 1E … 9A` | brightness read | same as W1 |
| Auto Start on / off | `00 C9 47 24 01 01 00 00 3F` / `… 00 … 54` | R16 | same as W6 |
| Smart Gesture on / off | `00 C0 48 05 14/07 05 01 00 00 01/00 00 FF FF FF FF FF FF 00 …` (long frame), then `00 C0 44 05 00 FF FF 00 C3` | `00 C0 C0 05 F6` | **different from W7**: register 05 on C0, not 24 on C9 |
| Lock / unlock | `00 C0 44 04 02 FF 00 00 5A` / `00 C0 44 04 00 00 00 00 5D` | `00 C0 C0 04 F1` | **C0, not C9**, on the one-piece; has a read-back (W8/W9 have none) |
| Find my IQOS start / stop | `00 C0 45 62 01 1E 00 00 0B` / `00 C0 45 62 00 1E 00 00 1D` | `00 C0 C1 62 D1` | **register 62, not 22** (W10) |
| Vibrations (4 events) | five rows of register 04 (`00 C0 4B 04 …`), then commit `00 C0 47 04 00 FF FF 00 DA` | `00 C0 C3 04 CE` | different from W2 (C9 register 23) |
| Restart | `00 C9 46 00 00 00 00 00 80`, then `00 C0 46 00 00 00 00 00 80` | device re-enumerates on USB | new |

Reads that go with them: lock state `00 C0 00 04 1C` → payload `02 FF 00 00` locked,
`00 00 00 00` unlocked (our app reads this as **R18D** on one-piece models since 2026-12-17).
On the ILUMA i ONE, brightness `C0 02 23`, vibration `C9 00 23`, FlexBattery `C9 00 25` and
pause mode answer "unsupported" over USB, which matches the error 2 our ILUMA ONE gives.

Open: the ILUMA i ONE is a different generation from our ONE (M0004) and charger (M0001);
the C0 vs C9 split above may differ per model. Lock on two-piece devices is still [R]'s C9
form. Prefer the read-back forms above when we implement writes.

### 5.6 Multi-part frames (🟡, not understood)

The charge-start vibration write sends 20-byte frames starting with `01 C9 4F 04 …`,
each followed by a 10-byte frame of zeros ending in a byte that varies. Then it sends
`00 C9 47 04 00 FF FF 00 DA` and two register-`04` reads. The 20+10 pattern suggests
**MTU-limited chunking** of a longer message (BLE default ATT payload = 20 bytes). The
checksum scheme for these frames doesn't match CRC-8 over any simple range. We don't
need this for the read-only prototype. Leave it out until we have our own captures.

---

## 6. Model support matrix ([R] 🟡, from `DeviceModel::supports`)

| Feature | ILUMA ONE | ILUMA | ILUMA PRIME | ILUMA i ONE | ILUMA i | ILUMA i PRIME |
|---|---|---|---|---|---|---|
| Brightness, vibration, lock, find-my | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Holder firmware / product no. | n/a | ✓ | ✓ | n/a | ✓ | ✓ |
| Charge-start vibration | n/a | ✓ | ✓ | n/a | ✓ | ✓ |
| Smart Gesture | n/a | ✓ | ✓ | ✓ | ✓ | ✓ |
| Auto Start | n/a | n/a | n/a | ✓ | ✓ | ✓ |
| FlexPuff, FlexBattery, Pause | n/a | n/a | n/a | n/a | ✓ | ✓ |

The matrix comes from code and commit messages. It's unclear which cells were tested on
real devices.

---

## 7. Differences between the repos

| Topic | [R] Rust | [J] JS |
|---|---|---|
| Era / models | ILUMA family (2021+) | IQOS 2.4 / 3 (≈2019) |
| Transport | btleplug (desktop BLE) | Web Bluetooth |
| Characteristics used | SCP control (notify + write), battery (read) | Battery (notify) only. SCP and device-status are found but unused. |
| Battery parsing | `byte[2]` | `byte[2]` charger. If the frame is 7 bytes, `byte[6]` holder. |
| Commands | ~30 | none |
| Model detection | local-name substring | none |
| Tests | unit tests + hardware harness | none (the code also has a bug: it logs an undefined variable) |

The two agree on everything they both cover: service UUID, characteristic UUIDs, and the
battery `byte[2]` position.

---

## 8. Gaps and open questions

1. **Pairing/bonding:** ❓ on macOS the first connection triggered an OS pairing prompt
   ("Connect"), which we accepted, so the device requests bonding. **Which step triggers
   it (connect, a read, or subscribing) is unknown.** To check: remove the device under
   System Settings → Bluetooth and log the moment the prompt appears. No app-level auth or
   handshake was needed. A short press wakes both ILUMA models (§1).
   Also untested: Bluefy/iOS bonding behaviour, and the single-central limit (does a
   connection from us disconnect the official app?).
2. **Exact advertised names** for each model, and for non-ILUMA models. The ILUMA charger
   (M0001) advertised **no name**: is the name only in the scan response, or not sent at
   all? Model detection should rely on DIS `2A24`. We still need a `2A24` → model map
   (M0001, M0004 known; PRIME / i / i ONE / i PRIME unknown). ILUMA ONE is
   confirmed as `IQOS ILUMA ONE` (§1). Others are still unknown.
3. **Checksum hypothesis** (§3): verify by sending R17 (a read) with our predicted
   checksum, and by checking CRC on every response we receive.
4. **Four undocumented core characteristics** (`0aff6f80`, `fe272aa0`, `04941060`,
   `15c32c40`, see §1 Tested devices): purpose unknown. Watch the readable/notifiable ones
   across state changes. Never write to them.
4b. **Battery bytes 0, 3, 4–5** (§1): check the voltage hypothesis against R7. Check the
    temperature hypothesis by warming or using the device.
4c. **Device-status `ecdfa4c0` layout** (§1, ILUMA charger): bitfield in `byte[0]`, state
    code in `byte[4]`, trailing u16 maybe the holder's mV. Capture during heating, a
    session and charging to decode it.
5. **Unknown telemetry tags** in R8: there may be more counters (sessions, errors,
   temperature).
6. **Live events:** are there unsolicited notifications on puff, heat start or
   insertion? Neither repo listens for them.
7. **Lock state read-back** (register `04`).
8. **Bluefy (iOS)** support for notifications and write-with-response. Neither repo
   tested it.
9. **Model detection when the name is missing or unhelpful**: fall back to the `0x2A24`
   model number. Its values aren't documented.
10. **Product-number parsing** for the holder may include the checksum byte (R4).

Steps 3 and 4 of Phase 1, and the first read-only prototype, should close most of these.

#### iPhone / Bluefy (2026-12-14)

- The device did **not** appear in Bluefy's chooser after a normal wake; it showed up only in
  **pairing mode**. On the Mac (Chrome, already OS-paired) a short-press wake is enough. Likely
  the device advertises connectably only to bonded centrals outside pairing mode (🔬 guess).
- Reads worked, then stopped; Bluefy reported an error whose whole message was `2`. Not yet
  reproduced or explained. App now logs the full error name and message and starts fresh
  (chooser) on the next Connect.
