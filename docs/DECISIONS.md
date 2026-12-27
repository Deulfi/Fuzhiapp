# Decisions

Why things work the way they do. Newest last. Rules that were replaced later have been removed; they are in the git history.

## 2026-11-19 — Clean-room rules
Implement only from PROTOCOL.md and from what a real amp does. No decompiled vendor code or vendor assets in the repo. The `original app images/` folder holds vendor screenshots: keep it out of git (`.gitignore`).

## 2026-11-19 — Volume safety
- No gain or beep volume above the user's limit is ever sent; the guard blocks it. The app's limit is 40 until the user changes it. The logger has no default and blocks volume writes until a cap is set.
- Gain moves one step at a time (120 ms apart), so it never jumps up. Two drops are a single write: to 0 (mute), and from above the limit down to it, because the guard blocks every value in between.
- If the amp doesn't answer a gain write, the gain is read back before the next step. The amp may have taken it, and a step from the old value could jump up.
- Connecting changes nothing on the amp, unless the user picked a profile to apply on connect.

## 2026-11-19 — Spec trust
`[V]` items are used as-is. `[D]` and `[I]` items are logged in OPEN_QUESTIONS.md and only drive UI once confirmed on the device.

## 2026-11-19 — Platform: Web Bluetooth PWA
TypeScript, Vite, Vitest; hosted on GitHub Pages (HTTPS). Targets Android Chrome and desktop Chrome.
Accepted limits: no MTU request (writes chunked to 20 B), reconnect may need a chooser tap, link may drop in background, no widgets/tile. Protocol code is kept free of DOM/Web Bluetooth types so it can be ported.

## 2026-11-19 — Outgoing guard (src/protocol/safety.ts)
Every write passes `checkOutgoing`. It blocks:
- gain, beep volume and product volume (`AA 02 09 v 55`) above the cap, or with no cap set
- the OTA opcodes 0xE1–0xE8, except the plain reboot `0xE7 00`
- raw bytes that aren't complete frames or an auth message, so a frame can't be split past the guard

Everything else is sent without asking. The logger's preview says what a frame would change.

## 2026-11-19 — Logger on its own page
`logger.html` is a standalone debug page and stays in the app as a dev tool.

## 2026-11-19 — From the first device log
- The full 5-step handshake is mandatory (T4). Auth runs once per connection (T7).
- Writes use "without response": that's the only write type AE01 offers (T6).
- Logger exports stay out of git (they contain the Bluetooth address and a serial-like string).

## 2026-11-19 — From the second device log
- The device chooser filters by name prefix, because `AE00` isn't advertised (T1). "Show all devices" covers renamed amps. Prefixes are case-sensitive in Web Bluetooth, so both "wuzhi" and "Wuzhi" are in the list.
- The app shows what the ZK-502MT has: Bluetooth and AUX, no lights, no bass/treble (analog knobs), no DSP. The function list the amp reports can't decide this: the firmware is shared across Wuzhi models and lists Music on a board without USB/SD (C1).
- The app's gain is the amp's digital level (attr 1), separate from the analog knob.
- Commands from the amp that ask for a reply (flags `C0`) get a bare ack `[00][sn]` (D6).

## 2026-11-19 — Framing layer (src/protocol/codec.ts, client.ts, info.ts)
- `FrameReassembler` treats notifications as a byte stream: handles split frames, several frames per notification, garbage, and false starts (bad end byte, paramLen > 2048).
- `RcspClient` owns the sequence number and matches replies by (opcode, sn), with a 2 s timeout that starts once the write is done. Non-zero status = error.
- TargetInfo / SysInfo parsers keep unknown TLVs raw. Test fixtures use real captures with the address and ID string replaced.

## 2026-11-19 — From the write tests
- The amp accepts any volume and doesn't clamp, so the app does: to the user's limit or the amp's reported maximum (30 on the ZK-502MT), whichever is lower. The logger only applies the user's cap, because other models may go higher.
- Don't send "switch to BT" when already on BT: it drops the BT audio link.
- Live source state comes from the `0x21` push (D6), with GetSysInfo attr 6 as a fallback.

