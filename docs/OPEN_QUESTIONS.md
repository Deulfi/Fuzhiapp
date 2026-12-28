# Open questions

What nobody has found out yet. When a question is answered, the result goes to [PROTOCOL.md](PROTOCOL.md) or [HARDWARE.md](HARDWARE.md) and the entry goes away. Numbers are not reused. Redact Bluetooth addresses and serial-like strings: this file is public.

## ZK-502MT: protocol

- **S6: does the EQ take the full ±12 dB?** ±8 dB reads back exactly. The app allows ±12 like the vendor app. To do: set +12 and −12 and read them back.
- **E1: why does the amp refuse EQ presets after power-on?** Seen in two logs, after every power cycle, on any source. Switching to Bluetooth doesn't help, playing Bluetooth audio does (PROTOCOL.md §6.3).
- **D9: what do the other bits of SysInfo attr 2 mean?** Only byte 0, bit 4 (AUX cable) was ever set. A USB stick changed nothing.
- **C5: what is SysInfo attr 0?** It reads about 50 on an amp without a battery, and varied between 49 and 51 in some reads. Perhaps the supply voltage.
- **C6: which byte order does the EDR address in target-info type 2 have?** Not checked.
- **C7: what does "2203" in the model reply mean?** Perhaps a build date.
- **C8: what do the bits of the feature map (`0x02`) mean, and what is function `0x16` ("low power")?** The ZK-502MT answers `ff ff ff ff` and no attributes, which tells nothing.
- **C9: do Restore and SetADVInfo do anything?** Both write (PROTOCOL.md §6.5 and §9.2). Not tried.

## ZK-502MT: board

- **A15: why does plugging in a USB stick crash the amp, and does the firmware have USB host enabled at all?** The amp never detected a stick (HARDWARE.md §4). The crash could come from the power, the data lines or a loose connection. A USB meter showed no clear voltage drop, but it is too slow for a short dip. If the board uses pins 4 and 5 for something else, a USB device would upset that.
- **H1: do the USB pads go to pins 4 and 5, and pin 24 to the crystal?** Expected from the pinout, not measured.
- **H2: does download mode work on this board, and can the flash be read?** Only documentation was read. The protocol after entry and PC tools for the flash are not documented yet.
- **H3: do older boards have a TD5182A?** Only forum posts say so.

## Browsers

- **T2: does Android need BLE bonding, and does it split notifications?** On Windows neither happened: no pairing prompt, and an 82-byte reply came in one piece.
- **P1: does Reconnect work in Brave on Android?** It once failed with "no longer in range" while a page reload reconnected at once, probably because of a stale device object. The app now fetches a fresh one from `getDevices()` and backs off when `watchAdvertisements()` is missing. Not tested since.
- **P2: does Android drop the link in the background?** Not tested.

## Bridge

- **B1: does "Amp power after restart" work after a real power cut?** It was only tried with restarts that counted as power cuts.
- **B2: does the amp stay on through a restart of the C3 bridge?** The C3 has the same change as the C6 and builds, but was not tried.
- **B3: why does the speed of a Zigbee update differ from one start of the board to the next?** The same part took 40 or 51 s without Bluetooth and 50 to 70 s with it. One evening 7 % of the blocks got lost for 15 minutes, until the board was restarted.

- **B4 (idea): could the bridge set the pairing code?** It could keep phones from pairing while the amp is on AUX, with a button that opens pairing. The amp restarts after each change.

## Other Wuzhi models

These need an amp with the feature. The ZK-502MT has none of them.

- **S1: which value of attr `0x0B` is bass and which is treble, and what is the range?**
- **D2: which frequencies do the crossover indices stand for?**
- **D3: are the DSP EQ (`0x0B` frame) and the standard EQ (attr 4) the same stage?**
- **D4: what is the "DSP mode", and is it what `AA 02 0F n 55` sets?**
- **D10: does `AA 01 0B 55` pair two amps as a stereo pair?**
- **D11: what is the unit of the fast-forward step (function 1, cmd 6/7)?**
- **D12: how is target-info type 19 (supported functions) laid out?**
- **D13: do source pushes use 2 for USB and 4 for the sound card, and are the types 4, 8 and 16 of attr `0x10` as guessed?**
