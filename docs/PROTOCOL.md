# Wuzhi ZK-502MT: Bluetooth protocol

How to talk to the amp over Bluetooth, and how a real ZK-502MT behaves. The source is a static analysis of the Android app *Wuzhi Audio* v1.0.46 (`com.wuzhigoogle.audio`), checked and corrected with tests on an amp. Chip, board and firmware files are in [HARDWARE.md](HARDWARE.md).

Each claim says where it comes from. A tag in a heading covers the whole section, except where the text says otherwise.

| Tag | Meaning |
|---|---|
| **[V]** | verified: reproduced by running the vendor's native code and matching its output |
| **[D]** | read directly from the decompiled app or its SDK |
| **[I]** | inferred, not seen in code; a hypothesis |
| tested | confirmed on a ZK-502MT, mostly in November and December 2026 with Windows and desktop Chrome |

This document states interoperability facts: UUIDs, byte layouts, opcodes and behaviour. It contains no vendor code. The scripts in [reference/](reference/) are original implementations. Bluetooth addresses and serial-like strings are redacted, because this file is public.

## 1. What the device speaks

The Bluetooth module is a Jieli (JL) AC69xx chip. The app talks Jieli's RCSP protocol to it over BLE [D, tested]. Wuzhi added its own commands for the device settings and the DSP/EQ screens, all inside one opcode (sections 7 and 12). Almost everything else is stock Jieli.

The vendor app is Jieli's demo app (`com.jieli.audio`) with a new name and about 600 Wuzhi UI classes. It is not obfuscated and has no packer.

The firmware decides which commands work, not the chip. The SDK defines more commands than any one product implements. On another model, try the read-only commands first.

## 2. Transport (BLE GATT) [D]

| Item | Value |
|---|---|
| Service | `0000AE00-0000-1000-8000-00805F9B34FB` |
| Write characteristic (host → device) | `0000AE01-…` |
| Notify characteristic (device → host) | `0000AE02-…` |
| MTU | the app requests ATT MTU = payload + 3; payload bounds 20…514 |
| Writes | split into MTU-sized chunks, sent one after another, each waited on (up to 8 s), retried up to 3 times |
| Receive | notifications are joined and split again at frame boundaries; a frame may span several notifications |

Classic Bluetooth carries only audio (A2DP). The app also has an SPP path (`00001101`, custom `0000FE01`) as a fallback for other products. This amp probably doesn't use it [I].

### 2.1 The ZK-502MT (tested)

- It advertises as `Wuzhiapp APP`. The audio device is `Wuzhiapp`. `AE00` is not in the advertising data, so a service filter finds nothing. Look for the name, and offer all devices as a fallback, because the amp can be renamed.
- It advertises about every 250 ms.
- It takes one BLE control connection at a time. While a device holds it, the amp doesn't appear in the Bluetooth choosers of other devices.
- BLE bonding is not needed on Windows. The control link never needs the pairing code.
- `AE01` only supports write without response.
- A frame may be split over several 20-byte writes: 22-byte EQ frames in two chunks were accepted and applied.
- On Windows an 82-byte reply came in one notification, with the MTU negotiated by the OS. Android may split it, so reassembly is still needed.
- The amp doesn't drop an idle link: it was still up after more than 4 minutes (Windows).

### 2.2 Web Bluetooth (tested)

- Reconnecting without the chooser (`getDevices()`) needs `chrome://flags/#enable-web-bluetooth-new-permissions-backend` in desktop Chrome. It worked in Android Chrome (2026-11-20).
- After a browser restart, `gatt.connect()` fails with "Bluetooth Device is no longer in range" until the browser has seen an advertisement. Waiting for one with `watchAdvertisements()` and trying again works.
- Reconnecting right after a disconnect can fail with "GATT Server is disconnected". A retry after 800 ms works.
- Brave (desktop and Android) has Web Bluetooth off by default. Enable `brave://flags/#brave-web-bluetooth-api`. After a restart it behaves like Chrome.
- Android browsers need the "Nearby devices" permission to list the amp.
- With Bluetooth switched off, the "adapter not available" error has the same name as a cancelled chooser. `getAvailability()` tells the two apart.
- Connecting took 0.6–1.4 s after a pick in the chooser and 4.6–7.3 s without it (Windows, Chromium 134, 2026-12-26). The browser first has to hear the amp (0.7–8.2 s in 14 tries), then connecting takes up to 2.8 s. Windows listens only part of the time, and a page can't change that. The chooser takes as long to list the amp, but that wait comes before the pick.

