#pragma once

#include <cstdint>

namespace esphome::zigbee_ota {

// Some routers take the board in, but don't pass its messages on: commands arrive, reports don't. ESPHome
// only watches the link to the router, so this would last until the next restart. The library picks a
// router again when the board starts, mostly another one.
class ReportWatch {
 public:
  // Call with the result of every report. joined_at: when the board joined last. restarts: how many this has
  // asked for in a row, it has to survive a restart. True: restart now.
  bool restart_after(bool acknowledged, uint32_t now, uint32_t joined_at, uint8_t &restarts) {
    if (joined_at != this->joined_at_) {
      this->joined_at_ = joined_at;
      this->works_ = false;
      this->failed_ = 0;
    }
    if (now - joined_at < SETTLE_MS) return false;  // can still be about the router before
    if (acknowledged) {
      this->works_ = true;  // later failures are not this router's: the coordinator is off, for example
      restarts = 0;
    }
    if (this->works_ || ++this->failed_ < MAX_FAILED || restarts >= MAX_RESTARTS) return false;
    this->failed_ = 0;
    restarts++;
    return true;
  }

 protected:
  static constexpr uint32_t SETTLE_MS = 60000;  // then the config sends all values once
  static constexpr uint8_t MAX_FAILED = 8;
  static constexpr uint8_t MAX_RESTARTS = 3;  // for when the coordinator is off

  uint32_t joined_at_{0};
  uint8_t failed_{0};
  bool works_{false};
};

}  // namespace esphome::zigbee_ota
