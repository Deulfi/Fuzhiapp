# Configuration reference

Everything below goes into the device's ESPHome YAML and needs ESPHome 2026.9 or newer. [`wuzhi-amp.yaml`](../configs/wuzhi-amp.yaml) contains all of it, with the amp power relay switched off. Every entity is optional: leave out what you don't need, and the bridge also skips the reads that only that entity needs.

## Required base

```yaml
esp32:
  variant: esp32c3  # your chip, see below
  framework:
    type: esp-idf

esp32_ble_tracker:
  scan_parameters:
    active: true

ble_client:
  - mac_address: "00:00:00:00:00:00"
    id: amp_ble

wuzhi_amp:
  ble_client_id: amp_ble
```

`esp-idf` is needed: Wi-Fi and BLE together don't fit well on a C3 with the Arduino framework.

## Other ESP32 boards

The bridge has no code for a particular chip. Set `chip` at the top of [`wuzhi-amp.yaml`](../configs/wuzhi-amp.yaml) and build. So far only the ESP32-C3 has been tested with an amp.

| Chip | `chip` | Pins for the [relay and button](#amp-power-relay-and-button) | Notes |
|---|---|---|---|
| ESP32-C3 | `esp32c3` | GPIO4, GPIO5 | Tested. Ready-made firmware. |
| ESP32-S3 | `esp32s3` | GPIO4, GPIO5 | |
| ESP32 (the original) | `esp32` | GPIO4, GPIO5 | GPIO5 is a boot strapping pin, so ESPHome warns about it. That is fine for a button with a pull-up. |
| ESP32-C6 | `esp32c6` | GPIO2, GPIO3 | GPIO4 and GPIO5 are boot strapping pins here. Can also use [Zigbee](c6-zigbee.md) instead of Wi-Fi. |
| ESP32-C5 | `esp32c5` | GPIO4, GPIO5 | |
| ESP32-C61 | `esp32c61` | GPIO4, GPIO5 | With a relay, also set `power_relay_storage: flash`: this chip has no RTC memory. After a power cut, the relay then takes its last state for a moment before "Amp power after restart" applies. |
| ESP32-H2 | | | No Wi-Fi. Would need a Zigbee config like [the one for the C6](c6-zigbee.md). |
| ESP32-S2 | | | Doesn't work: no Bluetooth. |

The pins only matter if you include the relay and button. Check your board's pinout first: a pin that is free on the chip can be wired to something on the board.

## `wuzhi_amp` options

```yaml
wuzhi_amp:
  ble_client_id: amp_ble
  name_prefix: wuzhi        # BLE name prefix for finding the amp (any case)
  query_target_info: true   # read-only GetTargetInfo after auth, logged once per connection
  log_private: false        # show the amp's address and ID string in the log
  auth_delay: 1s            # wait between enabling notifications and the auth challenge
  pair: false               # BLE pairing (encryption) before auth
```

- `name_prefix`: see "Finding the amp" below.
- `log_private`: the amp's Bluetooth address and the serial-like ID string in GetTargetInfo are redacted by default. `true` shows them and logs raw received frames at VERBOSE level. Don't post such logs.
- `auth_delay`: tested with 1 s and 5 s; both work.
- `pair`: the ZK-502MT works without it. With `true`, the board pairs (Just Works) and the amp stores a pairing for it.

## Finding the amp

With `mac_address: "00:00:00:00:00:00"`, the bridge watches BLE advertisements and adopts the first device whose name starts with `name_prefix`. The ZK-502MT advertises as "Wuzhiapp APP"; renaming the amp changes that name. The address is stored on the board and survives reboots and firmware updates; from then on the bridge connects only to that amp.

To pin one amp, put its address into `mac_address`. Then nothing is searched or stored.

```yaml
button:
  - platform: wuzhi_amp
    forget_amp:
      name: Forget amp
```

Forget amp drops the stored address; the next matching amp is adopted. It does nothing when `mac_address` is set.

## Gain

```yaml
number:
  - platform: wuzhi_amp
    gain:
      name: Gain
      max_gain: 40
```

- The amp's digital level (public attribute 1), the same as the web app's gain slider. The ZK-502MT uses 0-30 and ignores 31-40. The analog knob on the amp is separate.
- `max_gain` (0-40, default 40) is the cap. The bridge never sends a higher value; higher requests are lowered to the cap.
- Changes go in steps of 1, 120 ms apart, each confirmed by the amp. Home Assistant sees only the final value.
- If another app set the gain above the cap, the first write goes straight down to the cap.
- Unknown until the amp has reported its gain. Changes while the amp isn't connected are ignored.

```yaml
button:
  - platform: wuzhi_amp
    gain_up:
      name: Gain up
    gain_down:
      name: Gain down
```

One step per press, capped by the gain number's `max_gain` (40 if you left that number out). Easier than the slider on a phone.

## Mute

```yaml
switch:
  - platform: wuzhi_amp
    mute:
      name: Mute
```

- On: gain to 0 in one write (lowering needs no stepping).
- Off: back to the gain before muting, in steps of 1 without the usual pause (each step waits only for the amp's reply, so 0 to 25 takes about 2 seconds), never above `max_gain`.
- It's a switch so it can show whether the amp is muted. On a dashboard, a tile card makes it a mute button.
- Changing the gain ends the mute, and so does a disconnect (the amp then stays at gain 0).

## Connect, Disconnect, Auto-connect

```yaml
button:
  - platform: wuzhi_amp
    connect:
      name: Connect
    disconnect:
      name: Disconnect

switch:
  - platform: wuzhi_amp
    auto_connect:
      name: Auto-connect
```

- Auto-connect on (the default): the bridge connects by itself, after a drop and after a reboot. Kept across reboots of the board.
- Disconnect: disconnects and turns Auto-connect off, so the web app or the vendor app can use the amp's single control connection. It stays that way across reboots until you press Connect or turn Auto-connect on.
- While disconnected, the bridge can't control the amp: source, gain, EQ and AUX priority do nothing, their values are unknown, and the power goes off without standby. Amp connected shows it.
- Connect: turns Auto-connect back on. The bridge connects now, or at the next power-on if the amp power relay (below) is off.

## Amp power relay and button

Optional hardware: a relay that switches the amp's power, and a push button or touch module that toggles it. The public firmware has both. In your own config (ESPHome 2026.11 or newer), add [`power-relay.yaml`](../configs/power-relay.yaml):

```yaml
packages:
  power_relay: github://Deulfi/Fuzhiapp/bridge/configs/power-relay.yaml@main
```

If you build from a copy of this folder, remove the `#` in front of the `packages:` lines in `wuzhi-amp.yaml` instead.

The relay is on GPIO4 and the button on GPIO5. GPIO4 goes high after the first boot, so make sure your board doesn't use these pins for something else; [Other ESP32 boards](#other-esp32-boards) has pins for each chip. To change the pins or the wiring, add the lines you need to `substitutions:` in your config:

```yaml
substitutions:
  power_relay_pin: GPIO4
  power_relay_inverted: "false"  # "true" for relay boards that switch on a low pin
  power_button_pin: GPIO5
  # Push button to GND: INPUT_PULLUP and "true".
  # Touch module (TTP223 and similar, pin high while touched): INPUT_PULLDOWN and "false".
  power_button_mode: INPUT_PULLUP
  power_button_inverted: "true"
```

If you move the relay to another pin later, unplug the board once after that update. Until then the old pin keeps its level.

- Off sends the amp to standby first and cuts the power about 0.7 s later, because the amp pops loudly if it loses power while it is running. If the amp doesn't answer, the power goes off after 2 s.
- The power then stays off for at least 5 s. After a shorter break the amp wakes up only halfway: it connects, but ignores the source. If you turn it on sooner, Amp power shows on and the amp starts a few seconds later.
- Standby needs the connection to the amp. Without it (Auto-connect off, another app holds the amp, or the board is being updated), the power goes off at once and the amp pops.
- While the power is off, the bridge doesn't try to connect and stops BLE scanning, so it doesn't keep looking for an amp without power. On: it scans and connects, if Auto-connect is on.
- If only the board restarts, for example after an update, the amp stays on or off as it was. The bridge is just disconnected from it for about 10 seconds. The update from firmware 0.1.0 is the last one that cuts the amp's power for a moment: turn Amp power off before it, or the amp pops.
- Amp power after restart is for when the board itself had no power: Last state (default), On or Off. The relay stays off until the board has booted (well under a second), then is set accordingly. The first boot with Last state turns it on, so the bridge also works without a relay.
- Button wiring: a push button between the pin and GND uses the defaults. A touch module (TTP223 and similar) drives the pin high while touched: set `power_button_mode: INPUT_PULLDOWN` and `power_button_inverted: "false"`, or the button shows "on" while untouched and toggles on release.
- The relay, the button and Amp power after restart are disabled in Home Assistant by default; enable them on the device page if you use the hardware. The button works either way.

### Your own relay config

Without the package, put `amp_power` in front of any switch in your config that cuts the amp's power:

```yaml
switch:
  - platform: gpio
    id: amp_power_relay
    internal: true
    # hold_state and storage: rtc keep the amp on while the board restarts after an update.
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

In automations, switch `amp_power`, not the relay. Older configs name the relay as `power_switch` under `wuzhi_amp:` instead. That still works, but the power goes off without standby.

### MOSFET instead of a relay

No config change is needed: the pin stays high for as long as Amp power is on. Keep `power_relay_inverted: "false"` if a high signal switches the amp on.

- **Switch the plus line (high side), not the minus line.** Many cheap MOSFET boards and a bare N-channel MOSFET switch the minus line. The amp's ground is also connected through the AUX cable, so with the minus line cut, the amp's supply current can flow back through the AUX cable and the player or PC. That can keep the amp on or damage something.
- That includes the common mini modules with three pads (source, drain, gate) and an N-channel MOSFET such as the HYG038N03. They also need about 5 V at the gate; 3.3 V from the board isn't reliably enough.
- A P-channel MOSFET on the plus line needs a small driver transistor, because 3.3 V can't switch it off at 9-24 V. Its gate also needs protection: most allow only 20 V between gate and source. A ready-made high-side switch board or chip avoids both.
- Size it for the amp's supply voltage and at least its adapter's current, with headroom for the inrush into the amp's capacitors.
- Put a 10 kOhm resistor from the control pin to GND, so the amp stays off while the board boots.
- The board itself must be powered from before the switch.

## Source

```yaml
select:
  - platform: wuzhi_amp
    source:
      name: Source
```

- Bluetooth or AUX. Unknown while the amp has no source (idle).
- Follows the amp live (source push, SysInfo push).
- Bluetooth while already on Bluetooth sends nothing: the switch would drop the phone's audio link.
- AUX without a cable sends nothing; the amp would ignore it.
- The source you pick shows at once. If the amp doesn't switch within 2.5 s, the old one comes back.
- Picking Bluetooth pauses AUX priority, picking AUX resumes it (see AUX priority).
- The amp always starts on Bluetooth. To have it on AUX after every power-on, turn on [AUX priority](#aux-priority).

## EQ

```yaml
select:
  - platform: wuzhi_amp
    eq:
      name: EQ

number:
  - platform: wuzhi_amp
    eq_31:
      name: EQ 31 Hz
    # eq_63, eq_125, eq_250, eq_500, eq_1k, eq_2k, eq_4k, eq_8k, eq_16k the same way
```

- Presets Normal, Rock, Pop, Classical, Jazz, Country, and User. Unknown until the amp has reported its EQ.
- The bands appear under Configuration on the device page, sorted by name ("EQ 1 kHz" before "EQ 31 Hz"). `entity_category: ""` moves a band to Controls; a dashboard card keeps your order.
- The band numbers show the curve the amp reports, also for presets. Changing a band (-12..+12 dB) writes the User EQ with that band changed.
- The EQ only affects Bluetooth audio, not AUX.
- After power-on the amp accepts an EQ only once it has played Bluetooth audio; until then it answers every EQ write with Normal. The bridge logs that, shows Normal (what the amp really uses), and sends your choice again when Bluetooth audio connects or the source changes.
- The EQ is not kept across power cycles of the amp; there is no command to save it.

## AUX priority

```yaml
switch:
  - platform: wuzhi_amp
    aux_priority:
      name: AUX priority
```

Off by default; the setting is kept across reboots of the board. Same rules as the web app, except that it also acts on connect:

- Switches to AUX when the bridge connects and finds the amp on Bluetooth or idle with a cable in (an amp that just got power starts on Bluetooth). The web app doesn't do this.
- Then reacts to changes the amp reports: AUX cable plugged in, or the amp moving to Bluetooth or idle. Turning AUX priority on switches nothing by itself.
- Switches to AUX only while a cable is in. Never disconnects the phone.
- At most one switch every 2 s and 6 per minute, then a pause of a minute. Each switch is checked again 2.5 s later, because a phone often pulls the amp back.
- Picking Bluetooth in the source select pauses it, also across reconnects and a restart of only the board. Picking AUX, unplugging the cable, toggling AUX priority or switching the amp power relay off resumes it.

## Beep

```yaml
button:
  - platform: wuzhi_amp
    beep:
      name: Beep

number:
  - platform: wuzhi_amp
    beep_volume:
      name: Beep volume
```

The beep is the amp's startup and connect/disconnect sound. The button plays it at the set volume and briefly interrupts the music; changing the volume plays it too. Volume 0 is off. If the beep was turned off in the vendor app or the web app, both turn it on again. The volume is read once after connecting, uses the 0-30 scale and is capped by `max_gain`.

Beep used to be a switch. In an older config, move `beep:` from `switch:` to `button:`.

## Disconnect phone audio

```yaml
button:
  - platform: wuzhi_amp
    disconnect_phone:
      name: Disconnect phone audio
```

Drops the phone's or computer's Bluetooth audio link. If the amp isn't on Bluetooth, it switches there first, because the command only works there. With a cable in, the amp then goes back to AUX by itself. The phone reconnects from its own Bluetooth menu.

## Sensors

```yaml
binary_sensor:
  - platform: wuzhi_amp
    aux_cable:
      name: AUX cable
    bluetooth_audio:
      name: Bluetooth audio
    connected:
      name: Amp connected

text_sensor:
  - platform: wuzhi_amp
    firmware_version:
      name: Amp firmware
    protocol_version:
      name: Amp protocol
```

- AUX cable: from the amp's state, updated by its push.
- Bluetooth audio: the amp has no push for it, so it is re-read every 30 s and after each source change. After a switch to Bluetooth it is on too early: the amp already reports a device while it is still looking for the last one, which took up to 6 s and once over 30 s.
- Amp connected: the bridge holds an authenticated link.
- Without a connection, the last values stay on display while the amp is off and for 30 s after a power-on or a lost connection. Then they turn unknown, after Disconnect at once. A change you make meanwhile is taken back. Two exceptions: Mute goes off, and Bluetooth audio goes off when Amp power is turned off. After a restart of the bridge, the values are unknown until the amp has connected.

## Control page

```yaml
web_server:
  port: 80
  version: 3
```

ESPHome's own web server: every entity on a page at `http://<name>.local`, without Home Assistant. Costs RAM; the lean public firmware leaves it out.

## Not included, on purpose

- Renaming the amp (use the web app) and changing its pairing code (use the web app's logger page): both restart the amp.
- The protocol logger: web app only.
- Firmware updates of the amp: not supported anywhere in this project.
