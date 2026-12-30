#pragma once

#include "esphome/core/defines.h"
#ifdef USE_ESP32

#include <atomic>

#include "esphome/components/ota/ota_backend_factory.h"
#include "esphome/components/zigbee/zigbee_esp32.h"
#include "ezbee/zcl/zcl_core.h"
#include "ezbee/zcl/cluster/ota_upgrade.h"
#include "report_watch.h"
#include "update_file.h"

namespace esphome::zigbee_ota {

// Updates over Zigbee: the update client of Espressif's Zigbee library, which ESPHome doesn't use,
// with ESPHome's own code to write the flash.
class ZigbeeOta : public ota::OTAComponent {
 public:
  ZigbeeOta();
  void setup() override;
  void loop() override;
  void dump_config() override;
  void set_zigbee(zigbee::ZigbeeComponent *zigbee) { this->zigbee_ = zigbee; }

  // In the Zigbee task.
  bool is_repeated(const ezb_zcl_raw_frame_t &answer) const;
  ezb_zcl_status_t on_progress(const ezb_zcl_ota_upgrade_client_progress_message_t &message);
  void on_report_sent(bool acknowledged);

 protected:
  void ask_();
  ezb_zcl_status_t fail_(const char *why, ezb_zcl_status_t status);
  void stop_();

  ota::OTABackendPtr backend_;  // only while an update is running
  UpdateFile file_;
  ezb_address_t server_{};
  uint8_t server_endpoint_{0};
  uint32_t version_{0};
  uint32_t size_{0};
  uint32_t log_at_{0};
  std::atomic<uint32_t> last_block_{0};  // millis(), 0 while no update is running
  bool verified_{false};

  zigbee::ZigbeeComponent *zigbee_{nullptr};
  std::atomic<uint32_t> joined_at_{0};
  ReportWatch report_watch_;
};

}  // namespace esphome::zigbee_ota

#endif  // USE_ESP32
