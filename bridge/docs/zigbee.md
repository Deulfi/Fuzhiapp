# Zigbee version (ESP32-C6)

The same bridge over Zigbee instead of Wi-Fi. It is tested on an ESP32-C6 Super Mini with Zigbee2MQTT 2.14. ZHA is not tested.

## Pair with Zigbee2MQTT

First flash the board as in [the bridge guide](../README.md#install), steps 1 to 3. If another bridge controls the amp, press Disconnect on it.

1. Put [`wuzhi-amp.mjs`](../zigbee2mqtt/wuzhi-amp.mjs) into the folder `external_converters` in Zigbee2MQTT's data folder. Create the folder if it doesn't exist.
2. Restart Zigbee2MQTT.
3. Turn on "Permit join". The board joins by itself.

Without that file, dropdowns show up as numbers and buttons as switches. If you add it later, the entity IDs in Home Assistant change, so check your dashboards and automations.

To pair again, hold the board's BOOT button for 5 to 30 seconds and let go.

## Update over Zigbee

An update takes about 100 minutes, and with poor Zigbee reception several hours. Meanwhile the bridge can't control the amp, but the amp keeps playing. Use its knobs or the [web app](https://deulfi.github.io/Fuzhiapp/), and don't turn the amp off with the bridge: it would pop. Flashing over USB is much faster.

**One update:** in Zigbee2MQTT, open the device and its About tab. Under "Firmware version", choose the source "Custom firmware", enter this address and press "Update device firmware":

```
https://github.com/Deulfi/Fuzhiapp/releases/latest/download/wuzhi-amp-c6-zigbee.ota
```

**Be told about new versions:** in Zigbee2MQTT's settings, under "OTA updates", enter this address as "OTA index override file name" and restart Zigbee2MQTT. New versions then show up there and in Home Assistant, within about a day.

```
https://github.com/Deulfi/Fuzhiapp/releases/latest/download/zigbee-updates.json
```

**Faster:** under "Show update settings", set "Image block response delay" to 50 instead of 250. The update then takes about 50 minutes, but keeps the Zigbee network busier.

At the end the board restarts and connects to the amp again after about 10 seconds. Home Assistant can take a minute to show that. If the new version doesn't start, the board goes back to the old one; only then can the amp lose power for a moment.

Boards with a version before 0.2.2 need USB once more.

### If the converter has changed

Replace `wuzhi-amp.mjs` too and restart Zigbee2MQTT. On the device's page, press Interview, wait until it is done, then press Reconfigure. Otherwise new entities are missing or stay unknown. Do this after an update from version 0.2.3 or older, which adds the [pin settings](power.md#other-pins-or-parts); your pins stay as they were. If Reconfigure fails with `TABLE_FULL`, pair the board again.

## Entities

They work like those of the Wi-Fi version, see [controls.md](controls.md). Not included: the ten EQ bands, Forget amp, Gain up, Gain down, Amp firmware and Amp protocol. "Amp power after restart" and the pin settings are disabled in Home Assistant at first.

ZHA, and Zigbee2MQTT without the converter, show what is on the board:

| Endpoint | Entity | Shown as |
|---|---|---|
| 1 | Amp power | switch, named like the device |
| 2 | Mute | switch |
| 3 | AUX priority | switch |
| 4 | Beep | switch that goes back off |
| 5 | Source | number: 0 Bluetooth, 1 AUX |
| 6 | Auto-connect | switch |
| 7 | Disconnect phone audio | switch that goes back off |
| 8 | Connect | switch that goes back off |
| 9 | Disconnect | switch that goes back off |
| 10 | Apply pins | switch that goes back off |
| 11 | Gain | number, 0 to 30 |
| 12 | Beep volume | number, 0 to 30 |
| 13 | EQ | number: 0 Normal, 1 Rock, 2 Pop, 3 Classical, 4 Jazz, 5 Country, 6 User |
| 14 | Amp power after restart | number: 0 last state, 1 on, 2 off |
| 15 | Relay pin | number: 0 None, 1 GPIO0, 2 GPIO1, 3 GPIO2, 4 GPIO3, 5 GPIO7, 6 GPIO14 |
| 16 | Relay on at | number: 0 High, 1 Low |
| 17 | Button pin | number: 0 None, 1 GPIO0, 2 GPIO1, 3 GPIO2, 4 GPIO3, 5 GPIO6, 6 GPIO7, 7 GPIO14, 8 to 13 GPIO18 to GPIO23 |
| 18 | Button type | number: 0 Push button to GND, 1 Touch module |
| 21 | Amp connected | binary sensor |
| 22 | AUX cable | number: 0 off, 1 on |
| 23 | Bluetooth audio | number: 0 off, 1 on |

The board reports changes by itself. It sends the pin settings only once, about a minute after it has started.

Some Zigbee routers take the board in but don't pass its reports on: it still obeys, but its entities stay as they were. The board then restarts after about a minute, up to three times in a row, to join through another router. The amp keeps playing.

## Build it yourself

Use [`wuzhi-amp-c6-zigbee.yaml`](../configs/wuzhi-amp-c6-zigbee.yaml) with ESPHome 2026.12 or newer. Pins and the kind of button are at the top. Flash the first build over USB.

For an update over Zigbee, raise `version` in the YAML, build, and download the OTA file from ESPHome. Turn it into an update file, from the folder `bridge`:

```sh
python tools/zigbee_update_file.py firmware.ota.bin wuzhi-amp-c6-zigbee.ota
```

In Zigbee2MQTT, choose that file instead of the address.
