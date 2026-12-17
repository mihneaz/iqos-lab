# Prior art: other projects talking to IQOS devices

Sweep done 2026-12-13 (GitHub repos, code search, issues and forks; npm; web search;
one conference talk). Clean-room rule still applies: from GPL
or unlicensed sources we take **facts only** (register numbers, byte positions), never code.


## Headline

1. **The register model is now clear, and it explains our "opcode" confusion.** Two USB
   projects (iqos-scope, iqos-bar, see below) build reads as
   `addr, reg & 3, reg >> 2, crc8`. So our "opcode" byte's low 2 bits are the low bits of a
   10-bit register number and byte 3 is the rest. Bits 2–3 of that byte select the payload
   length class (`0, 4, 14, 24` bytes), bit 4 = extended frame (length byte + CRC-16),
   bit 5 = error (in replies), bit 6 = write, bit 7 = reply. Our two working reads fit
   exactly: R3 `00 C0 00 03 09` = register `0x0C` (serial/Codentify), R7 `00 C0 00 21 E7`
   = register `0x84`.
2. **Puff and stick counts are a plain single-frame read: holder (`C9`) register `0x86`.**
   Reply payload: sticks `u16le @0`, usage time in ¼ s `u32` split (`u16 @6` low,
   `u16 @8` high), puffs `u16le @10`. Lifetime totals only; per-day numbers have to be
   derived by logging. Verified on an ILUMA i ONE by the iqos-bar author
   (836 sticks / 11960 puffs). Over BLE the 29-byte reply won't fit in 20 bytes, so expect
   it split across notifications.
3. **Our R7 is probably temperature, not battery voltage.** Both USB projects read
   register `0x84` on `C0` as temperature (one labels it "temp or charger voltage").
   That matches the 0x22→0x21→0x20 drift we saw.
4. **Telemetry tag `0x8E` is total sticks, not puffs** (iqos-remote, tested on hardware,
   "+1 per stick"). [R] calls it puff count. Tags `0x20`, `0x17`, `0x18` are unknown;
   `0x17` is taken as the day counter by most projects.
5. **Nobody has solved error 2 on the ONE or the 0x90 refusal.** iqos_cli issue #17 is the
   same 0x90 on an ILUMA ONE, with no answer. Our "retry once" finding is new.

## Wider sweep, 2026-12-14 evening (open PRs and fork branches included)

Method: GitHub repo search (8 queries, 287 results, of which 34 talk to the device), code search
on the GATT UUIDs, then for each repo its open pull requests, every branch, and the branches of
its forks. Facts only from GPL or unlicensed
code; MIT projects are marked as such.

### Headline: the device keeps a per-stick history with per-puff timing

