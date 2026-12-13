# Configuration reference

Everything below goes into the device's ESPHome YAML. [`wuzhi-amp.yaml`](../wuzhi-amp.yaml) contains all of it. Every entity is optional: leave out what you don't need, and the bridge also skips the reads that only that entity needs.

## Required base

```yaml
esp32:
  board: esp32-c3-devkitm-1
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

With `mac_address: "00:00:00:00:00:00"`, the bridge watches BLE advertisements and adopts the first device whose name starts with `name_prefix`. The ZK-502MT advertises as "wuzhi APP"; a rename in the vendor app changes that name. The address is stored on the board and survives reboots and firmware updates; from then on the bridge connects only to that amp.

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
- Unknown until the amp has reported its gain, and after a disconnect. Changes while unknown are ignored.

```yaml
button:
  - platform: wuzhi_amp
    gain_up:
      name: Gain up
    gain_down:
      name: Gain down
```

One step per press, capped by `max_gain`. Easier than the slider on a phone.

## Mute

```yaml
switch:
  - platform: wuzhi_amp
    mute:
      name: Mute
```

- On: gain to 0 in one write (lowering needs no stepping).
- Off: back to the gain before muting, in steps of 1 without the usual pause (each step waits only for the amp's reply, so 0 to 20 takes well under a second), never above `max_gain`.
- It's a switch so it can show whether the amp is muted. On a dashboard, a tile card makes it a mute button.
- Changing the gain ends the mute, and so does a gain change made elsewhere.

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
- Connect: connects now. With Auto-connect off, the bridge stays connected until the link drops and then waits for the next press.
- While the amp power relay (below) is off, Connect does nothing.
- Older configs: rename the `connect` switch ("Connect to amp") to `auto_connect`.

## Amp power relay and button

Optional hardware: a relay that switches the amp's power, and a push button or touch module that toggles it. The public firmware has both on GPIO4 (relay) and GPIO5 (button); change them with substitutions. GPIO4 and GPIO5 are free on the ESP32-C3, the ESP32-S3 and the original ESP32 (GPIO5 is a boot strapping pin on the original ESP32, which is fine for a button with a pull-up). The ESP32-C6 needs other pins, see [c6-zigbee.md](c6-zigbee.md).

```yaml
substitutions:
  power_relay_pin: GPIO4
  power_relay_inverted: "false"  # "true" for relay boards that switch on a low pin
  power_button_pin: GPIO5
  # Push button to GND: INPUT_PULLUP and "true".
  # Touch module (TTP223 and similar, pin high while touched): INPUT_PULLDOWN and "false".
  power_button_mode: INPUT_PULLUP
  power_button_inverted: "true"

esphome:
  # ...
  on_boot:
    priority: 200
    then:
      - lambda: |-
          size_t mode = id(amp_power_after_restart).active_index().value_or(0);
          bool on = mode == 1 ? true : mode == 2 ? false : id(amp_power_last);
          if (on) id(amp_power).turn_on(); else id(amp_power).turn_off();
          id(amp_power_booted) = true;

globals:
  - id: amp_power_last
    type: bool
    restore_value: true
    initial_value: "true"
  - id: amp_power_booted
    type: bool
    restore_value: false
    initial_value: "false"

wuzhi_amp:
  ble_client_id: amp_ble
  power_switch: amp_power

switch:
  - platform: gpio
    id: amp_power
    name: Amp power
    pin:
      number: ${power_relay_pin}
      inverted: ${power_relay_inverted}
    restore_mode: ALWAYS_OFF
    on_state:
      - lambda: 'if (id(amp_power_booted)) id(amp_power_last) = x;'
    disabled_by_default: true

select:
  - platform: template
    id: amp_power_after_restart
    name: Amp power after restart
    entity_category: config
    options:
      - Last state
      - "On"
      - "Off"
    initial_option: Last state
    optimistic: true
    restore_value: true
    disabled_by_default: true

binary_sensor:
  - platform: gpio
    id: amp_power_button
    name: Amp power button
    pin:
      number: ${power_button_pin}
      mode: ${power_button_mode}
      inverted: ${power_button_inverted}
    filters:
      - delayed_on: 30ms
      - delayed_off: 30ms
    disabled_by_default: true
    on_press:
      - switch.toggle: amp_power
