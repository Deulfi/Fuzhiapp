# Amp Control for Wuzhi Bluetooth amplifiers

Control a Wuzhi amplifier board like the ZK-502MT without the official "Wuzhi Audio" app. This project has two parts, and you can use either one alone:

| | Web app | ESP32 bridge |
|---|---|---|
| What it is | A page in your browser | Firmware for a small ESP32 board near the amp |
| You need | A phone or computer with Chrome or Edge | An ESP32-C3 or ESP32-C6 board |
| Works | While the page is open | All the time |
| Good for | Changing something now and then | Home Assistant, automations, switching the amp's power |
| Start | **[Open the app](https://deulfi.github.io/Fuzhiapp/)** | **[Bridge guide](bridge/README.md)** |

<img src="docs/screenshot-dark.png" alt="The app with source, gain and equalizer" width="260" align="right">

Both can:

- switch between Bluetooth and AUX
- set the gain (the amp's digital volume, separate from the knob) and mute it
- set the equalizer for Bluetooth audio: six presets or your own 10-band curve
- keep the amp on AUX when a phone connects (AUX priority)
- disconnect a phone or computer from the amp
- change the volume of the amp's beeps

Only the web app has profiles and can rename the amp. Only the bridge works with Home Assistant and can switch the amp's power.

## Using the web app

1. Turn on the amp.
2. [Open the app](https://deulfi.github.io/Fuzhiapp/) and press **Connect**.
3. Pick the amp from the list. Its name usually starts with "Wuzhi" and ends in "APP". If it isn't there, use "Show all devices".

You don't have to pair the amp first. Pairing is only for playing music, and the music can come from another device.

There is no account, and your settings stay in your browser. To install the app, choose "Install app" or "Add to Home screen" in the browser menu. It also works offline.

## What works with it

**Amps:** tested with the ZK-502MT. Other Wuzhi boards with a Jieli Bluetooth chip (marked "JL") will probably connect and partly work. Boards with another chip won't. That reportedly includes some older ZK-502MT with a TD5182A.

**Browsers:** Chrome and Edge on Android, Windows, macOS and ChromeOS. On Linux, enable `chrome://flags/#enable-experimental-web-platform-features` first. Firefox, Safari and all browsers on iPhone and iPad lack Web Bluetooth.

**Not supported:** lights, bass and treble, USB and SD playback, and firmware updates of the amp.

If you have another model, please open an issue with a log from the [protocol logger](web/docs/logger.md). It shows what your amp supports.

## Questions

**Why is the amp not in the list?**\
Only one app or bridge can control the amp at a time, and the others can't see it meanwhile. Close the official app, or press Disconnect on the bridge. On Android, the browser also needs the "Nearby devices" permission.

**Why does Connect do nothing in Brave?**\
Brave turns Web Bluetooth off. Enable `brave://flags/#brave-web-bluetooth-api` and restart the browser.

**Do I have to pick the amp every time?**\
The browser forgets it when it closes. In Chrome, enable `chrome://flags/#enable-web-bluetooth-new-permissions-backend` and the app reconnects by itself.

**Why does the equalizer do nothing?**\
It only affects Bluetooth audio, not AUX. After power-on, the amp also refuses the presets until it has played something over Bluetooth. It always starts with Normal, so save your curve as a profile.

**Why does the amp start on Bluetooth with an AUX cable plugged in?**\
It doesn't remember the source. Press AUX in the app or replug the cable. The bridge can switch it for you.

## For developers

- [web/](web/README.md): the web app
- [bridge/](bridge/docs/development.md): the bridge firmware
- [docs/](docs/README.md): the amp's Bluetooth protocol, its hardware, and why things are done the way they are

Written from a protocol description and tests on a real amp, without code, images or other material from the official app. Not affiliated with Wuzhi or Jieli. [MIT license](LICENSE)
