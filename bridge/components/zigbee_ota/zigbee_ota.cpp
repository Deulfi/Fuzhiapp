#include "zigbee_ota.h"
#ifdef USE_ESP32

#include <cinttypes>

#include "esphome/core/application.h"
#include "esphome/core/log.h"
#include "esp_attr.h"
#include "esp_zigbee.h"
#include "ezbee/af.h"
#include "ezbee/zcl/cluster/custom.h"
#include "ezbee/zcl/cluster/ota_upgrade_desc.h"

namespace esphome::zigbee_ota {

static const char *const TAG = "zigbee_ota";
static const uint8_t ENDPOINT = 1;
static const uint8_t MAX_BLOCK_SIZE = 50;       // Zigbee2MQTT's default; 64 bytes don't fit into one Zigbee message
static const uint32_t RESTART_DELAY_MS = 1000;  // so that Bluetooth can disconnect first
static const uint32_t STALLED_MS = 30000;       // the library itself gives up after 20 s without an answer

// bridge/tools/zigbee_update_file.py looks for this in the firmware, so that the update file always says
// what is in it. The manufacturer is Espressif's code, the image type is only used by this project.
static const struct {
  char mark[12];
  uint16_t manufacturer;
  uint16_t image_type;
  uint32_t version;
} FILE_ID = {"ZIGBEE_OTA:", 0x131B, 0x5A4B, ZIGBEE_OTA_VERSION};

// Restarts by ReportWatch, over a restart. Random after a power cut, hence the mark.
static const uint32_t RESTARTS_MARK = 0x5A4B0000;
static RTC_NOINIT_ATTR uint32_t marked_restarts;

static ZigbeeOta *component;
static ezb_zcl_core_action_callback_t esphome_handler;

static void on_action(ezb_zcl_core_action_callback_id_t id, void *message) {
  if (id == EZB_ZCL_CORE_OTA_UPGRADE_CLIENT_PROGRESS_CB_ID) {
    auto *progress = static_cast<ezb_zcl_ota_upgrade_client_progress_message_t *>(message);
    progress->out.result = component->on_progress(*progress);
  } else if (id == EZB_ZCL_CORE_OTA_UPGRADE_QUERY_NEXT_IMAGE_RSP_CB_ID) {
    // The library itself checks manufacturer, image type and version.
    static_cast<ezb_zcl_ota_upgrade_query_next_image_rsp_message_t *>(message)->out.result = EZB_ZCL_STATUS_SUCCESS;
  } else {
    esphome_handler(id, message);
  }
}

// The library (2.0.5) repeats a request if its confirmation got lost, and then the same block comes
// twice. It takes every block for the one it waits for and would leave out the next one: it must not
// see the second.
static bool on_frame(const ezb_zcl_raw_frame_t *frame) {
  const ezb_zcl_cmd_hdr_t &header = *frame->header;
  return header.cluster_id == EZB_ZCL_CLUSTER_ID_OTA_UPGRADE && (header.fc & 3) == 1 &&  // no general command
         header.cmd_id == EZB_ZCL_CMD_OTA_UPGRADE_IMAGE_BLOCK_RESPONSE_ID && component->is_repeated(*frame);
}

ZigbeeOta::ZigbeeOta() { component = this; }

void ZigbeeOta::setup() {
  this->set_timeout(60 * 1000, [this]() { this->ask_(); });
  this->zigbee_->add_on_join_callback([this](bool) { this->joined_at_ = millis(); });  // after a rejoin too
}

void ZigbeeOta::dump_config() { ESP_LOGCONFIG(TAG, "Updates over Zigbee: this is version %d", ZIGBEE_OTA_VERSION); }

void ZigbeeOta::loop() {
  // When the server stops an update, the library (2.0.5) reports nothing and refuses all further ones.
  const uint32_t last_block = this->last_block_;
  if (last_block == 0 || millis() - last_block < STALLED_MS || !esp_zigbee_lock_acquire(10 / portTICK_PERIOD_MS)) return;
  this->fail_("stopped by the server", EZB_ZCL_STATUS_ABORT);
  esp_zigbee_lock_release();
}

// Zigbee2MQTT looks for a new version when the board asks, but at most once a day.
void ZigbeeOta::ask_() {
  this->set_timeout(12 * 60 * 60 * 1000, [this]() { this->ask_(); });
  if (this->last_block_ != 0 || !esp_zigbee_lock_acquire(100 / portTICK_PERIOD_MS)) return;
  ezb_zcl_ota_upgrade_query_next_image_req_cmd_t query{};
  query.cmd_ctrl.dst_addr.addr_mode = EZB_ADDR_MODE_SHORT;  // and 0, the coordinator
  query.cmd_ctrl.dst_ep = 1;
  query.cmd_ctrl.src_ep = ENDPOINT;
  query.payload.manuf_code = FILE_ID.manufacturer;
  query.payload.image_type = FILE_ID.image_type;
  query.payload.file_version = FILE_ID.version;
  ezb_zcl_ota_upgrade_query_next_image_cmd_req(&query);
  esp_zigbee_lock_release();
}

bool ZigbeeOta::is_repeated(const ezb_zcl_raw_frame_t &answer) const {
  if (this->backend_ == nullptr || this->file_.expects(answer.payload, answer.payload_length)) return false;
  ESP_LOGD(TAG, "Ignoring a repeated block");
  return true;
}

ezb_zcl_status_t ZigbeeOta::on_progress(const ezb_zcl_ota_upgrade_client_progress_message_t &message) {
  const auto &in = message.in;
  switch (in.progress) {
    case EZB_ZCL_OTA_UPGRADE_PROGRESS_START:
      this->stop_();
      this->server_ = in.header->src_addr;
      this->server_endpoint_ = in.header->src_ep;
      this->version_ = in.start.file_version;
      this->size_ = in.start.image_size;
      this->log_at_ = 0;
      this->last_block_ = millis();
      this->file_ = UpdateFile(this->size_);
      this->backend_ = ota::make_ota_backend();
      ESP_LOGI(TAG, "Update to version %" PRIu32 ", %" PRIu32 " bytes", this->version_, this->size_);
      // ESPHome closes its Bluetooth connections and stops scanning on this: both take radio time from Zigbee.
      this->notify_state_deferred_(ota::OTA_STARTED, 0.0f, 0);
      if (this->backend_->begin(this->size_) != ota::OTA_RESPONSE_OK)
        return this->fail_("can't write the flash", EZB_ZCL_STATUS_ABORT);
      break;
    case EZB_ZCL_OTA_UPGRADE_PROGRESS_RECEIVING: {
      uint8_t *data = in.receiving.block;
      size_t len = in.receiving.block_size;
      if (this->backend_ == nullptr) return EZB_ZCL_STATUS_ABORT;
      this->last_block_ = millis();
      if (!this->file_.take(in.receiving.file_offset, data, len))
        return this->fail_("a block is missing or the file is wrong", EZB_ZCL_STATUS_ABORT);
      if (len > 0 && this->backend_->write(data, len) != ota::OTA_RESPONSE_OK)
        return this->fail_("can't write the flash", EZB_ZCL_STATUS_ABORT);
      if (in.receiving.file_offset >= this->log_at_) {
        ESP_LOGI(TAG, "%" PRIu32 " of %" PRIu32 " bytes", in.receiving.file_offset, this->size_);
        this->log_at_ += this->size_ / 10;
      }
      break;
    }
    case EZB_ZCL_OTA_UPGRADE_PROGRESS_CHECK:
      // end() checks the firmware's checksum and makes the board start it from now on.
      if (this->backend_ == nullptr || !this->file_.complete() || this->backend_->end() != ota::OTA_RESPONSE_OK)
        return this->fail_("the firmware is damaged", EZB_ZCL_STATUS_INVALID_IMAGE);
      this->backend_.reset();
      this->last_block_ = 0;
      this->verified_ = true;
      break;
    case EZB_ZCL_OTA_UPGRADE_PROGRESS_FINISH:
    case EZB_ZCL_OTA_UPGRADE_PROGRESS_ABORT:
      // ABORT also comes if the server doesn't answer the message that the update is complete.
      if (!this->verified_) return this->fail_("no answer from the server", EZB_ZCL_STATUS_ABORT);
      this->defer([this]() {
        ESP_LOGI(TAG, "Update done, restarting");
        // Again: if the amp was switched on during the update, the bridge is connected to it.
        this->notify_state_(ota::OTA_STARTED, 0.0f, 0);
        this->notify_state_(ota::OTA_COMPLETED, 100.0f, 0);
        this->set_timeout(RESTART_DELAY_MS, []() { App.safe_reboot(); });
      });
      break;
    default:
      break;
  }
  return EZB_ZCL_STATUS_SUCCESS;
}

// Tells the server and gets the library ready for the next update. The library itself would report
// success even after a failed check.
ezb_zcl_status_t ZigbeeOta::fail_(const char *why, ezb_zcl_status_t status) {
  if (this->backend_ == nullptr) return EZB_ZCL_STATUS_ABORT;
  ESP_LOGW(TAG, "Update failed: %s", why);
  this->stop_();
  uint8_t normal = EZB_ZCL_OTA_UPGRADE_IMAGE_UPGRADE_STATUS_NORMAL;
  ezb_zcl_set_attr_value(ENDPOINT, EZB_ZCL_CLUSTER_ID_OTA_UPGRADE, EZB_ZCL_CLUSTER_CLIENT,
                         EZB_ZCL_ATTR_OTA_UPGRADE_IMAGE_UPGRADE_STATUS_ID, EZB_ZCL_STD_MANUF_CODE, &normal, false);
  struct {
    uint8_t status;
    uint16_t manufacturer;
    uint16_t image_type;
    uint32_t version;
  } __attribute__((packed)) data = {status, FILE_ID.manufacturer, FILE_ID.image_type, this->version_};
  ezb_zcl_custom_cmd_t command{};
  command.cmd_ctrl.dst_addr = this->server_;
  command.cmd_ctrl.dst_ep = this->server_endpoint_;
  command.cmd_ctrl.src_ep = ENDPOINT;
  command.cmd_ctrl.cluster_id = EZB_ZCL_CLUSTER_ID_OTA_UPGRADE;
  command.cmd_ctrl.manuf_code = EZB_ZCL_STD_MANUF_CODE;
  command.cmd_id = EZB_ZCL_CMD_OTA_UPGRADE_UPGRADE_END_REQUEST_ID;
  command.data_length = sizeof(data);
  command.data = reinterpret_cast<uint8_t *>(&data);
  ezb_zcl_custom_cmd_req(&command);
  return EZB_ZCL_STATUS_ABORT;
}

void ZigbeeOta::on_report_sent(bool acknowledged) {
  uint8_t restarts = (marked_restarts & 0xFFFFFF00) == RESTARTS_MARK ? marked_restarts : 0;
  const bool restart = this->report_watch_.restart_after(acknowledged, millis(), this->joined_at_, restarts);
  marked_restarts = RESTARTS_MARK | restarts;
  if (!restart) return;
  this->defer([]() {
    ESP_LOGW(TAG, "The coordinator gets no reports through this router: restarting to join through another one");
    App.safe_reboot();
  });
}

void ZigbeeOta::stop_() {
  if (this->backend_ != nullptr) {
    this->backend_->abort();
    this->notify_state_deferred_(ota::OTA_ERROR, 0.0f, ota::OTA_RESPONSE_ERROR_UNKNOWN);  // Bluetooth scans again
  }
  this->backend_.reset();
  this->last_block_ = 0;
}

}  // namespace esphome::zigbee_ota