## 3. Frame format [D]

```
FE DC BA | flags | opcode | paramLen (2 bytes, big-endian) | params … | EF
```

- `flags`: bit 7 is 1 for a command or notification from the initiator and 0 for a response. Bit 6 is 1 if the sender expects a response. All commands the app sends have both bits set: `flags = 0xC0`.
- `paramLen` counts everything between itself and `EF`.
- Params of a command: `sn` (1 byte sequence number, one more per command, wraps 255→0), then the payload.
- Params of a response: `status` (1 byte, 0 = OK), `sn` (echo), then the payload.
- Multi-byte integers are big-endian.
- To receive, find `FE DC BA`, read the length and expect `EF` at the end. Discard anything else.
- Match replies to commands by `(opcode, sn)`. The app waits 2 s for a reply.

Examples, generated by `reference/frames_demo.py`:

| Command | Frame |
|---|---|
| GetTargetInfo (all) | `fe dc ba c0 03 00 06 01 ff ff ff ff 00 ef` |
| GetSysInfo public, volume | `fe dc ba c0 07 00 06 02 ff 00 00 00 02 ef` |
| SetSysInfo volume = 20 | `fe dc ba c0 08 00 05 03 ff 02 01 14 ef` |
| Function: switch to AUX | `fe dc ba c0 0e 00 03 04 ff 03 ef` |
| DSP custom: query | `fe dc ba c0 ff 00 05 06 aa 01 1f 55 ef` |

## 4. Authentication handshake (mandatory) [V]

Both sides authenticate on the same characteristics before any RCSP frame. These messages are raw: no `FE DC BA` around them. The cipher is the Bluetooth legacy-pairing function E1 (SAFER+), a published standard algorithm.

Constants (from `libjl_bluetooth.so`):

- 16-byte link key: `06 77 5F 87 91 8D D4 23 00 5D F1 D8 CF 0C 14 2B`
- 6-byte fixed "address" input: `11 22 33 33 22 11`

The app can override the key with `setLinkKey` (16 bytes), but nothing in the Wuzhi code of v1.0.46 does [D]. The key and the `pass` message are the same in every firmware file the vendor serves, so they are not per device.

`response = 0x01 || E1(key, challenge[16], address[6])`, with E1's full 16-byte output. Do not truncate it. `reference/jl_auth.py` implements this and is checked against the vendor binary on these vectors:

| Challenge (16 B) | E1 output (16 B) |
|---|---|
| `00112233445566778899aabbccddeeff` | `26a69c072324c5e660c28ff912dcd857` |
| `00000000000000000000000000000000` | `9e43df377b3a46ce751634667e215de5` |
| `0102030405060708090a0b0c0d0e0f10` | `655d48686e418cf71f25fbc5cbeffa77` |

Message flow. A challenge is `00` + 16 random bytes; the SDK uses `rand()`.

1. Host → device: `00 || R_host` (17 B).
2. Device → host: `01 || E1(key, R_host, addr)` (17 B). The host checks it against its own result. [D]
3. Host → device: `02 70 61 73 73` ("pass" after a `02`): the device is accepted.
4. Device → host: `00 || R_dev` (17 B). The host replies `01 || E1(key, R_dev, addr)`.
5. Device → host: `02 70 61 73 73`: authenticated. [D]

Each step has a 2 s timeout, with up to 3 attempts overall. Normal frames follow only after step 5.

On the ZK-502MT (tested):

- Steps 4–5 are required. Without them the amp sent its challenge and then ignored GetTargetInfo, GetSysInfo and `0x1F`.
- Authenticate once per connection. The amp doesn't answer a second challenge; commands keep working.

## 5. Connection sequence

1. Connect GATT, discover services, enable notifications on `AE02` (CCCD write), request the MTU.
2. Run the handshake (section 4).
3. Send GetTargetInfo: opcode `0x03`, payload `FF FF FF FF 00` (mask −1 = everything, platform `00`). [D]
4. Optional: `SettingsMtu`, opcode `0xD1`, payload = MTU as 2 bytes BE. [D] The ZK-502MT doesn't need it (tested).
5. Query the state with GetSysInfo (6.2).

### GetTargetInfo response [D]

The payload is a list of TLVs `[len][type][data(len-1)]`. The last column is what a ZK-502MT sent (tested).

