# Contributing

Thanks for helping. Three rules matter more than anything else.

## 1. Clean room: never paste GPL code

The protocol was first learned by reading two GPL-3.0 projects
([V-VX/iqos](https://github.com/V-VX/iqos), [mluis/iQOS.js](https://github.com/mluis/iQOS.js)).
To keep this project free to choose its own licence:

- Code is written **only from [`docs/PROTOCOL.md`](docs/PROTOCOL.md)** and from our own captures.
- Don't copy, translate or paraphrase code from those projects (or any other GPL code).
- If you learn something new from another project, add it to `PROTOCOL.md` as a *fact*
  (UUID, byte value, field position) with its source, and implement from there.

## 2. Ask before anything that could change device state

- Reads and notification subscriptions are fine.
- SCP *read* commands from the fixed info list (PROTOCOL.md §4) run without a prompt. Any
  other frame needs a confirm.
- Writes (§5) are added one per pull request, behind `ConfirmWrite` with a read-back,
  and reviewed by the maintainer before merge.
- Never write to undocumented characteristics. Never touch firmware updates.

## 3. Redact identifiers and usage data

Never commit, in code, tests, docs or issues:

- serials: Device Information `0x2A25`, the DUSN (S1/S2), and the Codentify (R3/R4)
- your usage: lifetime counters, last-session records, event-log times, first-use dates
- the high-entropy blobs from C9 `0x0A` / `0x15`

Tests use made-up values in the real layouts, with valid checksums.

## Capturing a device

The survey script is read-only: it scans, connects, reads every readable characteristic
and listens to notifications. It never writes (apart from the OS subscribing to
notifications).

```bash
python3 -m venv .venv
.venv/bin/pip install bleak
.venv/bin/python tools/ble_survey.py            # waits up to 60 s for an IQOS
.venv/bin/python tools/ble_survey.py --scan-only --label off
.venv/bin/python tools/ble_diff.py docs/captures/a.json docs/captures/b.json
```

Power the device on fully (hold the button ~4 s) so it advertises. While it listens, try
inserting and removing the holder. Raw captures land in `docs/captures/`, which is
gitignored because they contain serials and nearby devices.

### Redacting a capture for a fixture or issue

1. Replace the `value` and `value_ascii` of characteristic `00002a25-…` with `"REDACTED"`.
2. Remove every entry in `advertisers` except the IQOS device (other entries are your
   neighbours' phones, TVs and headphones).
3. Check: `grep -i 2a25 -A3 your.json` shows only `REDACTED`.

See `src/lib/fixtures/` for examples.

## Development

```bash
npm install
npm run dev
npm run lint && npm run check && npm test && npm run build
```

- `src/lib/protocol/` is pure TypeScript with no browser APIs. Every parser gets tests
  using frames in real layouts with made-up values.
- Unknown bytes are shown raw, never hidden or guessed at silently. Guesses go under a
  `hypothesis` field and render dimmed with 🔬.