```

- `power_switch` (any switch) tells the bridge whether the amp has power. Off: the bridge disconnects, doesn't try to connect and stops BLE scanning. On: it scans and connects again (if Auto-connect is on). This mainly stops pointless retries against an amp without power.
- Amp power after restart: Last state (default), On or Off. The relay stays off until the board has booted (well under a second), then is set accordingly. The first boot with Last state turns it on, so a board without a relay works as before.
- Button wiring: a push button between the pin and GND uses the defaults. A touch module (TTP223 and similar) drives the pin high while touched: set `power_button_mode: INPUT_PULLDOWN` and `power_button_inverted: "false"`, or the button shows "on" while untouched and toggles on release.
- The relay, the button and Amp power after restart are disabled in Home Assistant by default; enable them on the device page if you use the hardware. The button works either way.

### MOSFET instead of a relay

No config change is needed: the pin stays high for as long as Amp power is on. Keep `power_relay_inverted: "false"` if a high signal switches the amp on.

- **Switch the plus line (high side), not the minus line.** Many cheap MOSFET boards and a bare N-channel MOSFET switch the minus line. The amp's ground is also connected through the AUX cable, so with the minus line cut, the amp's supply current can flow back through the AUX cable and the player or PC. That can keep the amp on or damage something.
- That includes the common mini modules with three pads (source, drain, gate) and an N-channel MOSFET such as the HYG038N03. They also need about 5 V at the gate; 3.3 V from the board isn't reliably enough.
- A P-channel MOSFET on the plus line needs a small driver transistor, because 3.3 V can't switch it off at 9-24 V. Its gate also needs protection: most allow only 20 V between gate and source. A ready-made high-side switch board or chip avoids both.
- Size it for the amp's supply voltage and at least its adapter's current, with headroom for the inrush into the amp's capacitors.
- Put a 10 kOhm resistor from the control pin to GND, so the amp stays off while the board boots.
- The board itself must be powered from before the switch.
- The pin drops while the board restarts, also after an update, so the amp loses power for a moment. A relay does the same.

## Source

```yaml
select:
  - platform: wuzhi_amp
    source:
      name: Source
```

- Bluetooth, AUX, or Idle. Idle is only shown (the amp has no source); selecting it does nothing.
- "Not connected" while the bridge has no link (ESPHome selects can't be "unknown"); selecting it does nothing. The EQ select does the same.
- Follows the amp live (source push, SysInfo push).
- Bluetooth while already on Bluetooth sends nothing: the switch would drop the phone's audio link.
- AUX without a cable sends nothing; the amp would ignore it.
- Picking Bluetooth pauses AUX priority, picking AUX resumes it (see AUX priority).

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

- Presets Normal, Rock, Pop, Classical, Jazz, Country, and User.
- The bands appear under Configuration on the device page, sorted by name ("EQ 1 kHz" before "EQ 31 Hz"). `entity_category: ""` moves a band to Controls; a dashboard card keeps your order.
- The band numbers show the curve the amp reports, also for presets. Changing a band (-12..+12 dB) writes the User EQ with that band changed.
- The EQ only affects Bluetooth audio, not AUX.
- After power-on the amp accepts an EQ only once it has played Bluetooth audio; until then it answers every EQ write with Normal. The bridge logs that, shows Normal (what the amp really uses), and sends your choice once more when Bluetooth audio connects or the source changes.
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
- Picking Bluetooth in the source select pauses it, also across reconnects. Picking AUX, unplugging the cable, toggling AUX priority or switching the amp power relay off resumes it.

## Beep

```yaml
switch:
  - platform: wuzhi_amp
    beep:
      name: Beep

number:
  - platform: wuzhi_amp
    beep_volume:
      name: Beep volume
```

The amp's startup and connect/disconnect sounds, read once after connecting. The volume uses the 0-30 scale and is capped by `max_gain`. Switches can't be "unknown": Beep shows off until the amp has reported it, and Mute shows off after a disconnect.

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
- Bluetooth audio: the amp has no push for it, so it is re-read every 30 s and after each source change.
- Amp connected: the bridge holds an authenticated link.
- While not connected, gain, AUX cable, Bluetooth audio, beep volume and the EQ bands show as unknown. The two selects keep their last value (ESPHome selects can't be set back to unknown); use Amp connected to tell.
- Amp firmware: from the Wuzhi model query, "V002.10" on the ZK-502MT. Amp protocol: from GetTargetInfo, "2.1".

## Control page

```yaml
web_server:
  port: 80
  version: 3
```

ESPHome's own web server: every entity on a page at `http://<name>.local`, without Home Assistant. Costs RAM; the lean public firmware leaves it out.

## Not included, on purpose

- Renaming the amp and changing its pairing code: both restart the amp. Use the web app.
- The protocol logger: web app only.
- Firmware updates of the amp: not supported anywhere in this project.
