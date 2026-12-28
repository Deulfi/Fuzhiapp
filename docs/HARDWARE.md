# Wuzhi ZK-502MT: chip, board and firmware files

The Bluetooth chip on the amp board, how the amp identifies itself, and what is known about firmware files. The tags [V], [D], [I] and "tested" are explained in [PROTOCOL.md](PROTOCOL.md). *Unverified* means not measured on the board.

## 1. Chip

Marking: `JL AS24BP0Q237-25A4`. This is most likely a JieLi AC6925A with 4 Mbit (512 KB) of flash [I].

JieLi markings have a serial number before the dash and a part number after it.

| Field | Value | Meaning |
|---|---|---|
| Prefix | `AS` | AB/AC/AD/AS; no meaning for the ID |
| Year | `24` | made in 2024 |
| Lot | `BP0Q237` | lot number |
| Series | `25` | AC69**25** |
| Variant | `A` | AC6925**A** |
| Flash | `4` | 4 Mbit of built-in flash |

Evidence:

- In kagaimiq's table of chip markings, the chips ending in `-25A4` (`AC19AP1S079-25A4`, `AC20BP09548-25A4`) are both AC6925A.
- Chips with the `AS` prefix follow the same pattern: `AS20BP03306-25C4` = AC6925C, `AS21BP0B847-65A4` = AC6965A.
- The AC6925A comes only in QSOP24 (24 pins on two sides), and this package matches. An AC6925**B** also exists in QSOP24; it has 12 GPIOs, the AC6925A has 11.
- The amp reports SDK type 0, the AC692x family (6.1), and the vendor app uses its "692" code path to rename it [D].
- The vendor app's update file name, `updata.bfu`, is the AC692x container format.

No page lists this exact marking. Forum posts mention a "TD5182A" on older boards. That is not confirmed, and it could be another part, such as the amplifier IC [I].

Data of the AC6925A:

- AC692x family ("BR17") from Zhuhai JieLi Technology. The earliest datasheet found (V1.0) is dated 2018-04-20.
- 32-bit RISC CPU, up to 160 MHz, with DSP instructions
- Bluetooth 5.0 (BR/EDR/BLE)
- Stereo DAC, FM radio input, full-speed USB, 11 GPIOs
- VBAT 2.2–5.5 V, VDDIO 2.2–3.6 V (3.3 V logic)
- −20 to +70 °C
- 24 MHz crystal (Y1 on this board)

## 2. Pinout (QSOP24) and traced connections

The connections are on the top side, traced from photos. Pins without an entry have no visible trace there and probably go through vias to the back.

| Pin | Name | Function | Connected to |
|---|---|---|---|
| 1 | PC5 | GPIO (SD1 clock, SPI1, UART2, I²C) | |
| 2 | PC4 | GPIO (SD1 command, SPI1, UART2) | |
| 3 | PC3 | GPIO | |
| 4 | USBDM | USB D−, also firmware download | |
| 5 | USBDP | USB D+, also firmware download | |
| 6 | PA0/PA4 | GPIO (two internal pins on one leg) | |
| 7 | DACR | right audio output | C11 (output capacitor) |
| 8 | DACL | left audio output | C10 (output capacitor) |
| 9 | DACVDD | power for the audio section | right capacitor of the pair next to C24 |
| 10 | VCOM | audio reference voltage (capacitor only) | left capacitor of the pair next to C24 |
| 11 | DACVSS | audio ground | short trace |
| 12 | VDDIO | 3.3 V power for the pins | C25 |
| 13 | PB5 | GPIO | |
| 14 | PB4 | GPIO | via to the back |
| 15 | PB3 | GPIO | via to the back |
| 16 | PB1 | GPIO | |
| 17 | PB0 | GPIO | |
| 18 | VBAT | main power input (2.2–5.5 V) | C43 |
| 19 | BT_AVDD | Bluetooth power (decoupling capacitor only) | capacitor on the left |
| 20 | BT_RF | antenna | L5 → ANT (zigzag antenna on the PCB) |
| 21 | FMIP | FM antenna input | |
| 22 | VSSIO | ground | via |
| 23 | BT_OSCI | crystal in | |
| 24 | BT_OSCO | crystal out | probably crystal Y1 (*unverified*) |

Pins 4 and 5 can also be UART1, I2C, SPI2 or an ADC input.

## 3. Chip orientation

The dot that marks pin 1 is at the bottom right when the chip text reads from bottom to top.

- Right row: pins 1 → 12, bottom to top
- Left row: pins 13 → 24, top to bottom

The layout confirms it: pins 23 and 24 sit next to the crystal Y1, and pin 20 faces the antenna circuit (L5, C46, C43).

## 4. USB pads

Above the chip is an unpopulated 4-pad footprint labelled `− D− D+ +`. D− should go to pin 4 and D+ to pin 5 (*unverified*).

Tested on 2026-11-22 with a USB socket soldered to the pads. The stock firmware doesn't detect a USB stick:

- Without a stick, reading the Music function (`07 01`) answers status 01. `AA 02 08 02 55` is acknowledged with `AA 02 08 80 55` and `0E FF 01` returns status 00, but the source stays on AUX.
- With a stick in, SysInfo attr 2 still shows only the AUX cable and nothing is pushed. Switching to Music or USB cuts the sound, then the amp falls straight back to AUX.
- Plugging a stick in while the amp runs sometimes crashes it. It stops answering within about 2 s and the link drops 5–10 s later. After reconnecting (about 12 s) it is still on AUX with the same gain. A cold boot would start on Bluetooth, so this looks like a link failure or a partial reset.
- A USB meter in line shows no clear voltage drop, but it is too slow to show a short dip.
- Booting with the stick already in works. The voltage wobbles and then recovers.

