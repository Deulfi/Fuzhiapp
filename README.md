# Wuzhi Amp Bridge (ESP32 + ESPHome)

A small ESP32 board running ESPHome that stays connected to a Wuzhi ZK-502MT amp over Bluetooth LE and makes it available to Home Assistant over Wi-Fi. It can also serve a control page of its own. Tested on an ESP32-C3 Super Mini, which costs only a few euros.

This branch holds only the bridge. The web app, the protocol docs and the protocol logger are on [`main`](https://github.com/Deulfi/Fuzhiapp). The bridge is a C++ port of the web app's protocol code and follows the same safety rules. Clean-room (written from the project's own notes and tests, no vendor code), MIT licence.

## What it does

- **Controls:** gain (capped, changed in steps of 1) with up/down buttons and mute, source (Bluetooth/AUX), EQ preset and the 10 User EQ bands, beep (the amp's startup and connect/disconnect sounds) and its volume, disconnecting the phone's audio.
- **AUX priority:** goes back to AUX when the amp leaves it while a cable is in, also right after connecting.
- **Status:** AUX cable, Bluetooth audio, amp connected, amp firmware and protocol version.
- **Connection:** connect, disconnect, auto-connect, forget amp.
- **Amp power (optional hardware):** a relay that powers the amp and a push button or touch module that toggles it.

All entities are tested on a ZK-502MT. [docs/configuration.md](docs/configuration.md) explains each one.

## One connection only

The amp accepts one control connection. While the bridge holds it, the web app and the vendor app can't connect, and the other way round. Bluetooth audio from your phone isn't affected. To use one of the apps, press Disconnect or power the board off; press Connect to take the amp back.

## Getting started

| Way | For | Guide |
|---|---|---|
| Ready-made firmware file | Simplest: flash from the browser, nothing to configure | [install-firmware-file.md](docs/install-firmware-file.md) |
| ESPHome Device Builder | You already run ESPHome and want to edit the config | [install-device-builder.md](docs/install-device-builder.md) |
| ESPHome command line | Build and flash from your own PC | [install-command-line.md](docs/install-command-line.md) |

You need an ESP32 board with Bluetooth LE, a USB data cable, and the amp within a few metres of the board. The ready-made firmware files ([latest release](https://github.com/Deulfi/Fuzhiapp/releases/latest)) are for the ESP32-C3; other ESP32 boards need your own build.

## More

- [configuration.md](docs/configuration.md): every option and entity, with YAML.
- [how-it-works.md](docs/how-it-works.md): connection sequence, what is sent when, safety rules, the amp's quirks.
- [troubleshooting.md](docs/troubleshooting.md): common problems and fixes.
- [development.md](docs/development.md): file layout, host tests, building, releases.