Two independent **MIT** projects read it over USB on the ILUMA ONE / ILUMA i ONE:
[monchilin81/iqos-stats](https://github.com/monchilin81/iqos-stats) (WebHID page, ILUMA ONE) and
[nikopol666/iqos-monitor](https://github.com/nikopol666/iqos-monitor) (Windows agent, ILUMA i
ONE, built from USBPcap captures of PMI's **official desktop app**). They agree:

- **History metadata:** extended read on **C0**, id `01 01`: `C0 10 02 01 01` + CRC-16. The reply
  holds the next record index (u24). This is the same body as our R8 "telemetry", but sent to C0
  instead of C9. R8 on C9 never answered on our devices; **C0 has never been tried.**
- **One record:** extended read id `01 02`: `C0 10 07 01 02 00 01 <index u24 LE>` + CRC-16 (sent
  over USB as a 64-byte `0x3F` report; the reply comes back in `0x40` segments). Each record covers
  one heating start: start time (u32, seconds since 2010-01-01), puff count N, then N two-byte
  entries whose first byte is the time since the start in **2-second units**. There are two layouts
  (record version `0x0b` and `0x10`) with different offsets. The puffs summed over all records match
  the lifetime counter to within 0.015 %. iqos-stats reads about 7,000 records in about 15 minutes.
- Not on every model: iqos-stats says an ILUMA i ("THS 3.0 - IQOS 4.0I - C1502", 31-byte
  reports, no `0x40` report) gives **no answer** to the history reads. Our M0001 charger also has
  31-byte reports. Our ILUMA ONE (M0004) is iqos-stats' tested model.
- yxod/iqos_cli (GPL) got error `03` on `01 02`, which fits "needs the index payload".

This is the missing piece for per-day stats and the history feature. Our ILUMA ONE and charger did not answer them (PROTOCOL.md, extended reads).

### New registers and corrections

| Fact | Source (licence) | Our status |
|---|---|---|
| **C0 `0x181`** (`00 C0 01 60 32`) = u16 cell voltage in **2 mV** units, charge %, °C. Checked against the app's % and over a full charge (3.55 V at 8 % → 4.2 V at 100 %). The official backend's `batteryInfo` shows the same three values. | nikopol666 (MIT), NiccoloSalvini PR (MIT), iqos-stats (MIT) | **New.** Our sweeps stopped at `0x9F`, so we never read it. Likely the ONE's battery register; worth one read. |
| C0 `0x81` on the ILUMA i ONE: byte 0 = `01` charging / `00` not | nikopol666, iqos-stats | On chargers it's the battery layout (see the iqos_cli section). Layout differs per model. |
| C0 `0x81` on a two-piece ILUMA i: u16 "charge current mA", byte 2 flags, **byte 3 = %** | titafox/iqos-monitor (MIT), "inferred" | **Disagrees** with okhsunrog's layout and with our data (our byte 2 climbed with charge, byte 3 with heat; DUO bytes 2–3 equal the GATT battery bytes). We keep ours. |
| C0 `0x85` byte 1: `0x03` docked, `0x30` removed | titafox (MIT), "confirmed" | Agrees with okhsunrog and with what the app now uses. |
| C0 `0x84` = u16 hundredths of a °C on the ILUMA i ONE; on a charger u32 @0 rises only while charging | MartialBE/iqos_tool (unlicensed), titafox (MIT) | Fits the other thread's DUO result (u32 rising while charging). Our R7 can be relabelled per model. |
| Counters C9 `0x86`: sticks are **u32** @0 (u16 mirror @4), time u32 @6, puffs u32 @10. "Sticks" counts heating starts, aborted ones included. | MartialBE, nikopol666 | We read sticks as u16 on the ONE: fine until 65,535, but should be u32. Time unit: **2.35 ticks/s (0.43 s)** per nikopol666, matching our measured 0.44 s. titafox says 0.5 s and MartialBE says 0.25 s; both disagree. |
| Last session C9 `0x85`: u16 @11 = session length in s (candidate), u16 @13 = counter increment of that session | nikopol666 (MIT) | **New**: gives a direct "last session length". |
| Event log C9 `0x09`: the official app reads keys `0x000`–`0x121` (15-byte entries: u32 time, type, 7 bytes), index 0 = newest; type `02` = restart, `06` unknown | nikopol666, NiccoloSalvini PR | We read 3 entries; the log is much longer. |
| Extended `00 06` = list of supported classic commands | yxod/iqos_cli (GPL) | **New.** A read-only way to ask a device which registers it has, instead of sweeping. |
| Error codes: `0x02` no such register, `0x0103` register exists but not this selector, `0x0400` read-only field | MartialBE | Extends our list (2, 3, 4). |
| Reply source for `D2` = `0x51` on the ILUMA i ONE | MartialBE | We wrote `0x90`. Probably differs per model. |
| C9 = the heating module ("engine", `DEV_TYPE_P1V41J_ENGINE`, firmware 102.6.0) on the ILUMA i ONE | NiccoloSalvini PR (backend state names) | Explains why C9 carries counters and logs. |
| Backend setting names, e.g. `parentProtection` (lock), `ledIntensity` (incl. a hidden `STEALTH_MODE`), `autoStartHeating`, `pauseHeating`, `adaptiveExpManagement` (FlexBattery), `responsiveDrawProfile` (FlexPuff) | NiccoloSalvini PR | Names only. Useful labels. |
| USB report size: **63/64 bytes** on ILUMA, ILUMA ONE and ILUMA i ONE (with `0x40` segments); **31** on some ILUMA i and on our M0001/M0011 | iqos-stats, nikopol666, NiccoloSalvini, titafox, yxod | Read the size from the HID descriptor (iqos-stats does). Our WebHID code assumes 31. |
| A write-before-subscribe race can hang SCP replies; fixed by subscribing first and adding a bounded timeout | kuroiko0429/iqosctl, icaruseffect/iqos fork (GPL) | Our app subscribes before writing. Not the 0x90 cause. |

**Where others are wrong:** MartialBE says the crate's `75 D6` telemetry checksum is wrong (it
computes a CRC-8). Extended frames use CRC-16, and `75 D6` is right; we, iqos-stats and
nikopol666 agree.

### Capture routes we didn't know about

- **PMI ships an official desktop app** that talks USB. nikopol666 captured it with USBPcap on
  Windows. That's a route to real frames without the phone app.
- The Italian web app (`it.iqos.com/it/webapp`) supports **WebHID** too. NiccoloSalvini recorded
  it. The frames come from PMI's backend.

### Checked, nothing new

yxod/iqos_cli beyond the above, diogoardsilva/iqos-monitor (a [R] port with stick estimates; its
`claude/*` branches are merged), ugd/iqos-ha and nhazdun's fork, semihkiroglu/iluma-local-android
(GATT only), joexuyi/iqos-ble-ios-build (incl. `replica-ios`, a UI copy of the official app),
SIDECHANNEL1/iqos_ios_app, Pietrorocchi21/iqos-android, thanfot/IQOSLimiterr, kajisho5's open PR,
dirk742/iqos-lock (two new commits, app features only), greg00ry/iqos-problem and
TrackCaseWebApp (both unrelated). No new commits since 12 Dec on iqos-bar, iqos-scope,
iqos-usb-control, iqos-web, iqos-remote, Sphere or emin-alkan.

## iqos_cli and the unmerged USB branch (deep check 2026-12-14)

**Verdict: iqos_cli doesn't make our work redundant.** It's the command-line front end of
[R] itself (V-VX/iqos, same author; the repo moved
V-VX → SIDECHANNEL1). Its own README says all protocol logic lives in the `iqos` crate,
and it depends on `iqos` 1.1.1, which is exactly the commit we pinned on day one
(`0651c53`). Licence: GPL-3.0, so we take facts only. Current source has no protocol bytes
at all. We checked all 125 commits: before the April 2026 move into the crate the protocol
code was inline, and every frame there is either in [R] or is an older or broken variant of
one (for example a 21-byte firmware read with two frames glued together, or lock-confirm
CRCs that were later corrected). It supports only the six ILUMA / ILUMA i models, has no USB
in its released version, and its open issues include our 0x90 problem (#17, unsolved) and
"can't find ILUMA i ONE" (#14, #15).

**What's genuinely new is an unmerged branch**, not iqos_cli itself: okhsunrog's
`agent/usb-transport` on [okhsunrog/iqos](https://github.com/okhsunrog/iqos) (crate PR
SIDECHANNEL1/iqos#5, open, last updated 2026-10-16), used by iqos_cli PR #16 (`--usb`, open).
GPL-3.0, facts only. Tested on one ILUMA i, BLE and USB. It also mentions a private
"research/PROTOCOL.md" and decompiled "Java and native SDK" sources, neither published.

What it has that we didn't:

| Fact (from the branch) | Our status |
|---|---|
| Serial families from the first two DUSN words: `0x33/0x57` P1_40, `0x33/0x5A` P1_40M, `0x34/0x5C` P1_40D, `0x33/0x69` P1_41P, `0x33/0x6A` P1_41M, `0x34/0x68` P1_41J, `0x3A/0x72` P1_41A | **New, and it lines up with ours.** Our kinds are those words in decimal: `51/90` (ILUMA charger M0001) = P1_40M, `52/92` (ILUMA ONE M0004) = P1_40D. So P1_40 = ILUMA, P1_41 = ILUMA i. Our `50/85` (holder), `41/100`, `54/94` (M0011) and `40/83` (DUO) aren't in their table. |
| C0 reg `0x81` = u16 raw voltage, byte 2 = charge %, byte 3 = temperature °C. C0 reg `0x80` = u16 factor; volts ≈ (factor + 1) × raw / 65536 (they call it an estimate) | Settles our "unverified" row: our charger's `E8 01 47 1B` = 71 %, 27 °C, and our charge test saw byte 2 climb 56 → 67. They validated it only on P1_41M; ours shows it holds on P1_40M too. We had never read `0x80`. |
| C0 reg `0x03` = epoch date (u16 year, month, day), read as 2010-01-01. Extended C0 `0x0004` read = that date + u32 seconds | Agrees with our clock (u32 seconds since 2010-01-01). They read the epoch from the device; we hardcoded it. |
| C0 reg `0x85` (charger status): payload byte 1 bits 4–5 = holder connection (0 = available, 3 = absent), bits 0–3 = holder state (3 is not "full") | **New and useful.** Today we detect "holder out" from C9 timeouts; this is a direct read. |
| C9 reg `0x91` (holder cell): byte 0 = holder %, byte 1 = health (raw), bytes 2–3 = u16 capacity (units unknown) | **New.** We've never read `0x91`. |
| Reply header byte 1 bits 3–5 = hop (0 = charger, 1 = holder), so `00 08 …` replies come from the holder | Matches our "source 08" observation; they give it a name. |
| CRC-16 for extended (`0x10` / `0x90`) frames = CRC-16/OPENSAFETY-B (poly `0x755B`), little-endian | We already had this (PROTOCOL.md, Checksum). Independent confirmation. |
| C0 reg `0x84` = "LifeData", explicitly **not** battery voltage (they withdrew their own earlier voltage reading) | Same conclusion as ours (our R7 isn't voltage). The USB projects say temperature; still open. |
| Telemetry 0x0101 records (tags `8E 20 17 18`): u24 value at bytes 4–6; `8E` = candidate use count | Same tags as [R]. Values still unverified there too. |
| USB HID on ILUMA i: **64-byte** reports; `0x3F` = one whole frame, `0x40` = one segment of a longer frame (byte 2 = segments left, bit 7 set on the first) | Our M0001 and M0011 use 31-byte `0x3F` reports with the same length-byte framing. So report size depends on the model. We've never needed `0x40`. |

What we have that it lacks:

- **The 0x90 fix.** The first SCP write after connecting or idling gets ATT error 0x90 and a
  retry works. They have no retry, and issue #17 is still open.
- **Other models:** IQOS 3 DUO (two variants, including holder and charger split, counters
  and boot records), IQOS ORIGINAL ONE M0011 over USB, and the ILUMA pocket charger as a
  separate C0 node (C9 reads time out when the holder is out).
- **Lifetime counters** C9 `0x86` (sticks, time, puffs), the event log C9 `0x09`, the
  settings group C9 `0x89`, the last-session record C9 `0x85`, and timed checks of the
  session-counter unit (≈0.44 s).
- **The browser:** Web Bluetooth plus WebHID in one app, including iPhone via Bluefy. They
  are a Rust CLI, plus a Slint app, Flutter app and Android clients that aren't public.

Where we disagree or differ: (1) USB report size (64 on their ILUMA i, 31 on our M0001 and
M0011). (2) The meaning of `0x84` is still open on both sides. (3) They gate the new reads
to P1_41M only. We have read C0 `0x81` on P1_40M with the same layout.

Next steps worth taking (reads only, each still needs an OK): C0 `0x85` and C9 `0x91` on the
ILUMA charger, C0 `0x80` and `0x03` on both ILUMA devices.

## New readable registers (from the USB projects)

| Addr | Reg | BLE frame (computed by us) | Meaning per source | Parse |
|---|---|---|---|---|
| C0 | 0x90 | `00 C0 00 24 FC` | Battery % | `u16le @0` |
| C9 | 0x83 | `00 C9 03 20 DF` | Holder voltage, mV | `u16le @0` |
| C0 | 0x84 | `00 C0 00 21 E7` | Temperature (our R7) | `u16le @0` |
| C0 | 0x81 | `00 C0 01 20 F5` | Stick state: `0x16` inserted, `0x01` empty | `u8 @0` |
| C0 | 0x82 | `00 C0 02 20 CA` | Error state, 0 = none | `u16le @0` |
| C9 | 0x86 | `00 C9 02 21 CD` | **Lifetime counters** | see headline 2 |
| C9 | 0x85 | `00 C9 01 21 F2` | Last session; duration `u16le @13` (skip if error bit set) | |
| C9 | 0x88 | `00 C9 00 22 EE` | Model code, ASCII | |
| C0 | 0x0C | `00 C0 00 03 09` | Serial (our R3) | |

All verified only on ILUMA **i** ONE over USB. Our devices are ILUMA ONE (M0004) and
ILUMA charger (M0001), so each needs testing. On a holder model the counters might sit on
`C9` reached through the charger.

## Sources

| Project | What | Licence | Value to us |
|---|---|---|---|
| [tiritfurkan/iqos-bar](https://github.com/tiritfurkan/iqos-bar) | Mac/Windows tray app, sticks/day over USB HID (`2759:0003`, report `0x3F`) | **MIT** | Register map above, verified example reply, CRC confirmed. Code is reusable with attribution. |
| [SabriEzzine/iqos-scope](https://github.com/SabriEzzine/iqos-scope) | WebHID dashboard (iqos-bar's source of the register map) | none (all rights reserved) | Facts only: registers 0x81, 0x82, 0x85. |
| [bingchen07/iqos-usb-control](https://github.com/bingchen07/iqos-usb-control) | WebHID console with a read-only register scanner (0x00–0x2F, 0x80–0x9F) | none | Facts only: payload length classes `0,4,14,24`, extended frame = header, len, payload, CRC-16 LE. |
| [Youkou970701/iqos-remote](https://github.com/Youkou970701/iqos-remote) | Native iOS app, ILUMA i PRIME tested | GPL-3.0 | Tag `0x8E` = sticks. Battery char `f8a54120`: `[2]` charger %, `[4..5]` charger mV, `[6]` holder %. Once bonded to a phone, other centrals can't connect. |
| [dirk742/iqos-lock](https://github.com/dirk742/iqos-lock) | Fork of the above: auto-lock after each stick | GPL-3.0 | Confirms counter increments per finished stick. |
| [SIDECHANNEL1/iqos](https://github.com/SIDECHANNEL1/iqos) (was V-VX, hauntedfail) | Rust crate = our [R] | GPL-3.0 | No commits since our pinned `0651c53`. The okhsunrog fork is identical. |
| [SIDECHANNEL1/iqos_cli](https://github.com/SIDECHANNEL1/iqos_cli), [.swift](https://github.com/SIDECHANNEL1/iqos_cli.swift) | CLIs on [R] (same author) | GPL-3.0 | No protocol of its own; see the deep check above. Issue #17: 0x90 on ILUMA ONE, unsolved. |
| [okhsunrog/iqos](https://github.com/okhsunrog/iqos) branch `agent/usb-transport` | Unmerged USB HID + measurement work on [R] | GPL-3.0 | Serial families, C0 0x80/0x81/0x03/0x85, C9 0x91, CRC-16 variant. See above. |
| [SIDECHANNEL1/Sphere](https://github.com/SIDECHANNEL1/Sphere) | Web Bluetooth port of [R] | GPL-3.0 | Independently confirms the three bad CRCs we flagged (Smart Gesture, FlexPuff off, lock confirm) and that diagnosis units are unverified. |
| [emin-alkan/iqos-iluma-usb-protocol](https://github.com/emin-alkan/iqos-iluma-usb-protocol) | USB probing notes | none | Says USB is fully locked, but used report `0x40` plus an extra `00`; iqos-bar shows that's the wrong framing. Treat as superseded. Notes an STM32-class MCU. |
| [kajisho5/holder-link](https://github.com/kajisho5/holder-link), [jonas7414/iqos_tool_ios_app](https://github.com/jonas7414/iqos_tool_ios_app) (+[MartialBE fork](https://github.com/MartialBE/iqos_tool)), [bingchen07/iqos-web](https://github.com/bingchen07/iqos-web), [hasanrezaie044-cloud/IQOS](https://github.com/hasanrezaie044-cloud/IQOS), [Pietrorocchi21](https://github.com/Pietrorocchi21/iqos-iluma-web-control) | Ports of [R] to iOS/Web/Android | GPL-3.0 or none | Nothing new beyond [R]. |
| [Megarushing/ha-iqos](https://github.com/Megarushing/ha-iqos) | Home Assistant integration (pre-ILUMA) | none | Holder in/out of case events; device only advertises for a while after boot. |
| [olegkrutskih/iQOS](https://github.com/olegkrutskih/iQOS), [vaxxi/iqos](https://github.com/vaxxi/iqos), [iYasha/iqos-api](https://github.com/iYasha/iqos-api), npm `iqos` (MIT, 0x77dev), `@openiqos/ble`, `@0x77/iqos.parser` (GPL) | 2017–2022, IQOS 2.4/3 era | mixed | Same GATT layout; battery only. |
| nonnil, "Analyzing IQOS BLE communication…" ([Speaker Deck](https://speakerdeck.com/nonnil/analyzing-iqos-ble-communication-and-capturing-ble-traffic-on-macos-129th-yurui-security-conference), 2026-03) | Talk by [R]'s author | n/a | Brightness write example, PacketLogger setup. Nothing new. |

## Our results, batch 1 on ILUMA ONE (M0004), 2026-12-13

All six reads answered over BLE (first one refused with 0x90, retry fine, as usual).
Log: `docs/captures/batch1-IQOS-ILUMA-ONE-20261213T000431Z.json`.

- **Multi-part replies decoded.** The 24-byte replies come as two notifications:
  `01 <addr> <hdr> <reg> + 16 bytes`, then `00 + 8 bytes + CRC`. The leading `00` of the
  continuation chunk is not frame data: CRC-8 over `hdr, reg, 24 payload bytes` matches only
  when it is dropped (checked on both replies).
- **Counters (C9 0x86), header `8E 21`** (our values redacted):
  - `u16 @0` = `u16 @4` = sticks (per iqos-bar)
  - `u32 @6` = time counter (≈ 3 min per stick if read as quarter-seconds, same ratio as iqos-bar's sample)
  - **puffs are `u32 @10`**, not u16 (≈ 8 per stick); real totals exceed 65 535, so iqos-bar's u16 would wrap.
  - `u16 @14` = 12 (iqos-bar sample: 16). Unknown.
- **Last session (C9 0x85), header `8D 21`:** `<u16 sticks> | 88 0E | <u32 time> | 00 00 00 07 | 01 | 35 02 | 64 08 | 64 64 00…`.
  Starts with the same stick count, so it's the record of the latest session. `u16 @13` = 565 (iqos-scope's "duration", unit unknown). Rest unknown.
- **Battery % (C0 0x90):** 60.
- **Stick state (C0 0x81):** `02 00 FF 07`. iqos-scope only knows `16` (inserted) and `01` (empty), so `02` is new.
- **Error state (C0 0x82):** 0.
- **Model code (C9 0x88):** ASCII `42PT`.

## Our results, batch 1 on ILUMA charger (M0001), 2026-12-13

Log: `docs/captures/batch1-IQOS-ILUMA-20261213T000844Z.json`. All CRCs OK.

- **Counters (C9 0x86), header `8A 21`, 14-byte short format:** `<u32 sticks> | <u32 time> | 00 00 00 00 00 00`
  (our values redacted). Time ≈ 3 min per stick if read as quarter-seconds, same ratio as the ONE. **No puff field.**
- **Last session (C9 0x85), header `89 21`:** `<u16> <u32 time> 90 00 00 6D 01 F4 02 E2`. Timestamp @2 (vs @4 on the ONE).
- **Battery % (C0 0x90):** error 2. **Model code (C9 0x88):** error 2.
- **Stick state (C0 0x81):** `E8 01 47 1B`, a different meaning on this model.
- **Error state (C0 0x82):** 0.
- **Error 2 most likely means "no such register on this unit".** That fits the error 2 we got for
  the settings reads on the ONE.
