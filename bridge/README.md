# ESP32 bridge for Wuzhi amplifiers

Firmware for a small ESP32 board that stays connected to the amp over Bluetooth and adds it to Home Assistant. It is built with ESPHome and tested with the ZK-502MT. [Which amps work](../README.md#what-works-with-it)

You can control the source, gain, mute, equalizer and beep volume, keep the amp on AUX, and disconnect the phone. With a [relay or MOSFET](docs/power.md) the bridge also switches the amp's power, without the loud pop. [All controls](docs/controls.md)

## Choose a version

| Version | Board | Connects to | File for the first flash |
|---|---|---|---|
| Wi-Fi | ESP32-C3 | Home Assistant, or just your browser | `wuzhi-amp-c3-wifi-factory.bin` |
| Wi-Fi | ESP32-C6 | Home Assistant, or just your browser | `wuzhi-amp-c6-wifi-factory.bin` |
| Zigbee | ESP32-C6 | Zigbee2MQTT (ZHA not tested) | `wuzhi-amp-c6-zigbee-factory.bin` |

If you don't know which one to take, take the first. The boards tested are the cheap "Super Mini" ones. The ESP32-C6 over Wi-Fi hasn't been tried with an amp yet. For another ESP32, or to change the firmware, [build it yourself](docs/build.md).

## Install

You need the board, a USB **data** cable (charge-only cables don't work), and a computer with Chrome or Edge.

1. Download the file from the [latest release](https://github.com/Deulfi/Fuzhiapp/releases/latest).
2. If the board is already wired to the amp's power supply, unplug that supply: it and USB both feed the board's 5V pin.
3. Plug in the board and open https://web.esphome.io. Click Connect and pick the board's port, often "USB JTAG/serial debug unit". Click Install, select the file and wait until it is done.\
   No port? Unplug the board, hold its BOOT button, plug it in and release BOOT.
4. Connect the board to your network:
   - **Wi-Fi:** the same page offers "Configure Wi-Fi". Pick your network and enter the password. If you missed that, join the hotspot "Wuzhi Amp Bridge Setup" with a phone and pick your network there.
   - **Zigbee:** follow [Pair with Zigbee2MQTT](docs/zigbee.md#pair-with-zigbee2mqtt).
5. Put the board within a few metres of the amp and turn the amp on. Close the web app and the official app. The board finds the amp within seconds and remembers it.
6. For the Wi-Fi version, open the controls:
   - **Home Assistant:** go to Settings, Devices and services, and click Configure on the discovered "Wuzhi Amp Bridge". Do this soon: until then the board accepts connections and updates without a key.
   - **Control page:** open `http://wuzhi-amp-bridge-xxxxxx.local`. Your router's device list shows the exact name. The page has no password: [turn it off](docs/controls.md#control-page) if you don't need it.

If something doesn't work, see [troubleshooting](docs/troubleshooting.md).

## Good to know

- **Only one thing can control the amp at a time.** While the bridge is connected, the web app and the official app can't find it. Press Disconnect to free the amp and Connect to take it back. Playing music over Bluetooth isn't affected.
- **The amp's name has to start with "wuzhi".** If yours is called something else, rename it in the web app, or set `name_prefix` in your [own build](docs/build.md#bridge-options).
- **Several amps:** each board takes the first amp it finds. Turn on one amp at a time while each board finds its own. The Forget amp button makes a Wi-Fi board look again.

## Update

`wuzhi-amp-c3-wifi` replaces `wuzhi-amp-lean` and `wuzhi-amp-web`. The board keeps its network, amp and entities. A board with `lean` has no page to upload to, so update it over USB.

An update or restart of the board leaves the amp playing as it was. Update from version 0.1.0 with the amp turned off, because that version cuts its power for a moment.

- **Wi-Fi:** open the control page, scroll to "OTA Update" and upload the `ota.bin` file for your board from the new release: `wuzhi-amp-c3-wifi-ota.bin` or `wuzhi-amp-c6-wifi-ota.bin`.
- **Zigbee:** through Zigbee2MQTT, see [Update over Zigbee](docs/zigbee.md#update-over-zigbee).
- **Any version, over USB:** repeat steps 1 to 3 of the installation with the new `factory.bin`. A Wi-Fi board keeps its network and the amp.
- **With the ESPHome Device Builder:** "Take control" of the discovered board turns it into a config of your own that updates over Wi-Fi.

## More

- [Controls](docs/controls.md): what each entity does
- [Switching the amp's power](docs/power.md): relay, MOSFET, push button and touch module
- [Zigbee](docs/zigbee.md): pairing, updates and entities of the ESP32-C6 version
- [Build it yourself](docs/build.md): own config, other boards, options
- [Troubleshooting](docs/troubleshooting.md)
- [Development](docs/development.md): how the bridge works, code, tests and releases
