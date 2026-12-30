# Development

How the bridge works, how to change it, and how to release it. The amp's protocol and behaviour are in [docs/](../../docs/README.md); this page doesn't repeat them.

## How it works

```
Home Assistant / control page          Zigbee2MQTT
        |  Wi-Fi (ESPHome API)               |  Zigbee
        +------------- ESP32 ----------------+
                         |  Bluetooth LE
                   Wuzhi ZK-502MT
```

The component has two layers:

- `wuzhi_protocol.*`: plain C++ without ESPHome. Authentication, frames, parsers, and payload builders with their limits. It is a port of the web app's `web/src/protocol/` and is tested on a PC.
- `wuzhi_amp.*` and the `*.py` platforms: the ESPHome side. It runs the connection, matches replies to requests and maps the amp's state to entities.

Where the web app has a rule (gain steps, AUX priority timing, EQ retry), the bridge uses the same numbers.

### Connection

1. Find the amp by name, unless an address is configured or stored.
2. Connect and discover services. Writes are split into 20 bytes.
3. Pair, only with `pair: true`.
4. Enable notifications, then wait `auth_delay`.
5. Authenticate ([PROTOCOL.md §4](../../docs/PROTOCOL.md#4-authentication-handshake-mandatory-v)).
6. Read what the configured entities need.
7. Follow the amp's pushes, and acknowledge those that ask for it.

Repeated authentication and quick reconnects can block the amp's control channel until it is switched off and on. So there is one attempt per connection. After a failed one the bridge waits 30 s, then twice as long each time, up to 10 minutes.

### What is sent, and when

| When | What | Read/write |
|---|---|---|
| connect | auth | - |
| connect, if `query_target_info` is on (default), or the Bluetooth audio or protocol sensor is configured | GetTargetInfo | read |
| connect, if gain, gain buttons, mute, source, EQ, AUX cable or AUX priority configured | GetSysInfo | read |
| connect, if beep configured | beep query | read |
| connect, if firmware sensor configured | model query | read |
| every 30 s, and after a source change, if Bluetooth audio sensor configured | GetTargetInfo | read |
| you change gain, or unmute | SetSysInfo attr 1, one step at a time | write |
| you mute | SetSysInfo attr 1, 0 in one write | write |
| the amp doesn't confirm a gain change | GetSysInfo, for the real gain | read |
| you change source | Function command (BT `FF 00`, AUX `FF 03`) | write |
| you change EQ or a band | SetSysInfo attr 4 | write |
| the amp refused your EQ, then Bluetooth audio connects or the source changes | the same EQ again | write |
| you press Beep or change its volume | Wuzhi `0x02` | write |
| you press Disconnect phone audio | (Function BT,) opcode `0x06` | write |
| AUX priority on, a cable in, and the amp on Bluetooth or idle on connect or after leaving AUX | Function AUX | write |
| you turn Amp power off | Wuzhi `0x04` (standby); the relay opens 0.6 s after the amp's answer, without an answer after 2 s | write |

### ESPHome's GATT table

`ble_client` (ESPHome 2026.10) frees its copy of the amp's GATT table once all its nodes report "established" and no counted notify registration is pending. Enabling notifications needs that table. The component therefore registers through `BLEClient::register_for_notify()` and reports "established" only after notifications are on. Without this, notifications silently never get enabled and the amp's replies are lost.

## Code layout

Paths here are from `bridge/`, except the workflow's.

| Path | Content |
|---|---|
| `components/wuzhi_amp/wuzhi_protocol.h/.cpp` | Protocol core in plain C++17: auth, frames, reassembly, parsers, payload builders with limits. No ESPHome includes. |
| `components/wuzhi_amp/wuzhi_amp.h/.cpp` | The ESPHome component: `ble_client` node, BLE scan listener, connection state machine, entities. |
| `components/wuzhi_amp/__init__.py` | Component schema and code generation. |
| `components/wuzhi_amp/{number,select,switch,button,binary_sensor,text_sensor}.py` | Entity platforms. |
| `components/zigbee_ota/` | Updates over Zigbee, which ESPHome doesn't have: an `ota` platform for any config with `zigbee`. Also restarts the board when no report gets through (`report_watch.h`). |
| `tests/test_protocol.cpp` | Host tests for the protocol core. |
| `configs/wuzhi-amp-c3-wifi.yaml`, `configs/wuzhi-amp-c6-wifi.yaml` | Configs of the public firmware over Wi-Fi: the chip and its pins. |
| `configs/wifi.yaml` | Everything else of these two. |
| `configs/wuzhi-amp.yaml` | Example config for any chip, using the local component. |
| `configs/power-relay.yaml` | Amp power relay and button (optional hardware), included by the configs. |
| `configs/pin-settings.yaml` | Relay and button pins that can be changed while running, for the public firmware. Each config has its own list of pins. |
| `configs/c6-radio-reset.yaml` | Switches off what Zigbee firmware left running in the ESP32-C6's radio, included by both C6 configs. |
| `configs/wuzhi-amp-c6-zigbee.yaml` | Config of the ESP32-C6 firmware over Zigbee, also of the public file. |
| `zigbee2mqtt/wuzhi-amp.mjs` | Zigbee2MQTT converter for that config: real buttons and selects, as on the Wi-Fi bridge. |
| `tests/test_converter.mjs` | Checks the converter against the Zigbee config. |
| `tools/zigbee_update_file.py` | Makes the update file for Zigbee2MQTT out of the C6 firmware. |
| `tests/test_zigbee_update.cpp` | Checks that the board gets the firmware back out of that file. |
| `tests/test_report_watch.cpp` | Checks when lost reports make the board restart. |
| `configs/secrets.example.yaml` | Template for `secrets.yaml`. |
| `.github/workflows/esphome-firmware.yml` | Runs the tests, builds the firmware files and releases. |

## Rules

- Clean-room: implement only from the [protocol docs](../../docs/README.md) and tests on your own amp. No vendor code or assets.
- Never build a gain or beep value above the cap; keep that check in the protocol core.
- On connect, send only the reads that an entity or option needs. The only write on connect is a switch to AUX, for AUX priority (if the user turned it on).
- Don't guess protocol details. Unknown behaviour goes into [OPEN_QUESTIONS.md](../../docs/OPEN_QUESTIONS.md) and gets tested first.
- No OTA or firmware features for the amp.
- The amp's Bluetooth address and ID string are not logged unless `log_private` is on.

## Adding a control or sensor

Something on the board itself (LED, knob, display) needs no C++. Use the existing entities in YAML, as `configs/power-relay.yaml` does.

For something the amp can do, the beep volume is a complete example: search for `beep`.

1. **Protocol** (`wuzhi_protocol.*`): a builder or parser with its limits, and a test in `tests/test_protocol.cpp`. If the command isn't in the protocol docs yet, try it in the web app's logger first.
2. **State** (`wuzhi_amp.h`): the value, unknown until the amp reports it; the entity pointer and its setter; an entity class that calls one method.
3. **Read** (`wuzhi_amp.cpp`): store and publish the value where its reply or push is handled. Add the entity to the matching `needs_...()` function, or nothing asks the amp for the value on connect.
4. **Write**: one method. If the amp isn't connected or the value isn't known yet, it sends nothing and publishes the old value again.
5. **Disconnect**: set the value back to unknown in `reset_link_()` and publish it there. The entity keeps the last value for a while: use `publish_number()`, and add it to `publish_values_()` and `forget_values_()`.
6. **Platform file** (`number.py`, `switch.py`, ...): the key, the schema and the setter call.
7. **Configs**: `configs/wuzhi-amp.yaml` and `configs/wifi.yaml`. Also `configs/wuzhi-amp-c6-zigbee.yaml`, with a new endpoint number, and `zigbee2mqtt/wuzhi-amp.mjs`, with a raised `version`. For a button or select, copy how Beep or EQ does it.
8. **Docs**: [controls.md](controls.md), and the table [above](#what-is-sent-and-when).

## Adding a chip

Add it to the table in [build.md](build.md#3-your-board) and to `compile` in the workflow. The component itself should need no change.

Publish ready-made files for a chip only after someone has used it with an amp. They also need their own config file under `configs/` with its own `dashboard_import` address: with the C3's address, "Take control" would give the board a C3 config. For Wi-Fi, include `wifi.yaml` and add the file to `build` in the workflow.

A chip that also has a Zigbee radio needs `c6-radio-reset.yaml` in its config. Flashing over USB doesn't reset that radio: after Zigbee firmware it keeps receiving, and has overwritten the new firmware's code on its first start.

## Host tests

Any C++17 compiler:

```sh
cd tests
```

```sh
g++ -std=c++17 -Wall -Wextra -I../components/wuzhi_amp test_protocol.cpp ../components/wuzhi_amp/wuzhi_protocol.cpp -o test_protocol
```

```sh
./test_protocol
```

They check the E1 vectors and frame examples from `PROTOCOL.md`, frame reassembly, the parsers and redaction, the handshake against a simulated amp, the gain steps, and the caps on gain, beep and EQ.

The Zigbee2MQTT converter has its own test (Node 22 or newer), from `bridge/`:

```sh
npm install --no-save --prefix . zigbee-herdsman-converters
```

```sh
node tests/test_converter.mjs
```

It checks that the converter and `configs/wuzhi-amp-c6-zigbee.yaml` have the same names on the same endpoints, and that every value gets to the board and back.

When lost reports make the board restart, also from `bridge/`:

```sh
g++ -std=c++17 -Wall -Wextra -Icomponents/zigbee_ota tests/test_report_watch.cpp -o tests/test_report_watch
```

```sh
tests/test_report_watch
```

The update file for Zigbee2MQTT, also from `bridge/`, with the OTA file of a C6 build:

```sh
python tools/zigbee_update_file.py firmware.bin update.ota
```

```sh
g++ -std=c++17 -Wall -Wextra -Icomponents/zigbee_ota tests/test_zigbee_update.cpp -o tests/test_zigbee_update
```

```sh
tests/test_zigbee_update firmware.bin update.ota
```

## Building

- Own build with the local component: `esphome run configs/wuzhi-amp.yaml` (see [build.md](build.md)).
- Public firmware locally: `esphome compile configs/wuzhi-amp-c3-wifi.yaml`. This fetches the component from GitHub. To build the one in your folder: `esphome -s component_source ../components compile configs/wuzhi-amp-c3-wifi.yaml`. For the ESP32-C6, use `wuzhi-amp-c6-wifi.yaml`.
- The component needs ESPHome 2026.9 or newer and says so when you validate a config. If you use a newer ESPHome function, raise the version in `components/wuzhi_amp/__init__.py`.

## CI and releases

`.github/workflows/esphome-firmware.yml` runs on every push to `main` and pull request that changes `bridge/`. It builds the component from the checked-out code, so a fork or pull request tests its own changes.

- `test` runs the host tests and the converter test.
- `build` builds the public firmware over Wi-Fi for the ESP32-C3 and the ESP32-C6 with `esphome/build-action` and keeps the `.bin` files as run artifacts.
- `zigbee` does the same for the ESP32-C6 over Zigbee, makes and tests its update file, and writes the list in which Zigbee2MQTT looks for new versions.
- `compile` builds `configs/wuzhi-amp.yaml` for the original ESP32, the ESP32-S3 and the ESP32-C6, only to see that they still compile.

A release:

1. Set `version` under `esphome: project:` in `configs/wifi.yaml` and `configs/wuzhi-amp-c6-zigbee.yaml`. Zigbee2MQTT only installs a higher version.
2. Commit and push.
3. Tag and push the tag:

   ```sh
   git tag esphome-vX.Y.Z
   ```

   ```sh
   git push origin esphome-vX.Y.Z
   ```

If the tests and all firmware builds pass, the workflow publishes `wuzhi-amp-c3-wifi-{factory,ota}.bin`, `wuzhi-amp-c6-wifi-{factory,ota}.bin`, `wuzhi-amp-c6-zigbee-factory.bin`, `wuzhi-amp-c6-zigbee.ota` and `zigbee-updates.json` as a GitHub release.

## The old branch

Until version 0.2.3 the bridge had its own branch, `esphome-bridge`. Boards and configs from that time still load from it, so it stays online, but it gets no changes.