## 5. Firmware download mode

From kagaimiq's documentation of JieLi chips. Not tested on this board.

The chip's boot ROM has a USB bootloader on pins 4 and 5. It starts when booting from flash fails, or when the chip receives a signal called USB_KEY:

- The key is the 16-bit value `0x16EF`, sent MSB first.
- D+ is the clock and D− the data. The chip reads data on the rising edge of D+.
- The clock is about 50 kHz and no faster, because the chip reads the key in software.
- Repeat the key until the chip answers by pulling both lines low for about 1–2 ms. Then stop sending and hand the bus over to the PC.
- The chip turns on pulldowns of about 15 kΩ once it receives the key. The lines need external pullups of 4.7 kΩ or lower; a weak built-in pullup can read as a false answer.
- Right after entering download mode, the chip sets its clock from the 1 ms USB timing pulses on the bus. Other full-speed or low-speed devices on the same hub can disturb that, and the chip then resets into its normal firmware. A separate USB 2.0 hub or a free host port avoids this.

Other ways in are a UART_KEY signal over the serial pins, and the ISP method.

## 6. How the amp identifies itself

The full GetTargetInfo reply is in [PROTOCOL.md §5](PROTOCOL.md#gettargetinfo-response-d). Its firmware version, VID/PID and project code are empty on this amp, and its bootloader version changes between connections. The SDK type and the model query are what remains.

### 6.1 SDK type (target-info type 6) [D]

One byte. The SDK's table:

| Value | Family / product |
|---|---|
| 0 | AC692x, AI soundbox (the ZK-502MT, tested) |
| 1 | AC692x, standard soundbox |
| 2 | AC693x, TWS headset |
| 3 | AC695x, charging case |
| 4 | AC697x, TWS headset |
| 5 | AC696x, soundbox |
| 6 | AC696x, TWS soundbox |
| 7 | AC695x, sound card |
| 8 | AC695x, watch |

It gives a family at best, not a part number, and the vendor firmware may not report it accurately.

### 6.2 Model query (tested)

Send `AA 01 01 55` in opcode `0xFF`. The amp answers with a pushed `0xFF` frame:

```
aa 12 01 | 30 30 32 | 30 31 30 | 32 32 30 33 | 01 08 00 04 01 08 | 55
          "002"      "010"      "2203"         6 raw bytes
```

The length byte in this reply is one higher than its real size.

| Field | Meaning |
|---|---|
| "002" | Product code. The app reads it as a number and picks its controls from it ([PROTOCOL.md §10](PROTOCOL.md#10-product-codes-and-features-of-other-wuzhi-products-d)) [D] |
| "010" | Firmware revision. The app shows "V" + field 1 + "." + field 2 without leading zeros = "V002.10", which matches its settings screen [D] |
| "2203" | Possibly a build date (2022-03) [I] |
| 6 bytes | Read as one digit per byte: 180418. The app compares them with exactly that number as an authenticity check, but only for one other product [D] |

## 7. Firmware files

This project has no firmware updates and doesn't link to vendor firmware.

The vendor app has these files in its update table [D]:

| Product code | Firmware file | Version manifest |
|---|---|---|
| 5 | `WZ100.ufw` | `Wuzhi_Audio_Firmware_WZ100.json` |
| 101 | `WZ101.ufw` | `…_WZ101.json` |
| 103 | `WZ103.ufw` | `…_WZ103.json` |
| 104 | `WZ104.ufw` | `…_WZ104.json` |
| 105 | `WZ105.ufw` | `…_WZ105.json` |
| 107 | `WZ107.ufw` | `…_WZ107.json` |
| 200 | `WZ200.ufw` | `…_WZ200.json` |

None of them is for the ZK-502MT (product code 2). Never flash one of them: a wrong image can brick the amp.

- When the product code matches nothing, the app's download routine falls back to `WZ100.ufw` [D].
- The files are built with Jieli's AC695N soundbox SDK for about 1 MB of flash. The AC6925A has 512 KB and uses the older AC692x SDK.
- Never put one on a USB stick for this amp. The AC695N builds look for `*.ufw` files on a stick at boot and flash them.
- `.ufw` is Jieli's update package. The app ships an OTA authentication library and the SDK checks an "upgrade key", so a file may only flash with the right key and flow. Not investigated.
- No command was found that reads the amp's own firmware. The SDK's flash-read operations are for an external flash chip.

What the files say about behaviour (looked at on 2026-11-22; only behaviour and constants were recorded, no code). It describes the AC695N builds, not the ZK-502MT:

- The volume ceiling of 30 is a stored setting (`max_vol`), not a fixed limit. A `vol_sync` setting also exists, so some builds push knob changes.
- `AA 02 08 80 55` after a source select is most likely a plain ack.
- They keep volume and EQ in flash. The ZK-502MT doesn't keep the EQ.

## Sources

- [kagaimiq: JieLi chip markings](https://kagaimiq.github.io/jielie/chips/chip-marks.html)
- [kagaimiq: USB_KEY](https://kagaimiq.github.io/jielie/isp/usb/usb-key.html)
- [kagaimiq: JieLi ISP overview](https://kagaimiq.github.io/jielie/isp/)
- [AC6925A datasheet V1.0 (yunthinker mirror)](https://www.yunthinker.com/static/upload/file/20250102/1735803449525164.pdf)
- [JLCPCB: AC6925A (QSOP-24)](https://jlcpcb.com/partdetail/JLCPCBAssembly-AC6925A/C2844256)
