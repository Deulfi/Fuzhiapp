// The board's side of an update over Zigbee: it has to get the firmware out of the update file again,
// whatever size the blocks have. How to run it: docs/development.md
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

// What the board writes to its flash, or nothing if it refuses the file.
static std::string receive(std::string file, size_t block, size_t lost_block = SIZE_MAX) {
  esphome::zigbee_ota::UpdateFile update(file.size());
  std::string firmware;
  for (size_t offset = 0; offset < file.size(); offset += block) {
    if (offset / block == lost_block) continue;
    auto *data = reinterpret_cast<uint8_t *>(&file[offset]);
    size_t len = std::min(block, file.size() - offset);
    if (!update.take(offset, data, len)) return "";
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
  std::puts(ok ? "Zigbee update file OK" : "FAIL");
  return ok ? 0 : 1;
}
