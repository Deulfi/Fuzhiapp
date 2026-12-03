# Amp Control for Wuzhi Bluetooth amplifiers

A small web app that controls Wuzhi amplifier boards (tested on the **ZK-502MT**) over Bluetooth, as a replacement for the official "Wuzhi Audio" Android app. It runs in the browser, needs no account and asks for no permissions beyond Bluetooth access to the amp (on Android the browser needs the "Nearby devices" permission to find the amp).

**Open the app:** https://deulfi.github.io/Fuzhiapp/

Works in Chrome and Edge on Android, Windows, macOS, Linux and ChromeOS. It does not work on iPhone or iPad, or in Firefox and Safari, because those browsers don't support Web Bluetooth.

## What it does

<img src="docs/screenshot-dark.png" alt="The app in dark mode: source, gain and equalizer" width="280" align="right">

- **Source:** switch between Bluetooth and AUX. AUX is greyed out when no cable is plugged in.
- **Gain:** the amp's volume, 0–30 on the ZK-502MT. It changes in small steps, never in one jump.
- **Equalizer:** the six presets (Normal, Rock, Pop, Classical, Jazz, Country) and your own 10-band curve.
- **Profiles:** save source, gain and EQ under a name and apply them with one tap, or automatically when the app connects.
- **AUX priority:** The amp switches to Bluetooth on connecting even while you're listening on AUX, the app switches it back.
- **Settings:** beep on/off (Bluetooth connection sounds) and volume, Bluetooth name, disconnecting a phone's audio, an activity log.

The app also shows changes made elsewhere, such as plugging in the AUX cable or a phone connecting.

## Getting started

1. Power the amp.
2. Open the app and press **Connect**.
3. Pick the amp from the list. It's usually called "Wuzhiapp APP", or the name you gave it followed by "APP". If it isn't listed, use "Show all devices".

You can install it like an app from the browser menu ("Install app" or "Add to Home screen").

Connecting the app is separate from pairing your phone for music. The app uses its own Bluetooth connection, so your phone can play music to the amp while the app is connected, and the app can run on a different device than the one playing.(one connection is for sound and the other is like a remote)

## Always on: the ESP32 bridge for Home Assistant

The app only controls the amp while it's open. For a fixed setup there is a second way: a small ESP32 board (an "ESP32-C3 Super Mini" costs only a few euros) that stays connected to the amp all the time and makes it available to Home Assistant over Wi-Fi. It runs ESPHome.

- **The same controls:** gain, source, EQ presets and the 10 bands, beep, disconnecting the phone's audio, AUX cable and Bluetooth audio state.
- **AUX priority all the time,** not only while the app is open.
- **Home Assistant automations,** dashboards and voice control. Without Home Assistant, the "web" firmware serves a control page on the board itself.
- **The same safety rules as the app:** gain capped and changed in small steps, nothing sent on connect. One exception: with AUX priority on and a cable in, the bridge switches the amp back to AUX when it connects, because the amp starts on Bluetooth after every power-on.

The amp allows only one control connection. While the bridge is connected, this app and the vendor app can't connect; press the bridge's Disconnect button or power the board off to use them.

