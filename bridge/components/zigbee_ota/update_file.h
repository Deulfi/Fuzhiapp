#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace esphome::zigbee_ota {

// A Zigbee update file as bridge/tools/zigbee_update_file.py makes it: header, then one element with the
// firmware. It arrives in blocks; take() cuts the firmware out of them.
class UpdateFile {
 public:
  explicit UpdateFile(uint32_t size = 0) : size_(size) {}

  // Moves data and len to the part of this block that is firmware (len can become 0).
  // False: a block is missing, or this is no such file.
  bool take(uint32_t offset, uint8_t *&data, size_t &len) {
    if (offset != this->received_ || len > this->size_ - this->received_) return false;
    for (; len > 0 && this->received_ < HEAD_SIZE; data++, len--) {
      this->head_[this->received_++] = *data;
      if (this->received_ == HEAD_SIZE && !this->head_ok_()) return false;
    }
    this->received_ += len;
    return true;
  }
  // Is this answer from the server the next block? An answer without a block also counts.
  bool expects(const uint8_t *answer, size_t len) const {
    return len < 13 || answer[0] != 0 || read_le32_(answer + 9) == this->received_;
  }
  bool complete() const { return this->received_ == this->size_ && this->size_ > HEAD_SIZE; }

 protected:
  static constexpr size_t HEADER_SIZE = 56;
  static constexpr size_t HEAD_SIZE = HEADER_SIZE + 6;  // the element starts with its type and length

  static uint32_t read_le32_(const uint8_t *p) {
    return p[0] | p[1] << 8 | p[2] << 16 | static_cast<uint32_t>(p[3]) << 24;
  }
  bool head_ok_() const {
    static const uint8_t MAGIC[] = {0x1E, 0xF1, 0xEE, 0x0B};
    const uint8_t *h = this->head_, *element = h + HEADER_SIZE;
    return memcmp(h, MAGIC, sizeof(MAGIC)) == 0 && (h[6] | h[7] << 8) == HEADER_SIZE &&
           (element[0] | element[1] << 8) == 0 && read_le32_(element + 2) == this->size_ - HEAD_SIZE;
  }

  uint32_t size_;
  uint32_t received_{0};
  uint8_t head_[HEAD_SIZE]{};
};

}  // namespace esphome::zigbee_ota
