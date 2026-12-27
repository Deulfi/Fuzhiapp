# ESP32-C6 over Zigbee

[`wuzhi-amp-c6-zigbee.yaml`](../wuzhi-amp-c6-zigbee.yaml) turns an ESP32-C6 Super Mini into a Zigbee version of the bridge: Bluetooth LE to the amp, Zigbee to Zigbee2MQTT or ZHA. Wi-Fi is off and only for updates, and there is no ESPHome integration in Home Assistant. To use a C6 over Wi-Fi instead, see [Other ESP32 boards](configuration.md#other-esp32-boards).

**Status: runs on a C6 Super Mini with Zigbee2MQTT. Not tested: ZHA, updates over Wi-Fi.**

## Wiring

| Signal | C3 | C6 |
|---|---|---|
| Amp power (relay or MOSFET driver) | GPIO4 | GPIO2 |
| Button or touch module | GPIO5 | GPIO3 |

GPIO4 and GPIO5 are boot strapping pins on the C6. The button defaults to a touch module (TTP223); see the substitutions for a push button. For a MOSFET, read "MOSFET instead of a relay" in [configuration.md](configuration.md) first.

## Setup

1. Press Disconnect on the old bridge or power it off: the amp accepts one control connection.
2. Add the secrets `wifi_ssid`, `wifi_password` and `api_key` to ESPHome, as for the [Wi-Fi bridge](install-device-builder.md#1-secrets). They are only for updates.
3. Copy the YAML into ESPHome (2026.11 or newer), connect the C6 over USB and install. If it is already wired up, unplug the amp's power supply first: USB and the supply both feed the board's 5V pin.
4. Zigbee2MQTT only: put [`wuzhi-amp.mjs`](../zigbee2mqtt/wuzhi-amp.mjs) into the folder `external_converters` in Zigbee2MQTT's data folder (create it if needed) and restart Zigbee2MQTT. Without this file, buttons and dropdowns show up as switches and numbers.
5. Turn on "Permit join" in Zigbee2MQTT (tested with 2.14) or add a device in ZHA. The board joins by itself.

To pair again, hold the board's BOOT button for 5 to 30 seconds and let go.

**Updating:** turn Amp power off, because the board restarts and cuts the amp's power. Turn on Wi-Fi for updates and install wirelessly from ESPHome. After the restart, Wi-Fi is off again. A board without this switch needs USB once more.

If the converter has changed, replace it too and restart Zigbee2MQTT. On the device's page, press Interview, wait until it is done, then press Reconfigure: otherwise new entities are missing or stay unknown. If Reconfigure fails with `TABLE_FULL`, entries of older versions fill the board's memory for this: pair it again. The first time you add the converter, the entity IDs in Home Assistant change: check your dashboards and automations.

## Entities

With the converter, these look and work in Home Assistant like the ones of the Wi-Fi bridge; [configuration.md](configuration.md) explains them. Only Wi-Fi for updates is extra. ESPHome's Zigbee has no selects and buttons, so ZHA, or Zigbee2MQTT without the converter, shows what is on the board instead:

| Endpoint | Entity | Type | Without the converter |
|---|---|---|---|
| 1 | Amp power | switch | named like the device |
| 2 | Mute | switch | |
| 3 | AUX priority | switch | |
| 4 | Beep | button | switch, goes back off by itself |
| 5 | Source | select | number: 0 Bluetooth, 1 AUX |
| 6 | Auto-connect | switch | |
| 7 | Disconnect phone audio | button | switch, goes back off by itself |
| 8 | Connect | button | switch, goes back off by itself |
| 9 | Disconnect | button | switch, goes back off by itself |
| 10 | Wi-Fi for updates | switch | |
| 11 | Gain | number, 0-30 | |
| 12 | Beep volume | number, 0-30 | |
| 13 | EQ | select | number: 0 Normal, 1 Rock, 2 Pop, 3 Classical, 4 Jazz, 5 Country, 6 User |
| 14 | Amp power after restart | select, disabled in Home Assistant by default | number: 0 last state, 1 on, 2 off |
| 21 | Amp connected | binary sensor | |
| 22 | AUX cable | binary sensor | number: 0 off, 1 on |
| 23 | Bluetooth audio | binary sensor | number: 0 off, 1 on |

Not there: the 10 EQ bands (they only affect Bluetooth audio and would need 10 more endpoints), Forget amp, Gain up, Gain down, Amp firmware and Amp protocol.

## To check on the first run

- BLE and Zigbee share one radio. Watch for Zigbee dropouts while the bridge searches for the amp, and for BLE drops while it is connected.
