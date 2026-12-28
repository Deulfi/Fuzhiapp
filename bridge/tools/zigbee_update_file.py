"""Makes the update file for Zigbee2MQTT or ZHA out of the C6 firmware (the .ota.bin file).

python tools/zigbee_update_file.py <firmware.ota.bin> <update file> [<download address> <list>]

With the last two, it also writes the list in which Zigbee2MQTT looks for new versions.
"""

import hashlib
import json
from pathlib import Path
import struct
import sys

MODEL = "wuzhi-amp"  # "model" under "zigbee:" in the YAML
MARK = b"ZIGBEE_OTA:\0"  # FILE_ID in bridge/components/zigbee_ota/zigbee_ota.cpp

firmware = Path(sys.argv[1]).read_bytes()
# Every app has this number here. The factory file starts with the bootloader instead.
if firmware[32:36] != b"\x32\x54\xcd\xab" or firmware.count(MARK) != 1:
    sys.exit("This is not the .ota.bin file of a firmware with zigbee_ota.")
manufacturer, image_type, version = struct.unpack_from(
    "<HHI", firmware, firmware.index(MARK) + len(MARK)
)

# Zigbee's header, then one element with the firmware; bridge/components/zigbee_ota/update_file.h reads them.
size = 56 + 6 + len(firmware)
header = struct.pack(
    "<IHHHHHIH32sI", 0x0BEEF11E, 0x0100, 56, 0, manufacturer, image_type, version, 2, MODEL.encode(), size
)
update = header + struct.pack("<HI", 0, len(firmware)) + firmware
Path(sys.argv[2]).write_bytes(update)
print(f"Version {version}, {size} bytes")

if len(sys.argv) > 3:
    entry = {
        "fileName": Path(sys.argv[2]).name,
        "fileVersion": version,
        "fileSize": size,
        "url": sys.argv[3],
        "imageType": image_type,
        "manufacturerCode": manufacturer,
        "sha512": hashlib.sha512(update).hexdigest(),
        "modelId": MODEL,
    }
    Path(sys.argv[4]).write_text(json.dumps([entry], indent=2) + "\n")
