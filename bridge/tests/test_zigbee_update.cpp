// The board's side of an update over Zigbee: it has to get the firmware out of the update file again,
// whatever size the blocks have. How to run it: bridge/docs/development.md
#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>

#include "update_file.h"

static std::string read(const char *path) {
  std::ifstream file(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(file), {}};
}

// An answer from the server with the block at this position.
static bool expects(const esphome::zigbee_ota::UpdateFile &update, uint32_t offset, uint8_t status = 0) {
  const uint8_t answer[] = {status, 0x1B, 0x13, 0x4B, 0x5A, 201, 0, 0, 0, static_cast<uint8_t>(offset),
                            static_cast<uint8_t>(offset >> 8), static_cast<uint8_t>(offset >> 16),
                            static_cast<uint8_t>(offset >> 24), 50};
  return update.expects(answer, sizeof(answer));
}

// What the board writes to its flash, or nothing if it refuses the file.
static std::string receive(std::string file, size_t block, size_t lost_block = SIZE_MAX) {
  esphome::zigbee_ota::UpdateFile update(file.size());
  std::string firmware;
  for (size_t offset = 0; offset < file.size(); offset += block) {
    if (offset / block == lost_block) continue;
    auto *data = reinterpret_cast<uint8_t *>(&file[offset]);
    size_t len = std::min(block, file.size() - offset);
    const uint32_t next = offset + len;
    if (!update.take(offset, data, len)) return "";
    if (expects(update, offset) || !expects(update, next)) return "";  // the same block again, and the next one
    firmware.append(reinterpret_cast<char *>(data), len);
  }
  return update.complete() ? firmware : "";
}

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  const std::string firmware = read(argv[1]), file = read(argv[2]);
  bool ok = !firmware.empty();
  for (size_t block : {1, 50, 61, 62, 63, 100, 223}) ok = ok && receive(file, block) == firmware;
  ok = ok && receive(file, 50, 1000).empty();                    // a block in the middle is lost
  ok = ok && receive(file, 50, (file.size() - 1) / 50).empty();  // the last one is lost
  ok = ok && receive(file + "x", 50).empty();                    // longer than its header says
  ok = ok && receive(firmware, 50).empty();                      // no update file
  ok = ok && expects(esphome::zigbee_ota::UpdateFile(100), 50, 0x97);  // no block, but "wait"
  std::puts(ok ? "Zigbee update file OK" : "FAIL");
  return ok ? 0 : 1;
}
