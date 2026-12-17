# Probe tools

Research scripts used to work out the protocol. They are not part of the web app.

- **Read-only.** Every frame they send is a plain register read or a documented read command.
  None of them writes a setting or touches firmware.
- **Reads can still restart a device.** On IQOS 3-era firmware (3 DUO, ORIGINAL ONE), register
  `0x002` rebooted the device and sweeps caused random reboots. `sweep.py` and `usb_probe.swift`
  skip `0x002`. No counters or settings changed in our tests, but use them at your own risk.
- **Bluetooth** scripts (`*.py`) need Python 3 and `bleak`; see CONTRIBUTING.md. On macOS run them
  from a terminal app that has Bluetooth permission.
- **USB** scripts (`*.swift`) run with `swift tools/<name>.swift` on macOS (IOKit HID).
- Output goes to `docs/captures/`, which is gitignored: captures contain serials.
