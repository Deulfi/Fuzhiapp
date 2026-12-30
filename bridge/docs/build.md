# Build the firmware yourself

For other ESP32 boards, other pins, or your own changes. You need [ESPHome](https://esphome.io) 2026.9 or newer, or 2026.11 for the relay and button. If a ready-made file fits, [flash that](../README.md#install) instead.

This page is about the Wi-Fi version. The Zigbee version has [its own config](zigbee.md#build-it-yourself).

## 1. Get the config

[`wuzhi-amp.yaml`](../configs/wuzhi-amp.yaml) contains every control. Remove what you don't want.

**ESPHome Device Builder:** create a new device and replace its YAML with that file. Then replace the `external_components` block, so that the component comes from GitHub:

```yaml
external_components:
  - source:
      type: git
      url: https://github.com/Deulfi/Fuzhiapp
      ref: main
      path: bridge/components
    components: [wuzhi_amp]
    refresh: 1d
```

`refresh` is how often ESPHome looks for a newer component.

**Command line:** [install ESPHome](https://esphome.io/guides/installing_esphome), then get the files. The config uses the component from the same folder tree.

```sh
git clone https://github.com/Deulfi/Fuzhiapp.git
```

```sh
cd Fuzhiapp/bridge/configs
```

## 2. Secrets

The config needs `wifi_ssid`, `wifi_password` and `api_key`. In the Device Builder, enter them under Secrets. On the command line, copy [`secrets.example.yaml`](../configs/secrets.example.yaml) to `secrets.yaml` in the same folder and fill it in. Git ignores that file; don't share it.

`api_key` encrypts the connection to Home Assistant and the updates. It is 32 random bytes in base64.

Windows (PowerShell):

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Fill($b); [Convert]::ToBase64String($b)
```

Linux and macOS:

```sh
openssl rand -base64 32
```

## 3. Your board

Set `chip` at the top of the config. The bridge has no code for a particular chip, but only the ESP32-C3 and ESP32-C6 have been tested with an amp over Wi-Fi.

| Chip | `chip` | Pins for relay and button | Notes |
|---|---|---|---|
| ESP32-C3 | `esp32c3` | GPIO4, GPIO5 | |
| ESP32-S3 | `esp32s3` | GPIO4, GPIO5 | |
| ESP32 (the original) | `esp32` | GPIO4, GPIO5 | ESPHome warns about GPIO5, a boot strapping pin. That is fine for a button with a pull-up. |
| ESP32-C6 | `esp32c6` | GPIO2, GPIO3 | GPIO4 and GPIO5 are boot strapping pins here. |
| ESP32-C5 | `esp32c5` | GPIO4, GPIO5 | |
| ESP32-C61 | `esp32c61` | GPIO4, GPIO5 | With a relay, also set `power_relay_storage: flash`, because this chip has no RTC memory. After a power cut, the relay then takes its last state for a moment before "Amp power after restart" applies. |
| ESP32-H2 | | | No Wi-Fi. Would need a config like the Zigbee one. |
| ESP32-S2 | | | Doesn't work: no Bluetooth. |

Check your board's pinout: a pin that is free on the chip can be used for something on the board.

## 4. Relay and button

Leave this out if you don't switch the amp's power. [power.md](power.md) has the wiring.

In the Device Builder, add:

```yaml
packages:
  power_relay: github://Deulfi/Fuzhiapp/bridge/configs/power-relay.yaml@main
```

On the command line, remove the `#` in front of the `packages:` lines in the config instead.

To change pins or wiring, add the lines you need to `substitutions:`:

```yaml
substitutions:
  power_relay_pin: GPIO4
  power_relay_inverted: "false"      # "true" for a relay that switches on a low pin
  power_button_pin: GPIO5
  power_button_mode: INPUT_PULLUP    # touch module: INPUT_PULLDOWN
  power_button_inverted: "true"      # touch module: "false"
```

If your config has its own `on_boot`, write it as a list (`- priority: ...`). Otherwise it replaces the one in the package, and the relay is no longer set after a restart.

If you move the relay to another pin later, unplug the board once after that update. Until then the old pin keeps its level. (The ready-made firmware, which can [change pins while running](power.md#other-pins-or-parts), takes care of that itself.)

If you already have a switch that cuts the amp's power, put `amp_power` in front of it instead of using the package. `hold_state` and `storage: rtc` keep the amp on while the board restarts:

```yaml
switch:
  - platform: gpio
    id: amp_power_relay
    internal: true
    pin:
      number: GPIO4
      hold_state: true
    restore_state:
      storage: rtc
  - platform: wuzhi_amp
    amp_power:
      id: amp_power
      name: Amp power
      relay: amp_power_relay
```

## 5. Flash

**Device Builder:** click Install, then Manual download, then "Factory format". Flash that file as in [the bridge guide](../README.md#install), steps 2 and 3. If your Device Builder runs on the same computer or is opened over HTTPS, "Plug into this computer" does it in one step.

**Command line:** plug in the board, run this and pick the USB port:

```sh
esphome run wuzhi-amp.yaml
```

The first build downloads about 1 GB and takes several minutes. The log should then show:

```
Found amp "Wuzhiapp APP", RSSI -63; stored (address not logged)
Connected to amp, discovering services
Authenticated with amp
```

In Home Assistant, go to Settings, Devices and services, click Configure on the discovered bridge and enter your `api_key`.

## Update

- **Device Builder:** Install, then Wirelessly. "Clean build files" fetches the newest component at once.
- **Command line:** `git pull`, then `esphome run wuzhi-amp.yaml` and pick the network address.

To stay on a release, set its tag as `ref`. Releases up to `esphome-v0.2.3` have the component in another folder: use `path: components` with them.

Older configs with `ref: esphome-bridge` still build, but get no new versions. Change them to the block in step 1.

## Bridge options

```yaml
wuzhi_amp:
  ble_client_id: amp_ble
  name_prefix: wuzhi
  query_target_info: true
  log_private: false
  auth_delay: 1s
  pair: false
```

| Option | Meaning |
|---|---|
| `name_prefix` | The bridge takes the first amp whose Bluetooth name starts with this, in any case, and remembers it across restarts and updates. To fix it to one amp, set `mac_address` under `ble_client` instead. |
| `query_target_info` | Read the device info once per connection and log it. |
| `log_private` | Show the amp's Bluetooth address and ID string in the log, and raw frames at VERBOSE level. Don't post such logs. |
| `auth_delay` | Wait before logging in to the amp. 1 s and 5 s both work. |
| `pair` | Pair over Bluetooth first. The ZK-502MT doesn't need it. |

Keep `framework: esp-idf`: Wi-Fi and Bluetooth together don't fit well on a C3 with Arduino.

For the control page, add this. It needs more RAM.

```yaml
web_server:
  port: 80
  version: 3
```

If you use the bridge without Home Assistant, also add `reboot_timeout: 0s` under `api:`. Otherwise the board restarts every 15 minutes.

In configs from before version 0.2.1, move `beep:` from `switch:` to `button:` and replace `power_switch` with `amp_power`; `power_switch` still works, but cuts the power without standby.
