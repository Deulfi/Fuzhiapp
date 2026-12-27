# Development

## Layout

| Path | Content |
|---|---|
| `components/wuzhi_amp/wuzhi_protocol.h/.cpp` | Protocol core in plain C++17: auth, frames, reassembly, parsers, payload builders with limits. No ESPHome includes. |
| `components/wuzhi_amp/wuzhi_amp.h/.cpp` | The ESPHome component: `ble_client` node, BLE scan listener, connection state machine, entities. |
| `components/wuzhi_amp/__init__.py` | Component schema and code generation. |
| `components/wuzhi_amp/{number,select,switch,button,binary_sensor,text_sensor}.py` | Entity platforms. |
| `components/zigbee_ota/` | Updates over Zigbee, which ESPHome doesn't have: an `ota` platform for any config with `zigbee`. |
| `tests/test_protocol.cpp` | Host tests for the protocol core. |
| `firmware/wuzhi-amp-lean.yaml`, `firmware/wuzhi-amp-web.yaml` | Configs of the public firmware files (Home Assistant only, and with the control page). |
| `wuzhi-amp.yaml` | Example config for any chip, using the local component. |
| `packages/power-relay.yaml` | Amp power relay and button (optional hardware), included by the configs. |
| `wuzhi-amp-c6-zigbee.yaml` | Config of the ESP32-C6 firmware over Zigbee, also of the public file. |
| `zigbee2mqtt/wuzhi-amp.mjs` | Zigbee2MQTT converter for that config: real buttons and selects, as on the Wi-Fi bridge. |
| `tests/test_converter.mjs` | Checks the converter against the Zigbee config. |
| `tools/zigbee_update_file.py` | Makes the update file for Zigbee2MQTT out of the C6 firmware. |
| `tests/test_zigbee_update.cpp` | Checks that the board gets the firmware back out of that file. |
| `secrets.example.yaml` | Template for `secrets.yaml`. |
| `.github/workflows/esphome-firmware.yml` | Runs the tests, builds the firmware files and releases. |

The protocol core is a port of the web app's `src/protocol/` on `main`. Where the web app has a rule (gain stepping, AUX priority timing, EQ retry), the bridge uses the same numbers.

## Rules

- Clean-room: implement only from the docs on `main` and tests on your own amp. No vendor code or assets.
- Never build a gain or beep value above the cap; keep that check in the protocol core.
- On connect, send only the reads that an entity or option needs. The only write on connect is a switch to AUX, for AUX priority (if the user turned it on).
- Don't guess protocol details. Unknown behaviour goes into `OPEN_QUESTIONS.md` on `main` and gets tested first.
- No OTA or firmware features for the amp.
- The amp's Bluetooth address and ID string are not logged unless `log_private` is on.

## Adding a control or sensor

Something on the board itself (LED, knob, display) needs no C++. Use the existing entities in YAML, as `packages/power-relay.yaml` does.

For something the amp can do, the beep volume is a complete example: search for `beep`.

1. **Protocol** (`wuzhi_protocol.*`): a builder or parser with its limits, and a test in `tests/test_protocol.cpp`. If the command isn't in the docs on `main` yet, try it in the web app's logger first.
2. **State** (`wuzhi_amp.h`): the value, unknown until the amp reports it; the entity pointer and its setter; an entity class that calls one method.
3. **Read** (`wuzhi_amp.cpp`): store and publish the value where its reply or push is handled. Add the entity to the matching `needs_...()` function, or nothing asks the amp for the value on connect.
4. **Write**: one method. If the amp isn't connected or the value isn't known yet, it sends nothing and publishes the old value again.
5. **Disconnect**: set the value back to unknown in `reset_link_()` and publish it there. The entity keeps the last value for a while: use `publish_number()`, and add it to `publish_values_()` and `forget_values_()`.
6. **Platform file** (`number.py`, `switch.py`, ...): the key, the schema and the setter call.
7. **Configs**: `wuzhi-amp.yaml` and `firmware/wuzhi-amp-lean.yaml` (the web variant includes it). Also `wuzhi-amp-c6-zigbee.yaml`, with a new endpoint number, and `zigbee2mqtt/wuzhi-amp.mjs`, with a raised `version`. For a button or select, copy how Beep or EQ does it.
8. **Docs**: `configuration.md`, and the table in `how-it-works.md` of what is sent and when.

## Adding a chip

Add it to the table in [configuration.md](configuration.md#other-esp32-boards) and to `compile` in the workflow. The component itself should need no change.

Publish ready-made files for a chip only after someone has used it with an amp. They also need their own config file under `firmware/` with its own `dashboard_import` address: with the C3's address, "Take control" would give the board a C3 config.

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

The Zigbee2MQTT converter has its own test (Node 22 or newer), from the main folder:

```sh
npm install --no-save --prefix . zigbee-herdsman-converters
```

```sh
node tests/test_converter.mjs
```

It checks that the converter and `wuzhi-amp-c6-zigbee.yaml` have the same names on the same endpoints, and that every value gets to the board and back.

The update file for Zigbee2MQTT, also from the main folder, with the OTA file of a C6 build:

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

- Own build with the local component: `esphome run wuzhi-amp.yaml` (see [install-command-line.md](install-command-line.md)).
- Public firmware locally: `esphome compile firmware/wuzhi-amp-lean.yaml`. This fetches the component from GitHub. To build the one in your folder: `esphome -s component_source ../components compile firmware/wuzhi-amp-lean.yaml`.
- The component needs ESPHome 2026.9 or newer and says so when you validate a config. If you use a newer ESPHome function, raise the version in `components/wuzhi_amp/__init__.py`.

## CI and releases

`.github/workflows/esphome-firmware.yml` runs on every push to `esphome-bridge` and on pull requests. It builds the component from the checked-out code, so a fork or pull request tests its own changes.

- `test` runs the host tests and the converter test.
- `build` builds both public variants for the ESP32-C3 with `esphome/build-action` and keeps the `.bin` files as run artifacts.
- `zigbee` does the same for the ESP32-C6 over Zigbee, makes and tests its update file, and writes the list in which Zigbee2MQTT looks for new versions.
- `compile` builds `wuzhi-amp.yaml` for the original ESP32, the ESP32-S3 and the ESP32-C6, only to see that they still compile.

A release:

1. Set `version` under `esphome: project:` in both `firmware/*.yaml` and in `wuzhi-amp-c6-zigbee.yaml`. Zigbee2MQTT only installs a higher version.
2. Commit and push.
3. Tag and push the tag:

   ```sh
   git tag esphome-v0.1.0
   ```

   ```sh
   git push origin esphome-v0.1.0
   ```

If the tests and the three firmware builds pass, the workflow publishes `wuzhi-amp-{lean,web}-{factory,ota}.bin`, `wuzhi-amp-c6-zigbee-factory.bin`, `wuzhi-amp-c6-zigbee.ota` and `zigbee-updates.json` as a GitHub release. `main`'s README links to the latest release.

## Branches

`esphome-bridge` holds only the bridge; `main` holds the web app and the protocol docs. The two are never merged into each other. Protocol findings from bridge testing go into the docs on `main`.
