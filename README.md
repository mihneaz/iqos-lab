# IQOS Lab

A small static web app that talks to IQOS devices over Web Bluetooth, shows what it can
learn about them, and keeps a raw BLE log for debugging. Target browsers: Chrome on macOS
and [Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055) on iPhone.

**Try it:** [iqos.lab.mihnea.dk](https://iqos.lab.mihnea.dk) (Chrome on desktop, or Bluefy on iPhone).

![The app in demo mode, with made-up values](docs/screenshot.png)

> **Not affiliated with, endorsed by or supported by Philip Morris International** or any
> of its affiliates. IQOS, ILUMA, HEETS and TEREA are their trademarks. Use at your own risk.
> The app only sends read commands from a fixed list, never writes or firmware updates.
> For adult users of these products. Nothing here is health advice.

## Status

**Read-only explorer.** Connect over Bluetooth or USB to read the model, firmware, battery and
status, then a fixed set of read-only commands: serials, lifetime counters (sticks, puffs, heating
time), the last session, the device clock, the event log and settings flags. Readings are kept as
local snapshots in the browser, with a per-day history. A raw log shows every frame in plain
language. A demo mode replays recorded captures without a device.

## Supported devices

| Device | Model | Connection | Status |
|---|---|---|---|
| IQOS ILUMA (pocket charger + holder) | M0001 | Bluetooth, USB | tested |
| IQOS ILUMA ONE | M0004 | Bluetooth, USB | tested |
| IQOS 3 DUO / ORIGINALS DUO | A1505 | Bluetooth, USB | tested |
| IQOS ORIGINAL ONE | M0011 | USB only | tested |
| ILUMA PRIME, ILUMA i, ILUMA i PRIME | | Bluetooth | expected, untested |

USB uses WebHID (Chrome desktop only). Details per model in [`docs/DEVICES.md`](docs/DEVICES.md).

Other models are untested. Captures from other devices are welcome, see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Known behaviour

- **Waking:** a short press on the button is enough on both ILUMA models. The device is only
  discoverable for a short while after that.
- **Device metadata reads work every time, but can be slow.** Both models refuse the first
  SCP command after connecting and again after a while idle (ATT 0x90, `NotSupportedError`
  in Chrome). The page retries each refused command once, which always went through in
  testing. After idling, the first 5 to 8 commands then take about 1.6 s each (roughly 10 s
  in total) before the device speeds up to under 0.1 s per command. A read right after
  connecting is fast (under 1 s for all ten commands). This looks like a slow, low-power
  Bluetooth link while idle; a web page can't change it. Details in
  [`docs/PROTOCOL.md`](docs/PROTOCOL.md).
- **Charging** is detected from a status bit (both models), still marked unverified.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests (protocol layer, parsers, guard, replay)
npm run lint && npm run check && npm run build
```

Web Bluetooth needs HTTPS (or `localhost`). `npm run build` produces a static site in `dist/`.

### Snapshot upload (optional)

Each reading is saved as a snapshot in the browser. A build can also send snapshots to an
HTTP endpoint of your own. Out of the box nothing is uploaded. To turn it on:

```bash
cp .env.example .env.local   # gitignored
```

then fill `VITE_INGEST_URL` and `VITE_INGEST_TOKEN` and rebuild. The app POSTs a JSON array of
`{ subject, entity, captured_at, data }` with `Authorization: Bearer <token>`, in batches of
50, and retries unsent ones later. Both values are readable in the built page, so give it a
write-only, rate-limited token.

## Safety

- **Read-only first.** Writes will come one at a time, each behind a confirm dialog
  that shows the exact bytes, and each with a read-back.
- **Never touches firmware.** The transport refuses writes to every characteristic except
  the SCP control point. The undocumented writable characteristics (`fe272aa0`, `04941060`)
  are hard-blocked.
- **Unconfirmed SCP writes are refused.** Only frames that exactly match a known read
  command pass without a one-time confirm token.
- **Serials stay out of the repo.** The app reads and shows device serials and the Codentify;
  none are committed, and test data uses made-up values.
- On macOS the first connection triggers an OS pairing prompt ("Connect"). That's the
  operating system, not this app.

## Privacy

The app reads your device's serials, Codentify and usage counters. With "Remember device" on,
each reading is saved as a snapshot in your browser (localStorage). On iqos.lab.mihnea.dk,
snapshots are also sent to the site owner's server for research purposes. Turn "Remember
device" off to keep nothing and send nothing. If you build the app yourself, nothing is
uploaded unless you set your own endpoint (see Snapshot upload).

## Docs

- [`docs/PROTOCOL.md`](docs/PROTOCOL.md): everything known about the BLE protocol, with
  confidence tags
- [`docs/REGISTERS.md`](docs/REGISTERS.md): register map from read-only sweeps
- [`docs/USB.md`](docs/USB.md): the USB (WebHID) route
- [`docs/DEVICES.md`](docs/DEVICES.md): supported devices
- [`docs/PRIOR_ART.md`](docs/PRIOR_ART.md): other projects and what we took from them (facts only)
- [`tools/`](tools/README.md): the read-only probe scripts we used (research tools)

The docs are working notes. File names like `docs/captures/…` and `rawlog-…` refer to our raw
captures, which aren't published because they contain serials.

## Licence

[MIT](LICENSE). No code was copied or translated from the GPL projects listed in
`docs/PRIOR_ART.md`; we took protocol facts only, with sources, and wrote the code from
`docs/PROTOCOL.md`.