## 2026-11-19 — From the EQ test
- The EQ uses the standard attribute (attr 4): a preset is a mode, the user curve is mode 6 + 10 signed gains. The range is ±12 dB like in the vendor app; ±8 dB is confirmed on the amp (S6).
- Live sync uses the pushes `0x21` (source) and opcode `0x09` (EQ, AUX cable), plus a GetSysInfo on connect.
- The AUX button is disabled when no AUX cable is detected (attr 2 bit 4), because the amp ignores the switch then.

## 2026-11-19 — From the vendor-app comparison
- Volume is called **Gain**, and the EQ presets have the same names as in the vendor app.
- No "Multimedia" screen: local-file playback is just the phone's own BT audio, which any music player does better; white noise and USB drive are out of scope.

## 2026-11-19 — Spec §12 (device settings)
- Beep volume gets the same cap as the gain (it uses the same 0–30 scale). Turning the beep off always works: a stored volume above the cap is lowered to the cap.
- The logger never prints the pairing code in decoded lines.
- Pairing code (A2), standby (A5) and reboot (A8) are only in the logger. Standby leaves the amp half-asleep and reboot does nothing on the ZK-502MT.

## 2026-11-19 — EQ lock after power-on (E1)
The app treats an EQ write answered with a different mode as refused and tells the user to play something over Bluetooth once. A refused write is not stored on the amp, so the app sends it again when a phone connects, when the source changes, or on "Try again". Picking another EQ replaces the refused one. It does not retry in a loop.

## 2026-11-19 — Rename
A rename restarts the amp. The app shows "Amp restarting…", reconnects by itself for up to 45 s and applies the on-connect profile, then reminds the user to pair again under the new name.

## 2026-11-20 — First app version (index.html, src/app/)
- State comes only from what the amp reports (src/app/state.ts, tested with captured frames).
- Changes that are already in effect are not sent (same source, EQ or gain). Re-selecting AUX while on AUX pauses playback.
- Bluetooth audio status is polled from target info every 5 s, because the amp doesn't push it.
- Profiles stay in this browser.
- Reconnect without the chooser via `navigator.bluetooth.getDevices()` where the browser supports it. The app and the logger share the last device id.
- PWA: manifest, SVG icon, network-first service worker (production build only).

## 2026-11-20 — Disconnecting the phone
- Opcode 0x06 only works while the amp is on Bluetooth; with a cable in, the amp then moves to AUX itself. From AUX or idle, the app switches to Bluetooth first. If the amp doesn't reach AUX within 2.5 s, the app switches directly.
- AUX priority waits while this runs, because it passes through Bluetooth on purpose.

## 2026-11-20 — AUX priority
- Off by default. While the app is connected, it switches back to AUX (`0E FF 03`) when the amp moves to Bluetooth or idle, or when a cable is plugged in. Only with a cable in.
- It only switches the source; the phone stays connected. "Disconnect the phone when switching to AUX" applies only to the user's own switch.
- A connecting phone pulls the amp back a moment later, so every switch is followed by a re-check after 2.5 s. At most one switch per 2 s and 6 per minute; after the 6th it goes on once the first is a minute old.
- Picking Bluetooth in the app pauses it until AUX is picked again.

## 2026-11-21 — Device identity and privacy
- The logger's "Device identity" section copies every GetTargetInfo TLV and the model query as one report. Read-only.
- Private by default: that report and the logger's Copy/Download replace the Bluetooth address, the serial-like part of the ID string and pairing-code digits with `xx`, unless a box is ticked. Captured logs stay out of git (`rcsp-log-*.txt`).
- The chip is only called "likely" an AC6925A (from the board marking), and the SDK type a hint. The app shows neither.
- No OTA and no links to vendor firmware files.

## 2026-11-21 — SDK extras
- The logger's "SDK probes" are the read-only commands from SDK_EXTRAS.md §2.
- Not adopted from SDK_EXTRAS.md §1: switching to AUX on every connect. Connecting should change nothing.

