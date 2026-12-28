# Decisions

Rules that hold today, by topic, with the reason and the date. Replaced decisions are in the git history.

## Safety and project rules

- **Clean room (2026-11-19).** Code is written only from PROTOCOL.md and from what a real amp does. No decompiled vendor code and no vendor assets in the repo; the vendor screenshots in `original app images/` stay out of git.
- **Test before relying (2026-11-19).** [V] claims are used as they are. [D] and [I] claims only drive the UI once they are confirmed on an amp.
- **Volume limit (2026-11-19).** No gain, product volume or beep volume above the user's limit is ever sent. The app's limit is 40 until the user changes it; the logger has no default and blocks volume writes until a limit is set. The beep uses the same 0–30 scale, so it has the same limit.
- **The app limits the volume itself (2026-11-19).** The amp accepts any value, so the app stops at the user's limit or at the amp's reported maximum, whichever is lower. The logger only applies the user's limit, because other models may go higher.
- **Gain moves in single steps, 120 ms apart (2026-11-19).** So it never jumps up. Only two drops are a single write: to 0 (mute), and from above the limit down to it, because the guard blocks every value in between.
- **An unanswered gain write is read back (2026-11-19).** The amp may have taken it, and a step from the old value could jump up.
- **Every write passes `checkOutgoing` (2026-11-19).** It blocks volumes above the limit, the OTA opcodes `0xE1`–`0xE8` except the plain reboot `0xE7 00`, and raw bytes that are neither complete frames nor an authentication message, so a frame can't be split past it. Everything else is sent without asking; the logger's preview says what a frame would change.
- **Connecting changes nothing on the amp (2026-11-19).** The exceptions are opt-in: a profile to apply on connect in the web app, and AUX priority on the bridge.
- **No firmware updates for the amp, no links to vendor firmware (2026-11-21).** No firmware for this model is known, and a wrong file can brick it.
- **Private values are redacted by default (2026-11-21).** The device report and the logger's Copy and Download replace the Bluetooth address, the serial-like part of the ID string and the pairing-code digits with `xx`, unless a box is ticked. Decoded log lines never show the pairing code. Exported logs stay out of git (`rcsp-log-*.txt`), and test fixtures have the address and ID string replaced.
- **The chip is only called "likely" an AC6925A (2026-11-21).** The ID rests on the board marking, and the SDK type is only a hint. The app shows neither.

## Web app

### Platform and connection

- **Web Bluetooth PWA (2026-11-19).** TypeScript, Vite and Vitest, hosted on GitHub Pages (HTTPS). It targets Android Chrome and desktop Chrome. Accepted limits: no MTU request (writes are split into 20 bytes), a reconnect may need a tap in the chooser, the link may drop in the background, and there are no widgets or tiles.
- **Protocol code is free of DOM and Web Bluetooth types (2026-11-19).** So it can be ported.
- **The chooser filters by name (2026-11-19).** The amp doesn't advertise its service. Name prefixes are case-sensitive in Web Bluetooth, so "wuzhi" and "Wuzhi" are both in the list; "Show all devices" covers renamed amps.
- **Reconnect without the chooser where the browser supports it (2026-11-20).** The app and the logger share the last device id.
- **The app checks `getAvailability()` first (2026-11-20).** Otherwise it can't tell Bluetooth being off from a cancelled chooser.
- **It is a PWA with a manifest, an SVG icon and a network-first service worker (2026-11-20).** The service worker is only in the production build.
- **After a rename the app reconnects by itself (2026-11-19).** The amp restarts, so the app shows "Amp restarting…", tries for up to 45 s, applies the on-connect profile and reminds the user to pair again under the new name.

### Framing

- **Notifications are a byte stream (2026-11-19).** `FrameReassembler` handles split frames, several frames per notification, garbage and false starts (bad end byte, `paramLen` > 2048).
- **`RcspClient` owns the sequence number (2026-11-19).** It matches replies by (opcode, sn). The 2 s timeout starts once the write is done, and a non-zero status is an error.
- **The target-info and SysInfo parsers keep unknown TLVs raw (2026-11-19).**
- **Commands from the amp that ask for a reply get a bare ack `[00][sn]` (2026-11-19).**

### Controls and state

