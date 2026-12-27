# How it works

The protocol itself is documented on `main`: [PROTOCOL.md](https://github.com/Deulfi/Fuzhiapp/blob/main/docs/PROTOCOL.md), [DEVICE_ID_AND_FIRMWARE.md](https://github.com/Deulfi/Fuzhiapp/blob/main/docs/DEVICE_ID_AND_FIRMWARE.md), [OPEN_QUESTIONS.md](https://github.com/Deulfi/Fuzhiapp/blob/main/docs/OPEN_QUESTIONS.md) and [DECISIONS.md](https://github.com/Deulfi/Fuzhiapp/blob/main/docs/DECISIONS.md). This page explains what the bridge does with it.

## Overview

```
Home Assistant / web page
        |  Wi-Fi (ESPHome native API, encrypted)
   ESP32 running ESPHome
        |  BLE: service AE00, write AE01, notify AE02
   Wuzhi ZK-502MT (Jieli chip, RCSP protocol)
```

The amp speaks Jieli's RCSP protocol over BLE. Frames look like `FE DC BA flags opcode lenHi lenLo params EF`; Wuzhi's own commands (beep, model, source push) travel inside opcode `0xFF` as `AA len cmd data 55`.

The component has two layers:

- `wuzhi_protocol.*`: plain C++ without ESPHome: authentication (Bluetooth E1 / SAFER+), frame encoding, a reassembler for frames split over notifications, parsers for GetTargetInfo and GetSysInfo, and the payload builders with their limits. It is a port of the web app's `src/protocol/` and is tested on a PC (`tests/`).
- `wuzhi_amp.*` and the `*.py` platforms: the ESPHome side. It drives `ble_client`, runs the connection sequence, matches replies to requests, and maps the amp's state to entities.

## Connection sequence

1. **Find.** With no address configured, the first advertisement whose name starts with `name_prefix` is adopted and stored. The amp only advertises while no one holds its control connection.
2. **Connect** and discover services. AE01 accepts only write-without-response; writes are chunked to 20 bytes like the web app.
3. **Pair** (only with `pair: true`).
4. **Enable notifications** on AE02.
5. **Wait** `auth_delay` (1 s).
6. **Authenticate**, five raw (unframed) messages:
   host challenge, amp's E1 answer (checked), host "pass", amp challenge, host's E1 answer, amp "pass".
7. **Read** what the configured entities and options need: GetTargetInfo, GetSysInfo, the beep query, the model query.
8. **Follow** the amp's pushes: `0x09` (SysInfo changed: EQ, AUX cable, source; never gain) and Wuzhi `0x21` (source changed). Pushes that ask for a reply get the same bare acknowledgement the web app sends.

## What is sent, and when

The bridge changes a setting only when you do, with two exceptions: the EQ retry, and AUX priority if you turned it on.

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

## Safety rules

From the project's rules (DECISIONS.md on `main`):

- **Gain cap.** No gain above `max_gain` (default 40) is ever built: the protocol layer returns an empty payload for anything above the cap, and empty payloads are never sent. Beep volume has the same cap.
- **Gradual gain.** Steps of 1, 120 ms apart, each waiting for the amp's reply. Unmute skips the pause, not the steps. Never a jump upward. Mute, and a gain found above the cap, go down in one write.
- **Almost nothing on connect.** Only reads, and a switch to AUX if you turned AUX priority on. No stored gain or EQ is written at boot or when Home Assistant reconnects.
- **No firmware features.** No OTA or update commands for the amp exist in the code.

## Being gentle with the amp

Repeated auth challenges and quick reconnects can leave the amp's control channel stuck: no device can authenticate until the amp is switched off and on. The amp also ignores a second challenge on the same connection. So:

- One auth attempt per connection.
- After a failed attempt, the bridge disconnects and waits 30 s before reconnecting, doubling up to 10 minutes. A successful auth resets the wait.
- AUX priority is rate-limited (2 s apart, 6 per minute).

## The amp's quirks

- One control connection at a time.
- EQ is locked to Normal after power-on until Bluetooth audio has played once. EQ and source are not saved across power cycles; there is no command to save them.
- It pops loudly if it loses power while it is running. That is why the bridge sends it to standby before a power-off.
- Standby (`AA 01 04 55`): the amp answers within 30 ms, reports idle and goes silent. Only a power cut ends it. After 1 s without power it wakes up only halfway and ignores source commands; after 2 s it starts normally.
- With a phone or computer connected, it plays its connection sound at every switch to Bluetooth, and when that device connects after a power-on. Beep volume sets how loud.
- Opcode `0x06` only works on Bluetooth. About 1.3 s later the amp moves to AUX by itself if a cable is in.
- Switching to Bluetooth while on Bluetooth drops the phone's audio.
- The AUX switch is ignored without a cable.
- The source push comes 2-4 times per change.
- BLE pairing is not needed.

## ESPHome detail

`ble_client` (ESPHome 2026.10) frees its copy of the amp's GATT table once all its nodes report "established" and no counted notify registration is pending. Enabling notifications needs that table. The component therefore registers through `BLEClient::register_for_notify()` and reports "established" only after notifications are on. Without this, notifications silently never get enabled and the amp's replies are lost.