## 2026-12-03 — Bridge: AUX priority on connect, first firmware release
- The bridge's AUX priority also acts on connect (opt-in, only with a cable in). Found with the power relay: the amp powers up on Bluetooth with the cable in and nothing changes afterwards, so a change-only rule never switched back. The PWA keeps the change-only rule.
- On the bridge, picking Bluetooth pauses AUX priority across reconnects; unplugging the cable, picking AUX, toggling AUX priority or switching the amp power off resumes it.
- Bridge power relay: "Amp power after restart" select (last state, on, off); the power button also supports touch modules (pin high while touched).
- First bridge firmware release: esphome-v0.1.0. `main` and `esphome-bridge` stay separate branches, never merged.

## 2026-12-25 — Bridge: quiet power-off, last source, Beep button
- The amp pops loudly if it loses power on AUX, not on Bluetooth (found by ear). "Amp power" now switches to Bluetooth first and opens the relay 0.5 s after the amp reports Bluetooth. With the power cut at that first report it still popped, 0.5 s later it was quiet (each heard once, with a PC connected over Bluetooth audio).
- That runs on every power-off, with or without a cable. Only if the amp is on Bluetooth already is nothing sent: the command would just drop the phone's audio.
- A power-off never hangs: without a connection the relay opens at once, and if the amp doesn't report Bluetooth, after 2.5 s.
- The bridge stores the last source and goes back to it after a power-on. The Bluetooth that the amp starts on and the switch before a power-off don't count. Only within 2 minutes of the power-on: a later Connect must not change what the amp plays.
- AUX priority wins over the last source. They only disagree if Bluetooth was used last; if the last source won there, AUX priority would never act on a power-on.
- Source and EQ go "unknown" instead of offering "Idle" and "Not connected", which could be picked but did nothing.
- Beep is a button, not a switch: it is there to hear the set volume. It always sends "on", so volume 0 is the way to turn the beep off.

## 2026-12-26 — Bridge: standby before a power-off, no last source, no blips
Replaces the quiet power-off and the last source of 2026-12-25.
- With a phone or PC connected, the amp plays its connection sound at every switch to Bluetooth. The bridge switched to Bluetooth before a power-off and cut the power in the middle of that sound, so it popped. Disconnecting the phone first took up to 4 s and didn't help either.
- Off now sends standby (`AA 01 04 55`, A5) and opens the relay 0.6 s after the amp's answer, without an answer after 2 s. No switch, no sound. Tried on the amp from a PC, from AUX and from Bluetooth with the PC connected. No pop any more (heard by the user, 2026-12-27).
- Only a power cut ends standby, and it has to be long enough: after 1.1 s without power the amp confirmed source commands but ignored them, after 2 s it started normally. So the relay stays open for at least 5 s.
- The bridge no longer restores the last source. It switched the amp to AUX with AUX priority off: after a disconnect the amp moves to AUX by itself, and that counted as the last source. AUX priority is the setting for this.
- A source that the bridge switches to is shown at once, until the amp reports it or 2.5 s are over. Before, Home Assistant showed Bluetooth for a moment at every power-on with AUX priority on, and the old source for a moment after every pick.
- Without a connection the last values stay only while the amp is off and for 30 s after a power-on or a lost connection; the real ones take about 10 s. Then, and at once after Disconnect, they are unknown. Kept for longer, they looked as if a change had worked.
- Connect turns Auto-connect back on. Before, it held only one session: after Disconnect and Connect the bridge looked normal, but stayed without a connection after the next power-on. The web app's Disconnect also lasts only until Connect.
- Zigbee: Source, AUX cable and Bluetooth audio are numbers on the board. ESPHome's switches and binary sensors can't be unknown over Zigbee, and a switch doesn't send a state it already has, so a pick that the amp didn't take stayed on display.

## 2026-12-27 — Web app: the phone stays connected when switching to AUX
- "Disconnect Bluetooth device when switching to AUX" is now off by default. With it on, Bluetooth plays only once the device has reconnected: 0.6 to 6.4 s in 20 of 21 tries with a Windows PC, once not within 30 s. With it off, the PC stayed connected and all 17 switches took 0.1 s.
- A browser that has saved settings before keeps the old value, because the app can't tell a choice from the old default.
- A switch to AUX that still waits for the amp gives way when the user picks a source again. Before, it could switch to AUX up to 2.5 s after the user had gone back to Bluetooth.