using namespace esphome::zigbee_ota;  // NOLINT

extern "C" {

ezb_err_t __real_ezb_af_device_desc_register(ezb_af_device_desc_t device);
void __real_ezb_zcl_core_action_handler_register(ezb_zcl_core_action_callback_t handler);
ezb_err_t __real_ezb_zcl_report_attr_cmd_req(const ezb_zcl_report_attr_cmd_t *cmd_req);

// ESPHome registers the device with all its endpoints: add the update client to the first one.
ezb_err_t __wrap_ezb_af_device_desc_register(ezb_af_device_desc_t device) {
  const ezb_zcl_ota_upgrade_cluster_client_config_t config = {
      .upgrade_server_id = EZB_ZCL_OTA_UPGRADE_UPGRADE_SERVER_ID_DEFAULT_VALUE,
      .file_offset = 0,
      .image_upgrade_status = EZB_ZCL_OTA_UPGRADE_IMAGE_UPGRADE_STATUS_NORMAL,
      .manufacturer_id = FILE_ID.manufacturer,
      .image_type_id = FILE_ID.image_type,
  };
  ezb_zcl_cluster_desc_t client = ezb_zcl_ota_upgrade_create_cluster_desc(&config, EZB_ZCL_CLUSTER_CLIENT);
  ezb_zcl_ota_upgrade_cluster_desc_add_attr(client, EZB_ZCL_ATTR_OTA_UPGRADE_CURRENT_FILE_VERSION_ID, &FILE_ID.version);
  if (ezb_af_endpoint_add_cluster_desc(ezb_af_device_get_endpoint_desc(device, ENDPOINT), client) != EZB_ERR_NONE)
    ESP_LOGE(TAG, "No updates over Zigbee: can't add them to endpoint %u", ENDPOINT);
  const ezb_err_t err = __real_ezb_af_device_desc_register(device);
  ezb_zcl_ota_upgrade_set_download_block_size(ENDPOINT, MAX_BLOCK_SIZE);
  return err;
}

void __wrap_ezb_zcl_core_action_handler_register(ezb_zcl_core_action_callback_t handler) {
  esphome_handler = handler;
  __real_ezb_zcl_core_action_handler_register(on_action);
  ezb_zcl_raw_command_handler_register(on_frame);
}

// ESPHome doesn't ask what became of its reports.
ezb_err_t __wrap_ezb_zcl_report_attr_cmd_req(const ezb_zcl_report_attr_cmd_t *cmd_req) {
  ezb_zcl_report_attr_cmd_t cmd = *cmd_req;
  cmd.cmd_ctrl.cnf_ctx.cb = [](ezb_zcl_cmd_cnf_t *cnf, void *) { component->on_report_sent(cnf->status == 0); };
  return __real_ezb_zcl_report_attr_cmd_req(&cmd);
}
}

#endif  // USE_ESP32