**Get it:** download a ready-made firmware file (for ESP32-C3 boards) from the [latest release](https://github.com/Deulfi/Fuzhiapp/releases/latest) and flash it from the browser at https://web.esphome.io. No ESPHome install, nothing to configure: Wi-Fi is set up after flashing and the amp is found by name. There are two files: `wuzhi-amp-lean-factory.bin` for Home Assistant only, and `wuzhi-amp-web-factory.bin` with the control page.

Step-by-step guides, building it yourself with ESPHome, and how the bridge works are on the [`esphome-bridge` branch](https://github.com/Deulfi/Fuzhiapp/tree/esphome-bridge).

## Q & A

**Why doesn't the amp show up when I press Connect (Android)?**\
The browser needs the "Nearby devices" permission. Android asks the first time; if you declined, allow it under Apps → your browser → Permissions.

**Why does the Connect button do nothing in Brave?**\
Brave turns Web Bluetooth off by default. Enable `brave://flags/#brave-web-bluetooth-api` and restart Brave.

**Why do I have to pick the amp from the list every time?**\
The browser forgets it when it closes. In Chrome, enable `chrome://flags/#enable-web-bluetooth-new-permissions-backend` and the app reconnects by itself when opened. After a browser restart this can take a few seconds.

**I'd rather not change flags in my everyday browser.**\
Use a second browser just for this app. Once installed, it sits on the home screen like any other app.

**Why does my phone still show the amp as connected after switching to AUX?**\
The amp keeps the phone connected, but no sound comes through. Turn on "Disconnect Bluetooth device when switching to AUX" to let it go. To get it back, tap the amp in the phone's Bluetooth settings.

**Why does disconnecting the Bluetooth device on AUX briefly switch to Bluetooth?**\
The amp only disconnects a Bluetooth device while it's on Bluetooth. The app switches over, disconnects, and the amp falls back to AUX by itself. You may hear a short gap.

**What does AUX priority do when a phone connects?**\
The amp switches to Bluetooth; the app switches back after a moment and leaves the phone connected. Pressing Bluetooth in the app pauses AUX priority until you press AUX again.

**Why does the gain slider go to 40 when the ZK-502MT stops at 30?**\
Higher values are accepted but do nothing; the longer range is for other models. You can set a lower limit in the settings.

**Why did the amp restart after renaming it?**\
The firmware restarts to apply a new name or pairing code. Remove the old entry from your phone's or computer's Bluetooth list and pair again.

**Why does changing the beep play a sound?**\
The beep is the amp's startup and Bluetooth connect/disconnect sounds. Changing it plays one as a test, which briefly interrupts the music.

**Can the app show which device is connected for audio?**\
No, only whether one is. The amp doesn't report which.

**Why does the amp start on Bluetooth with the AUX cable plugged in?**\
It doesn't remember AUX after power-on. Replug the cable or press AUX in the app. AUX priority only helps while the app is open and connected; the [ESP32 bridge](#always-on-the-esp32-bridge-for-home-assistant) keeps it working all the time.

**Why does the equalizer do nothing on AUX?**\
It only affects Bluetooth audio.

**Why are my EQ changes ignored after power-on?**\
The EQ is locked to Normal until the amp has played something over Bluetooth once. The app tells you and offers "Try again". The EQ also resets to Normal on every power-on.

**What doesn't work on the ZK-502MT?**\
Lights, bass and treble (the knobs on the board are analog), the DSP screen, USB and SD playback, and firmware updates.

## Other models

The official app covers several Wuzhi boards. This app was built and tested on a ZK-502MT. Other models with the same Bluetooth module will probably connect and partly work.

**If the app can't find or connect to your board, check the Bluetooth chip.** The tested board has a Jieli chip marked `JL AS24BP0Q237-25A4`, most likely an AC6925A; the part after the dash (`-25A4`) is what matters. Older versions of the ZK-502MT are said to use a different chip (forum posts mention a TD5182A). Boards without a Jieli chip won't work with this app.

If you have another model, the [protocol logger](docs/logger.md) (linked at the bottom of the app's settings) shows what your amp reports. Please open an issue with a log; it's how support for more models gets added if somebody feels like doing a PR.

## Privacy

Everything stays in your browser: profiles, settings and the activity log. The app makes no network requests after it has loaded, and it works offline once installed.

## Clean-room implementation

This project contains no code, images or other material from the official app. It was written from a protocol description (interoperability facts only: byte layouts and commands) and from testing on a real amp. See [docs/](docs/) for the protocol description, the test results, and how the knowledge was gathered.

Not affiliated with Wuzhi or Jieli.

## For developers

See [docs/development.md](docs/development.md). In short: `npm install`, `npm run dev`, `npm test`.

## License

MIT, see [LICENSE](LICENSE).