| Type | Meaning | Data | ZK-502MT |
|---|---|---|---|
| 0 | protocol version | `[hi nibble].[lo nibble]` | `21` = 2.1 |
| 1 | power-up info | `[battery][volume][max volume][flags]`. The app reads only bit 0 of the flags: volume sync supported | `32 14 1e 00`: "battery" 50 (same as SysInfo attr 0), volume 20, max 30. See below for the flags |
| 2 | EDR address | 6 bytes + profile + status | the amp's own address (byte order not checked), profile `2d`, status `00` or `01`, see below |
| 3 | platform | the SDK parses it like type 13 | `01` + 16 ASCII characters: an ID string that starts with "WZ001"; the rest looks like a serial number (redacted) |
| 4 | function info | `BE32` bit mask (bit *n* = function *n*, see 6.1) + current function | `00 00 00 0b` = Bluetooth, Music, AUX; then `00` on Bluetooth, `03` on AUX |
| 5 | firmware info | version code + version name | `00 00`: no version. The model query has it ([HARDWARE.md §6.2](HARDWARE.md#62-model-query-tested)) |
| 6 | SDK type | 1 byte, table in [HARDWARE.md §6.1](HARDWARE.md#61-sdk-type-target-info-type-6-d) | `00` = AC692x |
| 7 | bootloader version | a string like "V1.2", or 2 bytes | 2 bytes that change between connections: `fe 9f`, `ff 97`, `ff 93`, `ee 93`. Not a usable version |
| 8 | OTA backup flags | `[doubleBackup][needBootLoader][singleBackupOtaWay]` | `00` |
| 9 | upgrade flags | `[mandatoryUpgrade][requestOta][expandMode]` | `00` |
| 10 | VID / PID | 2 B + 2 B. Jieli's vendor ID is `0x05D6` | `00 00 00 00` |
| 11 | auth key | string | empty |
| 12 | project code | string | empty (`01 0c`) |
| 13 | MTU | 2 B max receive MTU, 2 B max communication MTU | not sent |
| 14 | allow-connect flag | | not sent |
| 16 | device name | UTF-8 | not sent |
| 17 | BLE-only flag | `[flag][6-byte BLE addr]` | not sent |
| 19 | supported functions | layout not decoded | not sent |
| 31 | custom version string | | not sent |

- Type 1, flags: the byte changes between connections (seen: `00`, `20`, `34`, `49`, `6b`, `74`, `75`, `ee`), so it means nothing on this amp.
- Type 2, status: `01` while a phone or computer is connected for audio. It is also `01` after a switch to Bluetooth, while the amp still looks for the last device. Nothing else in this reply or in GetSysInfo tells the two apart. The amp doesn't push a change while on AUX, so the status has to be polled. No command returns the name of the connected device [D].
- Type 4, mask: it can't be trusted. The amp reports Music although the board has no USB or SD; the firmware is shared across Wuzhi models. Decide what to show by product.

## 6. Standard Jieli commands [D]

| Opcode | Command |
|---|---|
| `0x01` | Data |
| `0x03` | GetTargetInfo (section 5) |
| `0x06` | DisconnectClassicBluetooth (8.3) |
| `0x07` | GetSysInfo (6.2) |
| `0x08` | SetSysInfo (6.3) |
| `0x0E` | Function (6.5) |
| `0xD0` | NotifyAppInfo |
| `0xD1` | SettingsMtu (section 5) |
| `0xFF` | Custom: Wuzhi commands (sections 7 and 12) |

All of these expect a response. The SDK and the app also have file browsing and transfer (`0x16`–`0x24`), OTA (`0xE1`–`0xE8`), TWS (`0xC0`–`0xC4`), speech, search-device (`0x19`) and RTC expand (`0x25`). They are not covered here.

### 6.1 Functions

| Function byte | Meaning |
|---|---|
| `0` | Bluetooth |
| `1` | Music (USB/SD) |
| `2` | RTC / alarm |
| `3` | Line-in / AUX |
| `4` | FM |
| `5` | Light |
| `6` | FM transmit |
| `7` | EQ |
| `0x16` | low power; a constant in the SDK, meaning unknown |
| `0xFF` | public: global settings |

### 6.2 GetSysInfo (`0x07`)

Payload: `[function][mask: 4 bytes BE]`. Bit *n* of the mask requests attribute *n* of that function.
Response payload: `[function]`, then TLVs `[len][type][data(len-1)]`.

At startup the app asks for the public attributes with mask `0xFFF7` (`FF 00 00 FF F7`).

Public (`0xFF`) attributes. The last column is tested.

| Attr | Mask | Meaning | ZK-502MT |
|---|---|---|---|
| 0 | `0x0001` | battery | `32` = 50, although the amp has no battery. It varied between 49 and 51 in some reads, so it may be a live measurement (supply voltage? [I]) |
| 1 | `0x0002` | volume: `[vol]` | yes, see 6.3 |
| 2 | `0x0004` | online devices | 17 bytes. Byte 0 is `10` with an AUX cable in (bit 4) and `00` without, also while Bluetooth plays. All other bytes were always 0 |
| 4 | `0x0010` | EQ: `[mode][10 gain bytes]` | yes, see 6.3 |
| 5 | `0x0020` | music file types | ASCII `MP1MP2MP3WAV`, left over from the SDK |
| 6 | `0x0040` | current function | `00` Bluetooth, `03` AUX; the same as the last byte of target-info type 4 |
| 7 | `0x0080` | light control (6.4) | not reported |
| 8 | `0x0100` | FM-TX frequency | not reported |
| 9 | `0x0200` | emitter mode, with `0x0A`: for products that act as a Bluetooth transmitter | not reported |
| `0x0B` | `0x0800` | high / bass: 2 × 32-bit BE | not reported |
| `0x0C` | `0x1000` | EQ preset values | status 0, empty |
| `0x0D` | `0x2000` | current noise mode | not reported |
| `0x0F` | `0x8000` | phone status (call state) | status 0, empty |
| `0x10` | `0x10000` | fixed-length data (reverb, dynamic limiter, …) | status 0, empty |
| `0x11`–`0x13` | `0x20000`–`0x80000` | sound card: `0x11` EQ frequencies, `0x12` EQ gains (set `[n][gains]`), `0x13` status (set `[id][BE16 value]`). The app asks with masks `0x60000` (EQ info) and `0x80000` (status) | for other boards |

Attributes of the other functions on the ZK-502MT, with mask `FF FF FF FF` (tested):

| Function | Reply |
|---|---|
| 0, 4, 5, 6, 7, `0x16` | status 0, no attributes |
| 1 Music | status 1 = error |
| 2 RTC | The clock stands at `2018-11-13 10:15:08`. The alarm data differs between runs and looks like uninitialised memory. No usable clock or alarm |
| 3 AUX | one attribute: type 0, data `01` |

### 6.3 SetSysInfo (`0x08`)

Payload: `[function]` + one or more TLVs `[len = 1+n][type][data(n)]`.

| What | Function | Attr | Data |
|---|---|---|---|
| Volume | `0xFF` | 1 | `[vol 0…max]`; max comes from target-info type 1 |
| EQ | `0xFF` | 4 | `[mode][g0…g9]` (11 B). Dynamic variant: `[mode\|0x80][len][gains…]` |
| High / bass | `0xFF` | `0x0B` | 8 B: `BE32(a) BE32(b)`. Which one is bass is not known |
| Light | `0xFF` | 7 | 11 B, see 6.4 |
| Fixed-length data | `0xFF` | `0x10` | `BE32(type) + data`. The type is a bit mask: 1 reverb, 2 dynamic limiter; 4 sound-card effect, 8 atmosphere, 16 mic arg by analogy [I]. Reverb data (5 B): `[on][depth BE16 0…100][strength BE16 0…100]`. Limiter data (2 B): signed `BE16`, −60…0 dB. Both from the vendor's "Advanced EQ" screen |
| Music play mode | `1` | 2 | `[mode]` |
| FM-TX frequency | `0xFF` | 8 | `BE16(round(MHz × 10))` |
| Emitter mode | `0xFF` | 9 | `[mode]` |
| Noise mode | `0xFF` | `0x0D` | mode bytes |

The ZK-502MT has volume and EQ. It has no high/bass, light, reverb or limiter (tested).

Volume on the ZK-502MT (tested):

- It is a digital level, separate from the volume knob on the amp and from the volume in Windows. It is audible on Bluetooth and on AUX.
- The range is 0–30. The amp accepts higher values without clamping them, but they do nothing audible.
- The amp keeps the value across BLE reconnects.
- The volume, bass and treble knobs are analog. Turning them pushes nothing and changes nothing in GetSysInfo.

EQ:

- Bands: 31, 63, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz.
- Gains in this attribute are signed bytes in dB: `fe` = −2, `fa` = −6 (tested). The Wuzhi EQ frames use `dB + 12` instead (sections 7 and 12.4).
- Modes: `0` Normal, `1` Rock, `2` Pop, `3` Classical, `4` Jazz, `5` Country, `6` User (tested).
- Writing a preset makes the amp fill in that preset's gains. User keeps the gains that were sent (tested).
- ±8 dB reads back exactly (tested). The vendor app offers ±12 dB.
- The EQ is only audible on Bluetooth audio, not on AUX (tested).

EQ after power-on (tested, cause unknown):

- The EQ is not kept across power cycles. The amp starts with Normal and refuses every preset, on any source, even after a switch to Bluetooth. It answers the write by pushing the EQ it has (12.1).
- User (mode 6 with ten gains) is accepted even then. After that, only a power cycle brings Normal back while presets are still refused.
- Presets work once the amp has been used as a Bluetooth playback device (in Windows: selected as the output). They keep working on AUX and after the device has disconnected, until the next power cycle.
- A refused write is not stored. Send it again later.

### 6.4 Light control payload (11 bytes)

The ZK-502MT has no lights: no function 5 and no attr 7 (tested).

```
[0]  switch (bit0..1) | lightMode << 2
[1]  R   [2] G   [3] B
[4]  twinkleMode   [5] twinkleFreq   [6] sceneMode
[7..8] hue (BE16)  [9] saturation   [10] luminance
```

Names in the app: scenes (rainbow, heartbeat, candle, night light, stage, breath variants, music rhythm …), colour temperatures, flash modes (music-reactive, slow/quick), "shake phone to change colour".

### 6.5 Function command (`0x0E`)

Payload: `[function][cmd][extra…]`.

| Action | Function | Cmd | Extra |
|---|---|---|---|
| Switch source (section 8) | `0xFF` | 0 BT, 1 Music, 2 RTC, 3 Line-in/AUX, 4 FM | |
| Music: play/pause | 1 | 1 | |
| Music: previous / next | 1 | 2 / 3 | |
| Music: next play mode / next EQ mode | 1 | 4 / 5 | |
| Music: fast forward / rewind | 1 | 7 / 6 | `BE16` step value (unit not confirmed) |
| AUX: play/pause | 3 | 1 | |
| BT: play/pause, previous, next | 0 | 1 / 2 / 3 | (ID3 variants) |
| BT: restore | 0 | 1 | 0 restore, 1 restore mode, 2 previous, 3 next, 4 pause, 5 play. Meant to bring a Bluetooth source back to a state [I]. The vendor app doesn't use it. Not tested |
| FM: play/pause | 4 | 1 | |
| FM: previous / next frequency | 4 | 2 / 3 | |
| FM: previous / next channel | 4 | 4 / 5 | |
| FM: scan | 4 | 6 | `[dir]` |
| FM: select channel | 4 | 7 | `[idx]` |
| FM: delete channel | 4 | 8 | `[idx]` |
| FM: select frequency | 4 | 9 | `BE16(MHz × 10)` |

## 7. Wuzhi frame and DSP commands (custom opcode `0xFF`) [D]

Wuzhi's own commands travel in opcode `0xFF` with `flags = 0xC0`. The params are `sn` + this frame:

```
AA | len | cmd | data … | 55          (len = number of bytes from cmd to the last data byte)
```

Replies come back as pushed `0xFF` commands in the same format, not as RCSP responses.

Always use opcode `0xFF`. In opcode `0x07` the amp reads the first payload byte as a function and the next bytes as a mask, and returns an empty reply.

The commands in this section are for products with a DSP. The ZK-502MT has none: the vendor app hides the DSP block for its product code (section 10), and the amp answers `AA 01 1F 55` with status `00` and an empty payload (tested). Section 12 has the commands it supports.

| Cmd | Purpose | Layout | UI ranges |
|---|---|---|---|
| `0x0B` | 10-band EQ | `AA 0C 0B 01 g0..g9 55`. Gains are dB + 12 (−12…+12 dB → 0…24). The `01` after cmd is constant in the app | bands as in 6.3 |
| `0x0C` | L/R channel balance | `AA 03 0C left right 55` | each 0…20 (UI default 2) |
| `0x0D` | Gain | `AA 03 0D stereoGain subGain 55` | each 0…14 (UI default 10) |
| `0x0E` | Crossover filters | `AA 05 0E stLow stHigh subLow subHigh 55` | indices; UI defaults: stereo 2/2, subwoofer 0/9 |
| `0x0F` | probably the DSP control mode [I] | `AA 02 0F n 55`, n = 0/1/2; the reply uses `[3]=8`. `AA 02 0F 01 55` is sent only when product 200 selects its "User" EQ | |
| `0x1F` | Read the DSP state | `AA 01 1F 55` → `AA len 1F mode L R stGain subGain stLo stHi subLo subHi … 55` (≥12 bytes) | |

- The app sends a command when a slider is released, not while dragging.
- The app's DSP screen ignores the replies and keeps gain, balance and filters in the phone's preferences. The main screen does parse the DSP state.
- While the DSP mode is on, the app says that only the main volume knob works.

## 8. Sources on the ZK-502MT (tested)

### 8.1 Switching

| Command | Result |
|---|---|
| `0E FF 03` | AUX. Without an AUX cable it is ignored and the amp stays on Bluetooth. Sent again while on AUX, it pauses playback |
| `0E FF 00` | Bluetooth. Sent again while on Bluetooth, it drops and reconnects the Bluetooth audio, and playback pauses |
| `0E FF 01` | Music: status 00, but the amp stays on AUX or falls straight back to it |
| `AA 02 08 n 55` | The vendor app's own source select: n = 1 Bluetooth, 2 USB, 3 AUX, 4 sound card [D]. Acknowledged with `AA 02 08 80 55`. USB behaves like Music above |

The amp confirms a switch with a push (12.1) and in attr 6. The vendor app only offers AUX and USB while attr 2 reports that source as online [D].

### 8.2 What the amp does by itself

- It starts on Bluetooth after a power cycle, even with an AUX cable in. Neither switch command survives a power cycle.
- Plugging in an AUX cable doesn't take it off Bluetooth. When it is idle, it does switch to AUX.
- A phone or computer that connects for audio pulls it to Bluetooth.
- After a switch to AUX with a phone connected, the phone still shows Bluetooth as active and plays into nothing until it reconnects. It can also pull the amp back to Bluetooth a moment later.
- With a phone or computer connected, the amp plays its connection sound at every switch to Bluetooth.
- With a Windows PC that stayed connected, all 17 switches took 0.1 s (2026-12-27).

No command or setting in the SDK or the app controls the power-on source or this automatic switching [D]. AUX priority has to come from outside: whoever holds the BLE connection watches attr 2, bit 4 (cable in) and the source push, and sends `0E FF 03` when the amp leaves AUX.

### 8.3 Disconnecting the phone: opcode `0x06`

`DisconnectClassicBluetooth` has no parameters and expects a response [D]. The vendor app never sends it. It drops the audio link to a phone or Windows PC; BLE stays up.

- With an AUX cable in, the amp then switches to AUX by itself.
- Without a cable it goes idle and pushes source 5. A cable plugged in later switches it to AUX.
- The phone doesn't reconnect by itself; the user has to tap it.
- It only works while the amp is on Bluetooth. Sent after a switch to AUX it did nothing, and the phone pulled the amp back to Bluetooth (2026-11-20). In the vendor's firmware for other models it is not tied to Bluetooth.
- Bluetooth plays again only once the device has reconnected. After a switch back to Bluetooth, a Windows PC took 0.6–6.4 s in 20 of 21 tries, and once it wasn't back within 30 s (2026-12-27).

## 9. SDK commands the vendor app does not use

### 9.1 Read-only commands

None of these changes a setting. The results come from two runs on a ZK-502MT, one idle and one with Bluetooth audio playing (tested 2026-11-21). They were the same in both runs. None is useful for an app.

| Command | Opcode and payload | Expected reply [D] | ZK-502MT |
|---|---|---|---|
| Feature map | `0x02`, no payload | 4-byte mask, bit meanings unknown | `ff ff ff ff`: tells nothing |
| Device MD5 | `0xD4`, no payload | 32 ASCII characters, a fingerprint of the firmware build | no reply within 2 s |
| Low-latency settings | `0xD5`, no payload | `BE16` + `BE32` (defaults 20 / 50); headset game mode | no reply within 2 s |
| Headset-style settings | `0xC1`, `FF FF FF FF` | TLVs: 0 battery, 1 device name, 2 key settings, 3 LED settings, 4 mic channel, 5 work mode, 6 product message, 7 connected time, 8 in-ear check, 9 language, 10 ANC mode list | no reply within 2 s |
| Attributes per function | `0x07`, `[function] FF FF FF FF` | TLVs | see 6.2 |
| Online status | `0x07`, `FF 00 00 00 04` | attr 2 | see 6.2 |
| EQ preset table | `0x07`, `FF 00 00 10 00` | attr `0x0C` | see 6.2 |
| Phone status | `0x07`, `FF 00 00 80 00` | attr `0x0F` | see 6.2 |
| Reverb / limiter state | `0x07`, `FF 00 01 00 00` | attr `0x10` | see 6.2 |
| 7-band EQ | `0xFF`, `00 01 00 00` | see section 10 | status 00, empty |

### 9.2 Commands that write

- Reboot: opcode `0xE7`, payload `00` (`RebootDeviceCmd`). No reply and no effect on the ZK-502MT (tested).
- Device name: SetADVInfo, opcode `0xC0`, LTV type 1. Not tested. The vendor app uses its own frame (12.2).

### 9.3 For other Jieli products

Find-device (`0x19`), file browsing and transfer, large-file transfer, external flash, watch resources, speech, TWS headset key and ANC settings, noise modes, phone-call requests.

## 10. Product codes and features of other Wuzhi products [D]

The vendor app picks its controls from the product code in the model query ([HARDWARE.md §6.2](HARDWARE.md#62-model-query-tested)). The ZK-502MT is code 2.

| Product code | Indicator-brightness card | DSP block | Other |
|---|---|---|---|
| 1, 2, 3 | hidden | hidden | plain screen, no volume slider |
| 4 | shown | hidden | |
| 5, 101 | not recorded | not recorded | |
| 107 | not recorded | not recorded | "MAX GAIN" slider, firmware row |
| 200 | hidden | shown | |

One of the control sets has a volume slider; for which code was not recorded. The app maps code 005 to 100.

So the ZK-502MT's silence on `AA 01 1A 55` (LED) and its empty reply to `AA 01 1F 55` (DSP) are by design. The vendor's firmware for other models has handlers for both.

The app uses these command ids in Wuzhi frames: `01 02 03 04 05 07 08 09 0A 0B 0C 0D 0E 0F 12 13 19 1A 1B 1C 1F 21 22 33`. None of them saves settings or sets a power-on source. The app keeps the EQ and source choice in its own preferences and the amp keeps them in RAM, so they have to be sent again after a power cycle.

A hidden test screen has a different EQ command for a 7-band left/right EQ at 50, 125, 315, 800, 2000, 5000 and 12500 Hz. It is sent in opcode `0xFF` without `AA … 55`:

- Set: `00 00 01 02 07`, then 7 × `[freq BE16][gain int8]` for the left channel, then the same for the right.
- Get: `00 01 00 00` (the app leaves the last two bytes as zero).

It probably belongs to another customer's product. The ZK-502MT answers the Get with an empty payload (tested). The Set was never sent. Don't send it to an unknown amp: it rewrites the EQ.

## 11. Provenance

Class names in the decompiled app:

| Topic | Classes |
|---|---|
| Framing | `com.jieli.bluetooth.tool.ParseHelper` (`packSendBasePacket`, `parsePacketData`), `…tool.DataHandler` |
| Authentication | `…impl.RcspAuth` + native `libjl_bluetooth.so` (`getEncryptedAuthData`, `function_E1test`) |
| UUIDs, MTU | `…constant.BluetoothConstant`, `…impl.BluetoothBle` |
| Commands | `…utils.CommandBuilder`, `…constant.AttrAndFunCode`, `…constant.Command` |
| Wuzhi DSP | `com.wuzhi.audio.ui.eq.DSPFilterFragment`, `gaotongEqFragment` |
| Wuzhi source screen (12.4) | `MultimediaFragment` |
| Light | `com.jieli.rcsp.bean.device.LightControlInfo` |

The authentication vectors come from running the vendor's ARM64 routines in an emulator (Unicorn). The independent Python implementation confirmed them.

## 12. Pushes and Wuzhi commands

### 12.1 Pushes

SysInfo changed, opcode `0x09` (`SYS_INFO_AUTO_UPDATE` in the SDK [D]). Flags are `0x80`: no reply expected. The payload is laid out like a GetSysInfo response. Seen on the ZK-502MT (tested):

| Payload | When |
|---|---|
| `ff`, attr 4 | after an EQ write: the mode and gains the amp now uses |
| `ff`, attr 2 | AUX cable plugged in or out |
| `03 02 00 01` (AUX, attr 0 = 1) | after a switch to AUX (AUX playing? [I]) |

Source changed, `AA 02 21 n 55` in opcode `0xFF`, flags `0xC0` (tested):

- `n` = 1 Bluetooth, 3 AUX, 5 idle; 2 USB and 4 sound card by analogy [I]. These are not the function ids of 6.1.
- The flags ask for a reply: a bare ack `[00][sn]`. The vendor app answers type-0/2 commands this way [D].
- The same push arrives 2–4 times per change, also when acked. For one AUX cable the sequence numbers were 1, 2, 3, 5 when it went in and 6 to 9 when it came out. Ack each one, but update a UI from the state and not from each push.

Turning a knob pushes nothing. While the amp is on AUX, a phone's connection coming or going pushes nothing either.

### 12.2 Device settings [D]

Same frame as section 7.

| Setting | Write | Read → reply | ZK-502MT (tested) |
|---|---|---|---|
| Bluetooth name (the classic name Android shows) | `AA (n+1) 05 name-bytes 55`; name ≤ 20 bytes, no terminator | none | Works. No reply; the amp restarts by itself. The BLE name changes too (seen: "wuzhi APP"). Remove the old pairing, then pair the new name |
| Pairing code | `AA 06 03 en d1 d2 d3 d4 55`: `en` 0/1, `d1..d4` = 4 ASCII digits (the app only sends exactly 4; default "1111") | `AA 01 13 55` → `AA 06 13 en d1 d2 d3 d4 55` (9 bytes) | Works. A write gets no reply, the amp restarts by itself and BLE drops about 6 s later. It is the PIN of classic Bluetooth; Windows asks for it when pairing again |
| Beep | `AA 03 02 en vol 55`: `en` 0/1, `vol` 0…30 (UI default 15) | `AA 01 12 55` → `AA 03 12 en vol 55` | Works, louder at 30. A write is acknowledged with `AA 02 02 80 55`, interrupts playback and plays the Bluetooth connection sound |
| Indicator LED brightness | `AA 02 0A level 55`: 0…8 (UI default 8). The slider is hidden behind a preference flag in this app version | `AA 01 1A 55` → `AA 02 1A level 55` | No reply; not on this product (section 10) |
| Model query | – | `AA 01 01 55` → `AA len 01 …`, ≥19 bytes | Works, see [HARDWARE.md §6.2](HARDWARE.md#62-model-query-tested) |
| TWS button | `AA 01 0B 55`; the app handles no reply. Probably pairs two amps as a stereo pair [I] | – | not tested |
| Standby | `AA 01 04 55` | – | see 12.3 |

### 12.3 Standby and power loss (tested)

The vendor app sends `AA 01 04 55` when its lullaby timer ends, right after it pauses the phone's playback [D]. It has no other sleep or power-off command.

- The amp acknowledges with `AA 02 04 80 55`, pushes source 5 (idle) and drops BLE a few seconds later.
- It can be connected again but stays half-asleep: it confirms source commands and ignores them. Gain and beep writes still work.
- Only a power cut ends standby. After 1.1 s without power the amp was still half-asleep; after about 2 s it started normally (2026-12-26).

The amp pops loudly if it loses power on AUX, or on Bluetooth while its connection sound plays. In standby it doesn't pop: the power was cut 0.6 s after the acknowledgement, from AUX and from Bluetooth with a PC connected (by ear, 2026-12-27). Disconnecting the phone before the power cut took up to 4 s and didn't stop the pop.

### 12.4 Source, volume, EQ and TWS frames [D]

Same frame as section 7.

| Cmd | Write | Read → reply |
|---|---|---|
| `0x07` | – | `AA 01 07 55`: second authenticity check, used when a source is not online |
| `0x08` | source select, see 8.1 | none |
| `0x09` / `0x19` | product volume `AA 02 09 v 55`. On the ZK-502MT it sets the volume of attr 1 in one step. Acknowledged with `AA 02 09 80 55`, then pushed as `AA 02 19 v 55` (tested) | `AA 01 19 55` → `AA 02 19 v 55` (tested) |
| `0x1B` | – | EQ: `AA 01 1B 55` → `AA len 1B mode g0..g9 55` (≥15 bytes, gains are dB + 12). On the ZK-502MT it is a second way to read the EQ |
| `0x1C` | TWS swap `AA 01 1C 55` | – |
| `0x22`, `0x33` | – | TWS state: query `AA 01 33 55` |

### 12.5 Phone-only features [D]

These have no command for the amp:

- "Shake and cut the song": the phone's accelerometer and a "next track" command.
- The lullaby / white-noise screen: the phone plays its own sounds (more than 8, each with a volume slider) over Bluetooth audio, with a timer of 15/30/45/60/90/120 min. Only the standby command at the end reaches the amp.
- Local files on the "Multimedia" screen: the phone plays them over Bluetooth audio.
- The app stores the pairing code in the phone's preferences.