- **State comes only from what the amp reports (2026-11-20).** The source comes from the `0x21` push, with SysInfo attr 6 as a fallback; EQ and AUX cable from the `0x09` push; everything once from GetSysInfo on connect.
- **Changes already in effect are not sent (2026-11-20).** Selecting the current source again pauses playback or drops the Bluetooth audio.
- **The phone's connection is polled every 5 s (2026-11-20).** The amp doesn't push it.
- **The app shows what the ZK-502MT has (2026-11-19).** Bluetooth and AUX, no lights, bass/treble or DSP. The function list from the amp can't decide this, because it also names Music.
- **The AUX button is disabled without a cable (2026-11-19).** The amp ignores the switch then.
- **The EQ uses the standard attribute 4 (2026-11-19).** A preset is a mode, the user curve is mode 6 with ten signed gains. The range is ±12 dB as in the vendor app, although only ±8 dB is confirmed (S6).
- **A refused EQ is sent again, but not in a loop (2026-11-19).** An answer with a different mode means refused, and the app tells the user to play something over Bluetooth once. It tries again when a phone connects, when the source changes, or on "Try again"; picking another EQ replaces the refused one.
- **Volume is called Gain, and the EQ presets have the vendor app's names (2026-11-19).** It is the amp's digital level, separate from the volume knob.
- **Turning the beep off always works (2026-11-19).** If the stored volume is above the limit, it is lowered to the limit.
- **No "Multimedia" screen (2026-11-19).** Local files are just the phone's own Bluetooth audio, which any music player does better. White noise and USB drives are out of scope.
- **Profiles stay in the browser (2026-11-20).**

### Phone and AUX priority

- **"Disconnect Bluetooth device when switching to AUX" is off by default (2026-12-27).** With it on, Bluetooth plays only once the device has reconnected, which takes seconds. A browser with saved settings keeps its old value, because the app can't tell a choice from the old default.
- **Disconnecting the phone goes through Bluetooth (2026-11-20).** The command only works there, so from AUX or idle the app switches to Bluetooth first. If the amp isn't on AUX 2.5 s later, the app switches it. AUX priority waits meanwhile.
- **A waiting switch to AUX gives way when the user picks a source again (2026-12-27).** Before, it could switch to AUX up to 2.5 s after the user had gone back to Bluetooth.
- **AUX priority is off by default and reacts only to changes (2026-11-20).** With a cable in, it switches back to AUX when the amp moves to Bluetooth or idle, or when a cable is plugged in. It doesn't switch on connect, because connecting should change nothing.
- **AUX priority only switches the source (2026-11-20).** The phone stays connected; disconnecting it applies only to the user's own switch.
- **AUX priority checks again after 2.5 s and is rate-limited (2026-11-20).** A connecting phone pulls the amp back a moment later. At most one switch per 2 s and 6 per minute; after the 6th it goes on once the first is a minute old.
- **Picking Bluetooth pauses AUX priority until AUX is picked again (2026-11-20).**

### Logger

- **`logger.html` is a page of its own and stays in the app (2026-11-19).** It is a debugging tool.
- **Pairing code, standby and reboot are only in the logger (2026-11-19).** Standby leaves the amp half-asleep, and reboot does nothing on the ZK-502MT.
- **"Device identity" and "SDK probes" only read (2026-11-21).** The first copies every target-info field and the model query as one report; the second sends the commands of PROTOCOL.md §9.1.

## Bridge

- **AUX priority also acts on connect (2026-12-03).** It is opt-in and needs a cable. The amp powers up on Bluetooth with the cable in and nothing changes afterwards, so a rule that only reacts to changes never switched back.
- **Picking Bluetooth pauses AUX priority across reconnects (2026-12-03).** Unplugging the cable, picking AUX, toggling AUX priority or switching the amp off resumes it. The pause also survives a restart of the board (2026-12-27); otherwise an amp playing over Bluetooth would move to AUX.
- **The last source is not restored (2026-12-26).** After a disconnect the amp moves to AUX by itself, and that counted as the last source, so the bridge switched to AUX with AUX priority off. AUX priority is the setting for this.
- **Power-off goes through standby (2026-12-26).** The amp pops if it loses power while it runs. The bridge sends `AA 01 04 55` and opens the relay 0.6 s after the answer, or after 2 s without one.
- **The relay stays open for at least 5 s (2026-12-26).** Only a long enough power cut ends standby: 1.1 s was too short, 2 s was enough.
- **"Amp power after restart" has last state, on and off (2026-12-03).** It counts only after a power cut (2026-12-27).
- **The power button also supports touch modules (2026-12-03).** Their pin is high while touched.
- **A restart of the board leaves the amp alone (2026-12-27).** An update used to cut the amp's power, and with "Amp power after restart" set to Off it stayed off. Now the relay pin keeps its level (`hold_state`, from ESPHome 2026.11) and the relay's state is in RTC memory, which a restart keeps and a power cut clears.
- **The bridge disconnects right before a restart (2026-12-27).** It is back after about 10 s. For updates it disconnects at the start: always over Wi-Fi, over Zigbee since 0.2.3.
- **If the amp is being turned off at a restart, the relay opens first (2026-12-27).** The amp is in standby then, and only a power cut ends that.
- **Unknown instead of a wrong value (2026-12-25, 2026-12-26).** Source and EQ go "unknown" instead of offering "Idle" and "Not connected", which could be picked but did nothing. Without a connection the last values stay only while the amp is off and for 30 s after a power-on or a lost connection, because the real ones take about 10 s; then, and at once after Disconnect, they are unknown.
- **A source the bridge switches to is shown at once (2026-12-26).** It holds until the amp reports it or 2.5 s are over. Before, Home Assistant showed the old source for a moment after every pick.
- **Connect turns Auto-connect back on (2026-12-26).** Before, it held for one session only, and after Disconnect and Connect the bridge stayed without a connection after the next power-on. The web app's Disconnect also lasts only until Connect.
- **Beep is a button, not a switch (2026-12-25).** It is there to hear the set volume. It always sends "on", so volume 0 turns the beep off.

