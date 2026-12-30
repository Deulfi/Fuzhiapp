# Controls

What each entity does. The names are the same in Home Assistant, on the control page and over Zigbee; the Zigbee version leaves out [a few](zigbee.md#entities). Amp power, its button and pins, and "Amp power after restart" are in [power.md](power.md).

In your own build every entity is optional. [`wuzhi-amp.yaml`](../configs/wuzhi-amp.yaml) has them all with their keys. Leave out what you don't need, and the bridge also skips the reads that only that entity needs.

| Entity | Type | In short |
|---|---|---|
| [Source](#source) | select | Bluetooth or AUX |
| [AUX priority](#aux-priority) | switch | keeps the amp on AUX while a cable is in |
| [Gain, Gain up, Gain down](#gain-and-mute) | number, buttons | the amp's digital volume |
| [Mute](#gain-and-mute) | switch | gain to 0 and back |
| [EQ, EQ 31 Hz to EQ 16 kHz](#eq) | select, numbers | preset or own curve |
| [Beep, Beep volume](#beep) | button, number | the amp's own sounds |
| [Disconnect phone audio](#disconnect-phone-audio) | button | drops the phone's Bluetooth audio |
| [Connect, Disconnect, Auto-connect](#connection) | buttons, switch | frees the amp for another app |
| Forget amp | button | forgets the stored amp and takes the next one found. Does nothing if your config sets `mac_address` |
| [Amp connected, AUX cable, Bluetooth audio](#sensors) | binary sensors | |
| Amp firmware, Amp protocol | text sensors | versions the amp reports |
| [Control page](#control-page) | switch | turns the board's own web page off. Ready-made Wi-Fi version only |

While the amp isn't connected, changes to the amp are ignored.

## Source

- It follows the amp live and is unknown while the amp has no source.
- A source you pick shows at once. If the amp doesn't switch within 2.5 s, the old one comes back.
- AUX does nothing without a cable: the amp would ignore it.
- The amp always starts on Bluetooth. If you want AUX after every power-on, turn on AUX priority.

## AUX priority

Off by default. The amp starts on Bluetooth and jumps back to it when a phone connects. With AUX priority on and a cable in, the bridge switches back to AUX:

- when it connects and finds the amp on Bluetooth or without a source,
- when you plug the cable in,
- when the amp leaves AUX by itself.

It never disconnects the phone. Turning it on switches nothing by itself.

**To play over Bluetooth meanwhile,** pick Bluetooth as the source. That pauses AUX priority, also across reconnects and restarts of the board. It goes on when you pick AUX, unplug the cable, toggle AUX priority or turn Amp power off.

A phone often pulls the amp back to Bluetooth, so the bridge checks each switch again after 2.5 s. It switches at most every 2 s and 6 times a minute, then waits for a minute.

## Gain and Mute

- Gain is separate from the knob on the amp. The ZK-502MT uses 0 to 30 and ignores higher values.
- It moves in steps of 1, so the volume never jumps up. Home Assistant only sees the final value.
- `max_gain` (0 to 40, default 40) is the limit in your own build. The bridge never sends more.
- Gain up and Gain down change it by one step, which is easier than a slider on a phone.
- Mute sets the gain to 0 at once. Unmute goes back to the old gain in quick steps; 0 to 25 takes about 2 s.
- Changing the gain ends the mute, and so does a disconnect. The amp then stays at 0.

## EQ

- It only affects Bluetooth audio, not AUX.
- After power-on, the amp refuses presets until it has played Bluetooth audio once. The bridge shows Normal, which the amp really uses, and sends your choice again when Bluetooth audio connects or the source changes.
- The amp forgets the EQ when it loses power.
- The ten bands (−12 to +12 dB) show the curve of the current preset. Changing one switches to User with that band changed.
- Home Assistant lists the bands under Configuration, sorted by name. In your own build, `entity_category: ""` moves them to Controls.

## Beep

The beep is the sound the amp plays when it starts and when a phone connects or disconnects. Beep plays it at the set volume and briefly interrupts the music. Changing the volume plays it too. Volume 0 turns it off.

If the beep was turned off in the web app or the official app, both turn it on again. The volume goes from 0 to 30 and never above `max_gain`.

## Disconnect phone audio

Drops the Bluetooth audio of a phone or computer. That only works on Bluetooth, so the bridge switches there first if needed. With a cable in, the amp then goes to AUX by itself. The phone doesn't reconnect by itself; use its Bluetooth menu.

## Connection

- **Auto-connect** (on by default): the bridge connects by itself, after a lost connection and after a restart.
- **Disconnect** frees the amp for the web app or the official app and turns Auto-connect off. It stays that way, also after a restart, until you press Connect or turn Auto-connect on.
- **Connect** turns Auto-connect back on.

## Sensors

- **Amp connected:** the bridge can control the amp.
- **AUX cable:** a cable is plugged in.
- **Bluetooth audio:** a phone or computer is connected for audio. The bridge reads it every 30 s and after each source change. After a switch to Bluetooth it can be on too early, because the amp already reports a device while it is still looking for the last one.

Without a connection, all values stay on display while the amp is off, and for 30 s after a power-on or a lost connection. Then they turn unknown; after Disconnect they do so at once.

## Control page

The ready-made Wi-Fi version has a web page with all controls. It has no password: anyone in your network can use it, and upload firmware to the board.

Turn Control page off if you only use Home Assistant. It stays off after a restart. Only Home Assistant can turn it on again, so the switch works only while Home Assistant is connected. The page then also can't take updates; turn it on for that.
