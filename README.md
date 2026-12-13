# Amp Control for Wuzhi Bluetooth amplifiers

A web app to control Wuzhi amplifier boards like the ZK-502MT from a phone or computer. It replaces the official "Wuzhi Audio" Android app. There is no account and nothing to install, and your settings stay in your browser.

**Open the app:** https://deulfi.github.io/Fuzhiapp/

## Features

<img src="docs/screenshot-dark.png" alt="The app with source, gain and equalizer" width="260" align="right">

- Switch between Bluetooth and AUX
- Set the gain (the amp's digital volume, separate from the knob on the board) or mute it
- Equalizer for Bluetooth audio, with six presets or your own 10-band curve
- Profiles for source, gain and EQ, applied with one tap or whenever the app connects
- AUX priority: the amp jumps to Bluetooth when a phone connects, the app switches it back
- Disconnect a phone or computer from the amp
- Rename the amp, and change its beeps or turn them off

The app has to stay open for AUX priority. If you want that all the time, or Home Assistant, see the [ESP32 bridge](#home-assistant).

## Getting started

1. Turn on the amp.
2. Open the app and press **Connect**.
3. Pick the amp from the list. Its name usually starts with "Wuzhi" and ends in "APP". If it isn't there, use "Show all devices".

You don't have to pair the amp first. Pairing is only for playing music, and the music can come from a different device than the one running the app.

To keep the app on your home screen or desktop, choose "Install app" or "Add to Home screen" in the browser menu. It also works offline.

## Compatibility

**Browsers:** Chrome and Edge on Android, Windows, macOS and ChromeOS. On Linux, enable `chrome://flags/#enable-experimental-web-platform-features` first. Firefox, Safari and the browsers on iPhone and iPad don't support Web Bluetooth, so the app can't work there.

**Amps:** tested with the ZK-502MT. Other Wuzhi boards with a Jieli Bluetooth chip (marked "JL") will probably connect and partly work. Boards with another chip won't. That reportedly includes some older ZK-502MT, which have a TD5182A.

Lights, bass and treble, USB and SD playback, and firmware updates are not supported.

If you have another model, please open an issue with a log from the [protocol logger](docs/logger.md). It shows what your amp supports.

## Home Assistant

The ESP32 bridge is firmware for a small, cheap ESP32 board that stays connected to the amp and adds it to Home Assistant. It can also run without Home Assistant, with its own control page.

Download it from the [latest release](https://github.com/Deulfi/Fuzhiapp/releases/latest) and flash it from your browser. The [bridge guide](https://github.com/Deulfi/Fuzhiapp/tree/esphome-bridge) shows how.

## Q & A

**Why is the amp not in the list?**\
Only one app can control the amp at a time, and the others can't see it meanwhile. Close the official app, or press Disconnect on the ESP32 bridge if you have one. On Android, the browser also needs the "Nearby devices" permission.

**Why does Connect do nothing in Brave?**\
Brave turns Web Bluetooth off. Enable `brave://flags/#brave-web-bluetooth-api` and restart the browser.

**Do I have to pick the amp every time?**\
The browser forgets it when it closes. In Chrome, enable `chrome://flags/#enable-web-bluetooth-new-permissions-backend` and the app reconnects by itself.

**Why does the equalizer do nothing?**\
It only affects Bluetooth audio, not AUX. After power-on, the amp also ignores EQ changes until it has played something over Bluetooth. It starts with the Normal preset every time, so save your curve as a profile.

**Why does the amp start on Bluetooth with an AUX cable plugged in?**\
It doesn't remember the source. Press AUX in the app or replug the cable. The ESP32 bridge can do this for you.

## About

The app was written from a protocol description and tests on a real amp, without code, images or other material from the official app. It is not affiliated with Wuzhi or Jieli.

The protocol and test results are in [docs/](docs/). To build or change the app, see [docs/development.md](docs/development.md).

[MIT license](LICENSE)
