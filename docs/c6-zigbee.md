# ESP32-C6 over Zigbee

[`wuzhi-amp-c6-zigbee.yaml`](../wuzhi-amp-c6-zigbee.yaml) turns an ESP32-C6 Super Mini into a Zigbee version of the bridge: Bluetooth LE to the amp, Zigbee to Zigbee2MQTT or ZHA. No Wi-Fi, no ESPHome integration in Home Assistant. To use a C6 over Wi-Fi instead, see [Other ESP32 boards](configuration.md#other-esp32-boards).

**Status: compiles with ESPHome 2026.11.2, not yet tested on a board or an amp.**

## Wiring

| Signal | C3 | C6 |
|---|---|---|
| Amp power (relay or MOSFET driver) | GPIO4 | GPIO2 |
| Button or touch module | GPIO5 | GPIO3 |

GPIO4 and GPIO5 are boot strapping pins on the C6. The button defaults to a touch module (TTP223); see the substitutions for a push button. For a MOSFET, read "MOSFET instead of a relay" in [configuration.md](configuration.md) first.

## Setup

1. Press Disconnect on the old bridge or power it off: the amp accepts one control connection.
2. Copy the YAML into ESPHome (2026.11 or newer), connect the C6 over USB and install. Updates also go over USB.
3. Turn on "Permit join" in Zigbee2MQTT (2.8 or newer) or add a device in ZHA. The board joins by itself.

To pair again, hold the board's BOOT button for 5 to 30 seconds and let go.

## Entities

ESPHome's Zigbee has no selects and buttons, so switches and numbers stand in. Zigbee2MQTT may show generic names; the endpoint tells them apart.

| Endpoint | Entity | Type |
|---|---|---|
| 1 | Amp power | switch |
| 2 | Mute | switch |
| 3 | AUX priority | switch |
| 4 | Beep | switch, goes back off by itself |
| 5 | AUX source | switch: on AUX, off Bluetooth |
| 6 | Amp link | switch: off disconnects and stays off, for the web app or vendor app |
| 7 | Disconnect phone audio | switch, goes back off by itself |
| 11 | Gain | number, 0-30 |
| 12 | Beep volume | number |
| 13 | EQ preset | number: 0 Normal, 1 Rock, 2 Pop, 3 Classical, 4 Jazz, 5 Country, 6 User |
| 14 | Amp power after restart | number: 0 last state, 1 on, 2 off |
| 21 | Amp connected | binary sensor |
| 22 | AUX cable | binary sensor |
| 23 | Bluetooth audio | binary sensor |

The 10 EQ bands are left out: they only affect Bluetooth audio and would need 10 more endpoints.

## To check on the first run

- BLE and Zigbee share one radio. Watch for Zigbee dropouts while the bridge searches for the amp, and for BLE drops while it is connected.
- A value the amp refuses, such as AUX source without a cable, can stay on display in Zigbee2MQTT until the next real change.
