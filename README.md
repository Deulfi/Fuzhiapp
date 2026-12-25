# ESP32 bridge for Wuzhi amplifiers

Firmware for a small ESP32 board that stays connected to a Wuzhi Bluetooth amplifier and adds it to Home Assistant. It can also run without Home Assistant, with a control page on the board itself. Built with ESPHome, tested with the ZK-502MT.

If you only want to control the amp from a phone or computer, use the [web app](https://github.com/Deulfi/Fuzhiapp). It needs no extra hardware. Its README also says [which amps work](https://github.com/Deulfi/Fuzhiapp#compatibility).

## What you can control

- Source, gain, mute, EQ presets and the 10 EQ bands (the EQ only affects Bluetooth audio)
- AUX priority: the amp starts on Bluetooth and jumps back to it when a phone connects. With this on, the bridge puts it back on AUX as long as a cable is plugged in
- The volume of the amp's beeps, with a button to hear it
- Disconnecting the phone
- The amp's power, if you add a relay. It turns off without the loud pop that the amp makes on AUX, and comes back on the source you used last. You can also connect a push button for it

There are also sensors for the AUX cable, Bluetooth audio and the connection to the amp. Gain goes up in small steps, so the volume never jumps.

## Install

You need an ESP32-C3 board (the "Super Mini" is a cheap one), a USB data cable, and a computer with Chrome or Edge.

1. Download a file from the [latest release](https://github.com/Deulfi/Fuzhiapp/releases/latest): `wuzhi-amp-lean-factory.bin` for Home Assistant, or `wuzhi-amp-web-factory.bin` if you want the control page.
2. Plug in the board, open https://web.esphome.io, click Connect and pick the board. Then click Install and select the file.
3. Choose your Wi-Fi and enter the password when asked.
4. Put the board within a few metres of the amp. Turn the amp on and close other apps that control it. The board finds it by itself.
5. In Home Assistant, go to Settings, Devices and services, and click Configure on the discovered bridge. Without Home Assistant, open `http://wuzhi-amp-bridge-xxxxxx.local`. Your router's device list shows the exact name.

The [install guide](docs/install-firmware-file.md) has more detail, including updates and using several amps.

If you already use ESPHome, or have [another ESP32 board](docs/configuration.md#other-esp32-boards) with Bluetooth LE, build the firmware yourself from [`wuzhi-amp.yaml`](wuzhi-amp.yaml), with the [Device Builder](docs/install-device-builder.md) or on the [command line](docs/install-command-line.md).

## Good to know

Only one thing can control the amp at a time. While the bridge is connected, the web app and the official app can't find it. Press Disconnect to free the amp and Connect to take it back. Playing music over Bluetooth isn't affected.

The bridge looks for an amp whose name starts with "wuzhi". If yours is called something else, rename it in the web app, or set `name_prefix` in your own build.

## Documentation

- [configuration.md](docs/configuration.md): all entities and options, other ESP32 boards, wiring a relay and button
- [c6-zigbee.md](docs/c6-zigbee.md): ESP32-C6 over Zigbee instead of Wi-Fi (not yet tested)
- [troubleshooting.md](docs/troubleshooting.md): common problems and fixes
- [how-it-works.md](docs/how-it-works.md): what the bridge sends to the amp and when
- [development.md](docs/development.md): code layout, tests, building, releases

Written without code from the official app. Not affiliated with Wuzhi or Jieli. [MIT license](LICENSE)