## 2026-12-27 — Bridge: C6 updates over Zigbee, no Wi-Fi
- Wi-Fi for updates needed the user's Wi-Fi password in the firmware, so it only worked for own builds. ESPHome's Zigbee can't receive updates (2026.12.2). The component `zigbee_ota` adds that with the update client that the Zigbee library already has. It can go once ESPHome does this itself.
- That library (2.0.5) has three gaps, which the component covers. After a stop from Zigbee2MQTT it reports nothing and refuses every further update until a restart: the component gives up after 30 s without a block. It reports success even after a failed check: the component reports the failure itself first. And if the confirmation of a request gets lost, it asks again, gets the same block twice and takes the second one for the next block: the first three updates from GitHub stopped there. Since 0.2.2 the component drops the second one.
- Blocks have 50 bytes, Zigbee2MQTT's default; 64 are too long for one Zigbee message and didn't arrive. The 1.17 MB took 97 minutes with Zigbee2MQTT's default pause, 49 to 55 with the shortest one and the amp connected, and 43 with the shortest one and Bluetooth off. A lost block costs 5 s, then the update goes on.
- Since 0.2.3 Bluetooth is off during an update (user: the knobs and the app still work). It takes radio time from Zigbee: in the same run, 2 % of an update took 40 s without the connection to the amp and 51 s with it. If the update fails, Bluetooth comes back at once. If the amp is switched on during the update, the bridge connects to it as usual.
- The speed also differs from one start of the board to the next: 40 or 51 s without Bluetooth, 50 to 70 s with it. One evening 7 % of the blocks got lost for 15 minutes, which would have made an update of over 3 hours; a restart of the board ended that. Why isn't known.
- After an update Zigbee2MQTT interviews the board again and ignores what it sends in those 10 s. After the update to 0.2.2 Home Assistant kept showing the amp as disconnected. Since 0.2.3 the board sends all values again a minute after it has joined the network.
- Tried on the board: a wrong file, a damaged file, a stopped update, a restart in the middle, a slow download and a version that never starts. After that one the board was back on the old version after 9 s; Zigbee2MQTT showed the new number as installed until it looked again.
- Zigbee2MQTT looks for a new version only when the board asks, and at most once a day. So the board asks a minute after its start and then every 12 hours. A scheduled update starts then too.
- Each release contains the update file and a list with its version, checksum and address for Zigbee2MQTT's "OTA index override file name".
- The board installs every intact update file for it, without a signature: whoever is in the Zigbee network could send one. Signing would need a secret key in the public build.

## 2026-12-27 — Bridge: a restart of the board leaves the amp alone
- An update of the bridge cut the amp's power, and with "Amp power after restart" set to Off it stayed off. There is no reason for that (user): the bridge only has to let go of the amp for a moment.
- The relay pin now keeps its level while the board restarts by itself (`hold_state`, from ESPHome 2026.11). The relay's state is in RTC memory: a restart keeps it, a power cut clears it. So after a power cut the relay still starts off, and "Amp power after restart" counts only then.
- The bridge disconnects from the amp right before the restart and is back after about 10 s. For updates it does that at the start: always over Wi-Fi, over Zigbee since 0.2.3.
- A pause of AUX priority survives the restart. Without that, an amp playing over Bluetooth would move to AUX.
- If the amp is being turned off at that moment, the relay opens before the restart: the amp is in standby then, and only a power cut ends that.
- Tried on the C6 with the amp on AUX and on Bluetooth: volume and source were the same after every restart. The exception is a new version that never starts: the chip then resets itself completely and lets go of the relay for about 0.7 s. The amp got through that twice and started fresh twice.
- "Amp power after restart" was tried with restarts that counted as power cuts. Not tried: a real power cut, and the C3, which has the same change and builds.
- "Amp power" and "Amp connected" are now sent after every restart of the C6. Before, Home Assistant kept showing the old state when the amp stayed off.
