# Documentation

For people who want to understand, extend or fork the project. If you just want to use the app, the [main README](../README.md) is enough.

| File | What it covers |
|---|---|
| [FEATURES.md](FEATURES.md) | What the web app and the ESP32 bridge each do, one row per feature |
| [development.md](development.md) | Code layout, building, testing, deploying, safety rules, how to add support for another model |
| [logger.md](logger.md) | The protocol logger page: what each section does and how to capture a useful log |
| [PROTOCOL.md](PROTOCOL.md) | The Bluetooth protocol: GATT layout, frame format, authentication, commands, Wuzhi-specific frames |
| [DEVICE_ID_AND_FIRMWARE.md](DEVICE_ID_AND_FIRMWARE.md) | What identifies the amp (SDK type, target-info fields, model query) and what is known about firmware files |
| [AC6925A-amp-board.md](AC6925A-amp-board.md) | The Bluetooth chip on the amp board: marking, pinout, traced connections, USB pads, download mode |
| [SDK_EXTRAS.md](SDK_EXTRAS.md) | Jieli SDK commands the vendor app never uses, and what a ZK-502MT answers to them |
| [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) | What was tested on a real ZK-502MT, with the results, and what is still open |
| [DECISIONS.md](DECISIONS.md) | Why the app behaves the way it does, in the order the decisions were made |
| [reference/](reference/) | Small Python reference implementations of the auth function and the frame builder |

## How the protocol knowledge was gathered

PROTOCOL.md was written from a static analysis of the official Android app, then corrected with tests on a real amp. It describes interoperability facts only: UUIDs, byte layouts, opcodes, and behaviour. Each claim is tagged with where it comes from.

The app in this repository was written only from that document and from tests on a real amp, using the logger. No vendor code, images or other assets are included. Anything that was only read from the vendor app or inferred is tested on the amp before the app relies on it; OPEN_QUESTIONS.md records each test.