Restarts were tried on the C6 with the amp on AUX and on Bluetooth: volume and source were the same every time. A new version that never starts is the exception. The chip then resets completely and lets go of the relay for about 0.7 s; the amp got through that twice and started fresh twice.

## Zigbee: values and updates

- **Source, AUX cable and Bluetooth audio are numbers on the board (2026-12-26).** ESPHome's switches and binary sensors can't be unknown over Zigbee. A switch also doesn't send a state it already has, so a pick that the amp didn't take stayed on display.
- **"Amp power" and "Amp connected" are sent after every restart of the C6 (2026-12-27).** Before, Home Assistant kept showing the old state when the amp stayed off.
- **The C6 updates over Zigbee, not Wi-Fi (2026-12-27).** Wi-Fi needs the user's password in the firmware, so it only worked for own builds. ESPHome's Zigbee can't receive updates (2026.12.2); the component `zigbee_ota` adds that with the update client the Zigbee library already has, and can go once ESPHome does it itself.
- **`zigbee_ota` covers three gaps of that library (2.0.5) (2026-12-27).**
  - After a stop from Zigbee2MQTT the library reports nothing and refuses every further update until a restart. The component gives up after 30 s without a block.
  - It reports success even after a failed check. The component reports the failure itself first.
  - If the confirmation of a request gets lost, it gets the same block twice and takes the second one for the next block. The first three updates from GitHub stopped on this. Since 0.2.2 the component drops the second one.
- **Blocks have 50 bytes (2026-12-27).** That is Zigbee2MQTT's default; 64 are too long for one Zigbee message and didn't arrive. A lost block costs 5 s, then the update goes on.
- **Bluetooth is off during an update since 0.2.3 (2026-12-27).** It takes radio time from Zigbee, and the knobs and the app still work. If the update fails, Bluetooth comes back at once; if the amp is switched on meanwhile, the bridge connects to it as usual.
- **The board sends all values again a minute after it has joined the network, since 0.2.3 (2026-12-27).** After an update Zigbee2MQTT interviews the board and ignores what it sends in those 10 s, so Home Assistant kept showing the amp as disconnected after the update to 0.2.2.
- **The board asks for a new version a minute after its start and then every 12 hours (2026-12-27).** Zigbee2MQTT only looks when the board asks, and at most once a day. A scheduled update starts then too.
- **Each release contains the update file and a list for Zigbee2MQTT's "OTA index override file name" (2026-12-27).** The list has the version, checksum and address.
- **Update files are not signed (2026-12-27).** Signing would need a secret key in the public build. The board installs every intact update file made for it, so anyone in the Zigbee network could send one.

Measured update times for the 1.17 MB file:

| Zigbee2MQTT's pause between blocks | Bluetooth | Time |
|---|---|---|
| default | amp connected | 97 min |
| shortest | amp connected | 49–55 min |
| shortest | off | 43 min |

In one run, 2 % of an update took 40 s without the connection to the amp and 51 s with it.

Tried on the board: a wrong file, a damaged file, a stopped update, a restart in the middle, a slow download and a version that never starts. After the last one the board was back on the old version after 9 s; Zigbee2MQTT showed the new number as installed until it looked again.
