# Switching the amp's power

Optional hardware: a relay or MOSFET that switches the amp's supply, and a push button or touch module to toggle it. The ready-made firmware supports both. In Home Assistant, enable Amp power, Amp power button and "Amp power after restart" on the device page; over Wi-Fi they are disabled at first. The button works either way.

## Wiring

| Signal | ESP32-C3 | ESP32-C6 |
|---|---|---|
| Relay or MOSFET driver, on while the pin is high | GPIO4 | GPIO2 |
| Button | GPIO5 | GPIO3 |
| The ready-made firmware expects | push button to GND | touch module (TTP223), pin high while touched |

- Power the board from before the relay, or it switches itself off.
- The relay pin goes high after the first start, so don't connect anything else to it.
- Don't connect USB while the amp's supply feeds the board: both feed the 5V pin.

### Other pins or parts

In the ready-made firmware you can change this in Home Assistant after enabling the entities, on the control page, or in Zigbee2MQTT. ZHA shows [numbers instead of names](zigbee.md#entities).

1. Set what differs: **Relay pin**, **Relay on at** (High or Low), **Button pin**, **Button type**. Pick None for a pin you don't use.
2. Press **Apply pins**. The amp turns off and the board restarts.
3. Turn Amp power on again. With None as the relay pin, that isn't needed.

The lists only have pins that are safe on the board's chip. The settings survive updates. If you go back to version 0.2.3 or older, the relay and button are on the pins in the table again, so check the wiring first.

### MOSFET instead of a relay

- **Switch the plus line (high side), not the minus line.** The amp's ground is also connected through the AUX cable. With the minus line cut, the supply current can flow back through that cable and the player or PC. That can keep the amp on or damage something.
- Many cheap MOSFET boards switch the minus line. So do the common mini modules with three pads (source, drain, gate) and an N-channel MOSFET such as the HYG038N03. Those also need about 5 V at the gate, and the board only gives 3.3 V.
- A P-channel MOSFET on the plus line needs a small driver transistor, because 3.3 V can't switch it off at 9 to 24 V. Its gate also needs protection: most allow only 20 V between gate and source. A ready-made high-side switch avoids both.
- Size it for the amp's supply voltage and at least the current of its adapter, with headroom for the inrush into the amp's capacitors.
- Put a 10 kOhm resistor from the control pin to GND, so the amp stays off while the board starts.

## Amp power

- **Off** sends the amp to standby first and cuts the power about 0.7 s later. Without standby the amp pops loudly. If it doesn't answer, the power goes off after 2 s.
- Standby needs the connection to the amp. Without it (Auto-connect off, another app holds the amp, or an update is running), the power goes off at once and the amp pops.
- **The power stays off for at least 5 s.** After a shorter break the amp only wakes up halfway and ignores the source. If you turn it on sooner, Amp power shows on and the amp follows a few seconds later.
- While the power is off, the bridge doesn't look for the amp.
- In automations, use Amp power. In your own config, never switch the relay itself.

## Amp power after restart

This setting is for when the board itself had no power: Last state (default), On or Off. The relay stays off until the board has started, well under a second, and is then set. The first start with Last state turns it on.

If only the board restarts, for example after an update, the amp stays on or off as it was. The bridge is back after about 10 seconds.
