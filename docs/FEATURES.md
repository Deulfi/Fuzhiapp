# Features: web app and ESP32 bridge

What each part of the project does. The web app (PWA) and the logger live on `main`; the ESP32 bridge lives on the `esphome-bridge` branch.

When you add, change or test a feature, update its row in the same change. Keep notes short; details belong in the linked docs.

Marks:

- **yes**: built and tested on a ZK-502MT
- **built**: built, not yet tested on the amp
- **wanted**: asked for, not built yet
- **no**: not planned, with the reason in the notes
- **n/a**: doesn't apply to this side

## Connection

| Feature | PWA | Bridge | Notes |
|---|---|---|---|
| Find the amp | yes | yes | PWA: browser chooser, filtered by name. Bridge: by Bluetooth name, no setup |
| 5-step authentication | yes | yes | Same fixed key on every unit (DEVICE_ID_AND_FIRMWARE.md §6) |
| Reconnect by itself | yes | yes | PWA: on page load, if the browser allows it (README, Q & A). Bridge: always, with a back-off after a failed auth |
| Reconnect after a browser restart | yes | n/a | Waits for the amp's advertisement, then retries |
| Reconnect after a rename restart | yes | n/a | Also applies the on-connect profile. Bridge has no rename |
| Disconnect and stay disconnected | built | yes | Frees the single control connection for the other side or the vendor app. PWA: Settings, kept until Connect is pressed. Bridge: Disconnect button (turns Auto-connect off), kept across reboots |
| Connect on demand / auto-connect setting | yes | yes | Bridge: Connect button and Auto-connect switch; with it off, Connect holds the link until it drops |
| Show "not connected" instead of stale values | yes | yes | PWA hides the controls. Bridge: numbers, sensors, Source and EQ go unknown (Source and EQ: not yet tested on the amp), Mute shows off |
| Amp power relay and push button | n/a | yes | Bridge: GPIO4 relay, GPIO5 push button or touch module, disabled in Home Assistant by default. Relay off: no connecting, no BLE scanning. "Amp power after restart": last state, on or off |
| Quiet power-off | n/a | built | The amp pops loudly if it loses power on AUX. Bridge: switches to Bluetooth first and cuts the power 0.5 s after the amp reports it. Needs the connection |
| Forget the amp | n/a | yes | PWA: the browser's site settings do this |
| Tell when Bluetooth is off | yes | n/a | |

## Source and phone

| Feature | PWA | Bridge | Notes |
|---|---|---|---|
| Switch Bluetooth / AUX | yes | yes | Re-selecting the current source pauses playback, so it is never sent |
| Live source from the amp's push | yes | yes | `AA 02 21 n 55`, arrives 3-4 times per change |
| AUX priority | yes | yes | Switch only; the phone stays connected. PWA only while open, reacts to changes only. Bridge also acts on connect (the amp starts on Bluetooth after power-on), and a Bluetooth pick stays paused across reconnects |
| Last source after a power-on | no | built | The amp always starts on Bluetooth. Bridge: only if it switches the amp's power; AUX priority wins. PWA: a profile applied on connect can set the source |
| AUX priority timing settings | yes | no | PWA: logger, Timing section. Bridge: fixed at the PWA defaults (2 s gap, 2.5 s re-check, 6 per minute) |
| Disconnect phone audio | yes | yes | Opcode 06; only works while the amp is on Bluetooth |
| Option: disconnect Bluetooth device when switching to AUX | yes | no | Applies only to the user's own switch, never to AUX priority. Bridge: press Disconnect phone audio, or a Home Assistant automation |
| Phone audio connected (status) | yes | yes | The amp doesn't say which device |
| AUX cable plugged in (status) | yes | yes | SysInfo attribute 2, byte 0 bit 4 |

## Gain

| Feature | PWA | Bridge | Notes |
|---|---|---|---|
| Gain 0-40, stepped | yes | yes | Increases go one step at a time |
| Gain limit set by the user | yes | yes | Default 40; the ZK-502MT stops at 30. PWA: also never above the amp's reported maximum |
| Gain up / down buttons | no | yes | Bridge: one step per press, for the Home Assistant app on a phone |
| Mute / unmute | built | yes | Mute: gain to 0 in one write. Unmute: back to the old gain, never above the limit; bridge: steps of 1 without pauses. A new gain ends the mute |

## Equalizer

| Feature | PWA | Bridge | Notes |
|---|---|---|---|
| Presets by name | yes | yes | Normal, Rock, Pop, Classical, Jazz, Country, User |
| User curve, 10 bands, ±12 dB | yes | yes | Up to ±8 dB confirmed by reading it back (OPEN_QUESTIONS S6) |
| Notice when the amp refuses the EQ, and retry | yes | yes | After power-on the amp refuses presets until Bluetooth audio has played once; the User EQ (sliders) works |
| Skip an EQ that is already set | yes | yes | Bridge: same preset is not sent again |

## Amp settings

| Feature | PWA | Bridge | Notes |
|---|---|---|---|
| Beep volume, test beep | yes | yes | Bridge: a Beep button; volume 0 is off. The PWA also has on/off |
| Rename | yes | no | The amp restarts afterwards |
| Pairing code | logger only | wanted | The amp restarts afterwards. Bridge idea: keep phones from pairing while it holds AUX; a button opens pairing |
| Firmware and protocol version | logger only | yes | |

## Everything else

| Feature | PWA | Bridge | Notes |
|---|---|---|---|
| Nothing sent on connect unless set up | yes | yes | PWA: a profile set to auto-apply. Bridge: only a switch to AUX, for AUX priority (if on) or the last source after a power-on |
| Profiles (saved gain, EQ, source) | yes | n/a | Bridge: use Home Assistant scenes |
| Activity list | yes | n/a | Bridge: ESPHome log, Home Assistant logbook |
| Home Assistant | n/a | yes | |
| Control page | yes | yes | Bridge: only the "web" firmware |
| Protocol logger | yes | n/a | `logger.html` |
| Firmware updates of the amp | no | no | Out of scope on purpose |
