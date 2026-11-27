# Porting the app: feasibility notes

Surface-level thinking, not a plan. Effort estimates assume one person who knows the target platform reasonably well.

## What carries over

Whatever the target, the hard part is already understood and written down:

- **Protocol knowledge**: docs/PROTOCOL.md plus the tested results in docs/OPEN_QUESTIONS.md. This is the expensive part, and it's done.
- **Protocol code**: `src/protocol/` is plain TypeScript with no browser dependencies, about 1,000 lines: auth, framing, reassembly, request matching, parsers, Wuzhi frames, guard. It can be reused as-is in anything that runs JavaScript, or ported line by line elsewhere. The auth (E1/SAFER+) is the only fiddly part, and it already exists in Python too (`docs/reference/jl_auth.py`), with test vectors.
- **Behaviour rules**: AUX priority, "don't resend what's already set", the EQ refusal after power-on, the disconnect-only-on-Bluetooth rule. They are small and documented in docs/DECISIONS.md.

What has to be redone each time: the Bluetooth transport (about 200 lines) and the UI.

### One connection only (tested)

The amp accepts a single BLE control connection. While one device holds it, the amp doesn't show up in other devices' choosers. Any always-connected bridge (background app, ESP32, HA) therefore becomes *the* way to control the amp, and has to offer control to everything else itself.

## 1. A real Android app

### Option A: wrap the PWA (Capacitor)
Put the existing web app in a native shell and swap `transport.ts` for a native BLE plugin (e.g. `@capacitor-community/bluetooth-le`).

- Reuse: almost everything.
- Gains: the device is remembered reliably, no browser flags, a real app icon, an APK.
- Limits: background work is still awkward. A WebView doesn't run when the app is closed, so AUX priority still only works while the app is open, unless you add native background code, at which point you're halfway to option B.
- Effort: **low to medium**, a few days.

### Option B: native Kotlin app
Port `src/protocol/` to Kotlin and write a Compose UI.

- Gains, all of them reasons to do it at all:
  - **A foreground service** keeps the BLE connection open in the background, so AUX priority works all the time. It shows a permanent notification, which Android requires.
  - **CompanionDeviceManager** (Android 12+): the system wakes the app when the amp comes into range or connects, without the app running all the time. This is the "only active when it notices the amp" behaviour, and it needs no root.
  - Quick Settings tile or home-screen widget: "AUX" with one tap.
  - Intents for Tasker or Automate, i.e. the "curl-like" control from earlier.
- Costs: Android BLE quirks (GATT error 133, reconnect handling), permissions (`BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, notifications), battery-optimisation exemptions on some phones. Distribution as an APK on GitHub releases or F-Droid; no Play Store needed.
- Effort: **medium to high**, a few weeks to get to the PWA's feature level plus the background service. The protocol port itself is maybe two or three days; most of the time goes into Android lifecycle and BLE robustness.

## 2. Magisk / APatch module

- **What modules are good at:** replacing system files and running shell scripts at boot (`service.sh`) as root.
- **The problem:** Android has no command-line BLE client. BLE GATT on Android is only available through the Java APIs. The NDK has none, and the Bluetooth stack owns the radio, so you can't talk to the controller directly either.
- **Workarounds:**
  - Run a Java/dex program via `app_process` as root, the way scrcpy's server works. It has no app context or permissions of its own, so getting `BluetoothManager` working needs reflection hacks that tend to break between Android versions.
  - Detect the amp by polling `dumpsys bluetooth_manager` or watching logcat for A2DP connects, then trigger the dex program. Fragile.
  - Or have the module just install a normal app as a privileged system app. That is option 1B plus a module wrapper.
- **What root actually adds:** granting permissions and battery exemptions automatically. Both can also be done once via `adb`.
- **Verdict:** **high effort, fragile, little gain** over a native app with CompanionDeviceManager. Not recommended, except as a thin installer for option 1B.

## 3. Home Assistant integration

- **No Bluetooth on the HA machine is not a blocker:** an ESP32 running ESPHome as a **Bluetooth proxy** (a few euros) gives HA active BLE connections. Proxies have a small number of connection slots, about three per ESP32.
- **Approach:** a custom integration in Python using HA's Bluetooth stack, which is bleak plus `bleak-retry-connector`. Auth and frame building already exist as Python references. Entities would map naturally:
  - `select`: source (Bluetooth/AUX), EQ preset
  - `number`: gain (with the limit), EQ bands
  - `switch`: AUX priority, beep
  - `binary_sensor`: AUX cable in, phone connected
  - `button`: disconnect phone audio
  - Profiles and AUX priority become ordinary HA automations.
- **Gains:** the connection can be held open permanently, so AUX priority works around the clock (but see the single-connection question above). Control from any device through HA, voice assistants, and dashboards.
- **Costs:**
  - HA integration structure: config flow, coordinator, entity classes.
  - Handling proxy disconnects.
  - HACS packaging if others should use it.
- **Effort:** **medium**, about a week for someone who has written an HA integration before; more otherwise.
- **Alternative:** a custom ESPHome component in C++ on the ESP32 itself, which talks to the amp and exposes entities to HA directly. Needs no HA-side code, but the protocol has to be ported to C++ and debugged on a microcontroller: **medium to high**.

## 4. ESP32 as the bridge (user's idea)

An ESP32 holds the amp's control connection permanently and offers:
- a small web page (the same controls as the PWA, served by the ESP32 on the LAN, so any phone or PC browser works without Bluetooth or flags), and
- Home Assistant entities, via ESPHome's native API or MQTT.

- Fits the single-connection limit: the ESP32 *is* the one connection, and everything else talks to it over Wi-Fi.
- AUX priority runs on the ESP32, always on, independent of any phone.
- Port: the protocol to C++ (auth, framing, client, parsers, ~1,000 lines of TS), NimBLE client, a web UI (the PWA's HTML/CSS can mostly be reused, served from flash with a small JSON/WebSocket API instead of Web Bluetooth).
- Two ways to build it: an ESPHome external component (HA integration for free, web UI via ESPHome's web server is basic), or plain Arduino/ESP-IDF firmware (full control over the web page; HA via MQTT discovery).
- Costs: debugging BLE on a microcontroller, flashing and OTA updates, Wi-Fi setup for non-technical users.
- Effort: **medium to high**. Probably the most useful option for a fixed installation.

## Summary

| Option | Effort | Background / always-on | Root needed | Worth it? |
|---|---|---|---|---|
| Capacitor wrapper | Low–medium | No (only while open) | No | Only for "no browser flags" |
| Native Kotlin app | Medium–high | Yes (foreground service, CompanionDeviceManager) | No | Yes, if always-on AUX priority matters |
| Magisk/APatch module | High | Yes, fragile | Yes | No |
| HA custom integration (+ ESP32 proxy) | Medium | Yes | No | Yes, for HA users |
| ESP32 bridge (web page + HA) | Medium–high | Yes | No | Yes, for a fixed install; fits the single-connection limit |

Shortlist: a native app or the ESP32 bridge. The native app keeps everything on the phone; the ESP32 suits a fixed setup and serves every device on the network, which matters given the amp only allows one control connection.
