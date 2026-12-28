#include "wuzhi_amp.h"

#ifdef USE_ESP32

#include <esp_gattc_api.h>
#include <esp_system.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <strings.h>

#include "esphome/core/controller_registry.h"
#include "esphome/core/hal.h"
#include "esphome/core/helpers.h"
#include "esphome/core/log.h"

namespace esphome {
namespace wuzhi_amp {

static const char *const TAG = "wuzhi_amp";

namespace proto = wuzhi_proto;

static const uint16_t SERVICE_UUID = 0xAE00;
static const uint16_t WRITE_CHAR_UUID = 0xAE01;   // write without response only
static const uint16_t NOTIFY_CHAR_UUID = 0xAE02;
static const size_t CHUNK = 20;                   // the PWA also writes 20-byte chunks
static const uint32_t AUTH_STEP_TIMEOUT_MS = 2000;  // spec §4: 2 s per step
static const uint32_t REPLY_TIMEOUT_MS = 2000;
// The amp pops if it loses power while it is running, so it goes to standby first. It answers within
// 30 ms (ZK-502MT); without an answer the power goes off anyway.
static const uint32_t STANDBY_TIMEOUT_MS = 2000;
static const uint32_t STANDBY_SETTLE_MS = 600;
// Only a power cut ends standby: after 1 s without power the amp was still half asleep, after 2 s not.
static const uint32_t MIN_OFF_MS = 5000;
// Without a connection the last values stay on display this long; reconnecting takes about 10 s.
static const uint32_t KEEP_VALUES_MS = 30000;
static const uint32_t CCCD_FALLBACK_MS = 1000;
static const uint32_t PAIR_TIMEOUT_MS = 15000;
static const uint32_t BACKOFF_MIN_MS = 30000;
static const uint32_t BACKOFF_MAX_MS = 600000;
static const uint32_t GAIN_STEP_MS = 120;  // one step of 1 every 120 ms, like the PWA
// Bluetooth audio (TargetInfo type 2 status) has no push; re-read it this often while the
// sensor is configured. Read-only.
static const uint32_t TARGET_POLL_MS = 30000;
enum SourceIndex : size_t { SOURCE_BLUETOOTH, SOURCE_AUX };  // select.py SOURCE_OPTIONS
static const uint32_t EQ_CHECK_MS = 3000;  // the amp answers an EQ write with a push of the EQ it uses
// AUX priority timing, DEFAULT_TIMING in web/src/app/timing.ts
static const uint32_t PRIORITY_GAP_MS = 2000;
static const uint32_t PRIORITY_RECHECK_MS = 2500;
static const uint32_t DROP_CHECK_MS = 750;  // between checks that the phone is gone
static const uint32_t SOURCE_SETTLE_MS = 2500;  // the amp reports a new source within about 0.3 s

// Timers hold the millis() value they fire at; 0 = not set.
static uint32_t in_ms(uint32_t ms) {
  const uint32_t at = millis() + ms;
  return at != 0 ? at : 1;
}
static bool due(uint32_t at) { return at != 0 && static_cast<int32_t>(millis() - at) >= 0; }

#ifdef USE_SELECT
static void publish_select(select::Select *s, int index) {  // -1 = unknown
  if (s == nullptr) return;
  if (index >= 0) {
    s->publish_state(static_cast<size_t>(index));
    return;
  }
  // Home Assistant shows a select without a state as unknown. ESPHome has no call that clears it.
  s->set_has_state(false);
#ifdef USE_CONTROLLER_REGISTRY
  ControllerRegistry::notify_select_update(s);
#endif
}
#endif
#ifdef USE_NUMBER
static void publish_number(number::Number *n, float value) {  // NAN = unknown
  if (n != nullptr) n->publish_state(value);
}
// Not known: the last value again, which also undoes a change that wasn't taken. See forget_values_().
static void publish_number(number::Number *n, bool known, int value) {
  if (n != nullptr) n->publish_state(known ? static_cast<float>(value) : n->has_state() ? n->state : NAN);
}
#endif

void WuzhiAmp::setup() {
  // ble_client's mac_address 00:00:00:00:00:00 means: find the amp automatically.
  this->configured_address_ = this->parent()->get_address();
  this->address_pref_ = global_preferences->make_preference<uint64_t>(fnv1_hash("wuzhi_amp_address"));
  if (this->configured_address_ == 0) {
    uint64_t stored = 0;
    if (this->address_pref_.load(&stored) && stored != 0) {
      this->adopted_address_ = stored;
      this->parent()->set_address(stored);
      ESP_LOGI(TAG, "Using the stored amp");
    } else {
      ESP_LOGI(TAG, "No amp stored; looking for one named \"%s...\"", this->name_prefix_.c_str());
    }
  }
  // The amp keeps running while only the board restarts, so a picked Bluetooth stays picked.
  this->suspended_pref_ = global_preferences->make_preference<bool>(fnv1_hash("wuzhi_amp_priority_suspended"));
  const auto reason = esp_reset_reason();
  bool suspended = false;
  if (reason != ESP_RST_POWERON && reason != ESP_RST_BROWNOUT) this->suspended_pref_.load(&suspended);
  this->suspend_priority_(suspended);
  this->reset_link_();  // the entities have no last value yet, so they start as unknown
#ifdef USE_SWITCH
  if (this->auto_connect_switch_ != nullptr) {
    auto initial = this->auto_connect_switch_->get_initial_state_with_restore_mode();
    this->auto_connect_ = !initial.has_value() || *initial;
    this->auto_connect_switch_->publish_state(this->auto_connect_);
    if (!this->auto_connect_) ESP_LOGI(TAG, "Auto-connect is off: press Connect to connect");
  }
  if (this->power_relay_ != nullptr) {
    this->publish_power_();
    this->power_relay_->add_on_state_callback([this](bool) { this->publish_power_(); });
  }
  if (this->power_switch_ != nullptr) {
    // The relay switch is set up before this component, so its restored state is known.
    auto *relay = this->power_relay_ != nullptr ? this->power_relay_ : this->power_switch_;
    this->powered_ = relay->state;
    relay->add_on_state_callback([this](bool on) { this->set_amp_power(on); });
    if (!this->powered_) ESP_LOGI(TAG, "Amp power is off: not connecting");
  }
  if (this->aux_priority_switch_ != nullptr) {
    auto initial = this->aux_priority_switch_->get_initial_state_with_restore_mode();
    this->aux_priority_ = initial.has_value() && *initial;
    this->aux_priority_switch_->publish_state(this->aux_priority_);
  }
#endif
  this->expect_values_();
  this->update_auto_connect_();
  // The BLE tracker is set up after this component: stop its scan on the first loop.
  this->defer([this]() {
    if (!this->powered_) this->set_scanning_(false);
  });
}

void WuzhiAmp::on_shutdown() {
  if (this->power_off_at_ != 0) this->cut_power_();  // the amp is in standby, only a power cut ends that
}

void WuzhiAmp::dump_config() {
  ESP_LOGCONFIG(TAG, "Wuzhi amp bridge:");
  ESP_LOGCONFIG(TAG, "  Query target info on connect: %s", YESNO(this->query_target_info_));
  ESP_LOGCONFIG(TAG, "  Log private identifiers: %s", YESNO(this->log_private_));
  ESP_LOGCONFIG(TAG, "  Auth delay: %u ms", static_cast<unsigned>(this->auth_delay_ms_));
  ESP_LOGCONFIG(TAG, "  Pair: %s", YESNO(this->pair_));
  if (this->configured_address_ != 0) {
    ESP_LOGCONFIG(TAG, "  Amp address: from the config");
  } else {
    ESP_LOGCONFIG(TAG, "  Amp address: found automatically (name prefix \"%s\"), %s", this->name_prefix_.c_str(),
                  this->adopted_address_ != 0 ? "stored" : "none yet");
  }
#ifdef USE_NUMBER
  if (this->gain_number_ != nullptr) ESP_LOGCONFIG(TAG, "  Gain number, cap %d", this->max_gain_);
#endif
}

void WuzhiAmp::reset_link_() {
  this->link_ = Link::DISCONNECTED;
  this->notify_handle_ = 0;
  this->auth_ = proto::AuthSession();
  this->auth_step_deadline_ = 0;
  this->cccd_fallback_at_ = 0;
  this->auth_start_at_ = 0;
  this->pair_deadline_ = 0;
  this->reassembler_.reset();
  this->sn_ = 0;
  this->pending_.clear();
  this->gain_current_ = -1;
  this->gain_target_ = -1;
  this->gain_in_flight_ = false;
  this->source_ = proto::Source::UNKNOWN;
  this->aux_cable_ = -1;
  this->bt_audio_ = -1;
  this->source_in_flight_ = false;
  this->source_wanted_ = proto::Source::UNKNOWN;
  this->target_info_seen_ = false;
  this->next_target_poll_at_ = 0;
  this->eq_mode_ = -1;
  this->eq_sent_mode_ = -1;
  this->eq_pending_mode_ = -1;
  // priority_suspended_ (Bluetooth picked) survives reconnects; see enforce_priority_().
  this->priority_gave_up_ = false;
  this->priority_try_count_ = 0;
  this->priority_recheck_at_ = 0;
  this->beep_volume_ = -1;
  this->drop_ = Drop::IDLE;
  this->drop_waiting_ = false;
  this->muted_ = false;  // gain is unknown until the next connection
  this->publish_mute_();
  this->publish_values_();
  this->publish_connected_(false);
  this->expect_values_();
}

void WuzhiAmp::publish_values_() {
  this->publish_gain_();
  this->publish_source_();
  this->publish_eq_();
  this->publish_eq_bands_();
  this->publish_beep_();
}

// Without a connection the last values stay while the amp is off and until it should be back. With
// Auto-connect off nothing will bring them back.
void WuzhiAmp::expect_values_() {
  if (!this->powered_) {
    this->values_expire_at_ = 0;
  } else if (!this->auto_connect_) {
    this->values_expire_at_ = in_ms(1);
  } else if (this->values_expire_at_ == 0) {
    this->values_expire_at_ = in_ms(KEEP_VALUES_MS);
  }
}

void WuzhiAmp::forget_values_() {
  ESP_LOGI(TAG, "No values from the amp: showing them as unknown");
  this->values_expire_at_ = 0;
  this->shown_source_ = -1;
  this->shown_eq_ = -1;
#ifdef USE_NUMBER
  if (this->gain_number_ != nullptr) this->gain_number_->state = NAN;
  if (this->beep_volume_number_ != nullptr) this->beep_volume_number_->state = NAN;
  for (auto *n : this->eq_band_numbers_) {
    if (n != nullptr) n->state = NAN;
  }
#endif
#ifdef USE_BINARY_SENSOR
  if (this->aux_cable_sensor_ != nullptr && this->aux_cable_ < 0) this->aux_cable_sensor_->invalidate_state();
  if (this->bt_audio_sensor_ != nullptr && this->bt_audio_ < 0) this->bt_audio_sensor_->invalidate_state();
#endif
  this->publish_values_();
}

void WuzhiAmp::gattc_event_handler(esp_gattc_cb_event_t event, esp_gatt_if_t gattc_if,
                                   esp_ble_gattc_cb_param_t *param) {
  switch (event) {
    case ESP_GATTC_OPEN_EVT:
      if (param->open.status == ESP_GATT_OK) ESP_LOGI(TAG, "Connected to amp, discovering services");
      break;

    case ESP_GATTC_DISCONNECT_EVT:
    case ESP_GATTC_CLOSE_EVT: {
      if (this->link_ != Link::DISCONNECTED) ESP_LOGW(TAG, "Disconnected from amp");
      this->reset_link_();
      this->node_state = espbt::ClientState::IDLE;
      this->update_auto_connect_();
      break;
    }

    case ESP_GATTC_SEARCH_CMPL_EVT: {
      auto *wr = this->parent()->get_characteristic(espbt::ESPBTUUID::from_uint16(SERVICE_UUID),
                                                    espbt::ESPBTUUID::from_uint16(WRITE_CHAR_UUID));
      auto *nt = this->parent()->get_characteristic(espbt::ESPBTUUID::from_uint16(SERVICE_UUID),
                                                    espbt::ESPBTUUID::from_uint16(NOTIFY_CHAR_UUID));
      if (wr == nullptr || nt == nullptr) {
        ESP_LOGE(TAG, "Service AE00 with AE01/AE02 not found. Is this the amp?");
        this->fail_and_back_off_();
        break;
      }
      this->write_handle_ = wr->handle;
      this->notify_handle_ = nt->handle;
      ESP_LOGD(TAG, "AE01 handle 0x%04x properties 0x%02x, AE02 handle 0x%04x properties 0x%02x", wr->handle,
               wr->properties, nt->handle, nt->properties);
      // ble_client frees its GATT cache once every node is ESTABLISHED and no counted notify
      // registration is pending. The CCCD lookup needs that cache, so: stay CONNECTED until
      // notifications are on.
      this->node_state = espbt::ClientState::CONNECTED;
      if (this->pair_) {
        // Optional: the ZK-502MT also works without it. With a stored bond this just
        // resumes encryption.
        ESP_LOGI(TAG, "Pairing / encrypting the link");
        this->link_ = Link::PAIRING;
        this->pair_deadline_ = in_ms(PAIR_TIMEOUT_MS);
        auto err = this->parent()->pair();
        if (err != ESP_OK) {
          ESP_LOGE(TAG, "Starting encryption failed: %d", err);
          this->fail_and_back_off_();
        }
        break;
      }
      this->enable_notifications_();
      break;
    }

    case ESP_GATTC_REG_FOR_NOTIFY_EVT:
      if (param->reg_for_notify.handle != this->notify_handle_) break;
      if (param->reg_for_notify.status != ESP_GATT_OK) {
        ESP_LOGE(TAG, "Notify registration failed: %d", param->reg_for_notify.status);
        this->fail_and_back_off_();
        break;
      }
      // ble_client has now sent the CCCD write; auth starts when it is confirmed
      // (ESP_GATTC_WRITE_DESCR_EVT), or after a short fallback delay.
      this->cccd_fallback_at_ = in_ms(CCCD_FALLBACK_MS);
      break;

    case ESP_GATTC_WRITE_DESCR_EVT:
      if (this->link_ != Link::DISCOVERED || this->cccd_fallback_at_ == 0) break;
      if (param->write.status != ESP_GATT_OK) {
        ESP_LOGW(TAG, "Enabling notifications on AE02 failed, status %d", param->write.status);
      } else {
        ESP_LOGD(TAG, "Notifications on AE02 enabled");
      }
      this->schedule_auth_();
      break;

    case ESP_GATTC_NOTIFY_EVT:
      if (this->link_ == Link::AUTHENTICATING || param->notify.handle != this->notify_handle_) {
        ESP_LOGD(TAG, "rx %s on handle 0x%04x, %u bytes", param->notify.is_notify ? "notification" : "indication",
                 param->notify.handle, static_cast<unsigned>(param->notify.value_len));
      }
      if (param->notify.handle != this->notify_handle_) break;
      this->on_notify_(param->notify.value, param->notify.value_len);
      break;

    default:
      break;
  }
}

void WuzhiAmp::enable_notifications_() {
  // Registered through the client so the registration is counted and the GATT cache kept.
  auto err = this->parent()->register_for_notify(this->notify_handle_);
  if (err != ESP_OK) {
    ESP_LOGE(TAG, "register_for_notify failed: %d", err);
    this->fail_and_back_off_();
    return;
  }
  this->link_ = Link::DISCOVERED;
}

void WuzhiAmp::gap_event_handler(esp_gap_ble_cb_event_t event, esp_ble_gap_cb_param_t *param) {
  if (event != ESP_GAP_BLE_AUTH_CMPL_EVT || this->link_ != Link::PAIRING) return;
  if (memcmp(param->ble_security.auth_cmpl.bd_addr, this->parent()->get_remote_bda(), 6) != 0) return;
  if (!param->ble_security.auth_cmpl.success) {
    ESP_LOGE(TAG, "Pairing failed, reason 0x%02x", param->ble_security.auth_cmpl.fail_reason);
    this->fail_and_back_off_();
    return;
  }
  ESP_LOGI(TAG, "Link encrypted (auth mode %d)", param->ble_security.auth_cmpl.auth_mode);
  this->enable_notifications_();
}

void WuzhiAmp::loop() {
  if (due(this->reconnect_at_)) {
    this->reconnect_at_ = 0;
    ESP_LOGI(TAG, "Back-off over, allowing reconnect");
    this->update_auto_connect_();
  }
  this->power_step_();
  if (due(this->values_expire_at_)) this->forget_values_();

  switch (this->link_) {
    case Link::PAIRING:
      if (due(this->pair_deadline_)) {
        ESP_LOGE(TAG, "Pairing timed out");
        this->fail_and_back_off_();
      }
      break;

    case Link::DISCOVERED:
      if (due(this->cccd_fallback_at_)) {
        ESP_LOGW(TAG, "No confirmation for enabling notifications, starting auth anyway");
        this->schedule_auth_();
      }
      if (due(this->auth_start_at_)) {
        this->auth_start_at_ = 0;
        this->start_auth_();
      }
      break;

    case Link::AUTHENTICATING:
      if (due(this->auth_step_deadline_)) {
        ESP_LOGE(TAG, "auth: timeout waiting for step %d", this->auth_.waiting_step());
        this->fail_and_back_off_();
      }
      break;

    case Link::READY:
      if (this->power_off_at_ != 0) break;  // the amp is asleep
      this->step_gain_();
      this->drop_phone_step_();
      if (due(this->priority_recheck_at_)) {
        this->priority_recheck_at_ = 0;
        this->enforce_priority_("still not on AUX");
      }
      if (this->source_wanted_ != proto::Source::UNKNOWN && due(this->source_wanted_until_)) {
        ESP_LOGW(TAG, "The amp didn't change its source");
        this->source_wanted_ = proto::Source::UNKNOWN;
        this->publish_source_();
      }
      if (this->eq_sent_mode_ >= 0 && millis() - this->eq_sent_at_ >= EQ_CHECK_MS) {
        ESP_LOGW(TAG, "The amp didn't report the new EQ");
        this->eq_sent_mode_ = -1;
        this->publish_eq_();
      }
      if (due(this->next_target_poll_at_)) {
        this->next_target_poll_at_ = in_ms(TARGET_POLL_MS);
        this->query_target_info_now_();
      }
      break;

    default:
      break;
  }

  // Reply timeouts. Handlers may add new requests, so collect first.
  std::vector<Pending> expired;
  for (auto it = this->pending_.begin(); it != this->pending_.end();) {
    if (due(it->deadline)) {
      expired.push_back(std::move(*it));
      it = this->pending_.erase(it);
    } else {
      ++it;
    }
  }
  for (auto &p : expired) {
    ESP_LOGW(TAG, "No reply to opcode 0x%02x sn %u", p.opcode, p.sn);
    p.handler(nullptr);
  }
}

void WuzhiAmp::schedule_auth_() {
  this->cccd_fallback_at_ = 0;
  this->node_state = espbt::ClientState::ESTABLISHED;
  ESP_LOGD(TAG, "Starting auth in %u ms", static_cast<unsigned>(this->auth_delay_ms_));
  this->auth_start_at_ = in_ms(this->auth_delay_ms_);
}

void WuzhiAmp::start_auth_() {
  this->link_ = Link::AUTHENTICATING;
  uint8_t r[16];
  random_bytes(r, sizeof r);
  this->handle_auth_step_(this->auth_.begin(r));
}

void WuzhiAmp::handle_auth_step_(const proto::AuthSession::Step &step) {
  if (!step.log.empty()) ESP_LOGD(TAG, "%s", step.log.c_str());
  for (const auto &msg : step.send) this->write_(msg);

  if (this->auth_.done()) {
    this->on_authenticated_();
  } else if (this->auth_.failed()) {
    // One attempt per connection: the amp ignores a second challenge on the same link (OPEN_QUESTIONS T7).
    ESP_LOGE(TAG, "auth failed: %s", this->auth_.error().c_str());
    this->fail_and_back_off_();
  } else if (!step.send.empty()) {
    // A step moved forward: restart the per-step timer.
    this->auth_step_deadline_ = in_ms(AUTH_STEP_TIMEOUT_MS);
  }
}

// Gives up on this connection and keeps ble_client from reconnecting for a while. Hammering
// the amp with challenges and reconnects once left its control channel stuck until a power
// cycle. Waits 30 s, doubling up to 10 min; reset by a successful auth.
void WuzhiAmp::fail_and_back_off_() {
  this->link_ = Link::FAILED;
  this->backoff_ms_ = this->backoff_ms_ == 0 ? BACKOFF_MIN_MS : std::min(this->backoff_ms_ * 2, BACKOFF_MAX_MS);
  this->reconnect_at_ = in_ms(this->backoff_ms_);
  ESP_LOGW(TAG, "Disconnecting; next connection attempt in %u s", static_cast<unsigned>(this->backoff_ms_ / 1000));
  this->update_auto_connect_();
  this->close_link_();
}

// Ends the connection, or a connection attempt.
void WuzhiAmp::close_link_() {
  if (this->parent()->state() != espbt::ClientState::IDLE) this->parent()->disconnect();
}

void WuzhiAmp::on_authenticated_() {
  ESP_LOGI(TAG, "Authenticated with amp");
  this->backoff_ms_ = 0;
  this->link_ = Link::READY;
  this->publish_connected_(true);
  // Reads only, and only what a configured entity or option needs.
  bool target_info = this->query_target_info_ || this->needs_target_poll_();
#ifdef USE_TEXT_SENSOR
  target_info |= this->protocol_sensor_ != nullptr;
#endif
  // Sys info first: it has the source and the AUX cable together, which AUX priority needs.
  if (this->needs_sys_info_()) this->query_sys_info_now_();
  if (target_info) this->query_target_info_now_();
  // The answers to the Wuzhi queries come back as pushes.
  if (this->needs_beep_()) this->query_wuzhi_(proto::wuzhi_cmd::BEEP_READ);
#ifdef USE_TEXT_SENSOR
  if (this->firmware_sensor_ != nullptr) this->query_wuzhi_(proto::wuzhi_cmd::MODEL_QUERY);
#endif
  if (this->needs_target_poll_()) this->next_target_poll_at_ = in_ms(TARGET_POLL_MS);
}

bool WuzhiAmp::needs_sys_info_() const {
  bool need = this->gain_buttons_;
#ifdef USE_NUMBER
  need |= this->gain_number_ != nullptr;
  need |= this->source_number_ != nullptr;
  need |= this->eq_number_ != nullptr;
  for (auto *n : this->eq_band_numbers_) need |= n != nullptr;
#endif
#ifdef USE_SELECT
  need |= this->source_select_ != nullptr;
  need |= this->eq_select_ != nullptr;
#endif
#ifdef USE_SWITCH
  need |= this->mute_switch_ != nullptr;
  need |= this->aux_priority_switch_ != nullptr;
#endif
#ifdef USE_BINARY_SENSOR
  need |= this->aux_cable_sensor_ != nullptr;
#endif
  return need;
}

bool WuzhiAmp::needs_target_poll_() const {
  bool need = false;
#ifdef USE_BINARY_SENSOR
  need |= this->bt_audio_sensor_ != nullptr;
#endif
  return need;
}

bool WuzhiAmp::needs_beep_() const {
  bool need = this->beep_button_;
#ifdef USE_NUMBER
  need |= this->beep_volume_number_ != nullptr;
#endif
  return need;
}

void WuzhiAmp::on_notify_(const uint8_t *data, size_t len) {
  if (this->link_ == Link::AUTHENTICATING) {
    this->handle_auth_step_(this->auth_.feed(data, len));
    return;
  }
  if (this->link_ != Link::READY) {
    ESP_LOGV(TAG, "rx before auth (%u bytes) ignored", static_cast<unsigned>(len));
    return;
  }
  for (const auto &f : this->reassembler_.push(data, len)) this->on_frame_(f);
}

void WuzhiAmp::on_frame_(const proto::Frame &f) {
  // Raw frame bytes may contain the amp's address and ID string (TargetInfo replies),
  // so they are only logged with log_private.
  if (this->log_private_) {
    ESP_LOGV(TAG, "rx %s", proto::to_hex(f.raw).c_str());
  }

  if (!f.is_command) {
    for (auto it = this->pending_.begin(); it != this->pending_.end(); ++it) {
      if (it->opcode == f.opcode && it->sn == f.sn) {
        ReplyHandler h = std::move(it->handler);
        this->pending_.erase(it);
        h(&f);
        return;
      }
    }
    ESP_LOGD(TAG, "Unmatched reply: opcode 0x%02x sn %u status %u", f.opcode, f.sn, f.status);
    return;
  }

  // Device push. 0x09 = SysInfo changed (same layout as a GetSysInfo reply).
  ESP_LOGD(TAG, "Push: opcode 0x%02x, %u payload bytes: %s", f.opcode, static_cast<unsigned>(f.payload.size()),
           proto::to_hex(f.payload).c_str());
  if (f.opcode == proto::op::SYS_INFO_PUSH) {
    proto::SysInfo s;
    if (proto::parse_sys_info(f.payload, s)) this->apply_sys_info_(s, "push");
  } else if (f.opcode == proto::op::CUSTOM) {
    uint8_t cmd;
    proto::Bytes data;
    if (proto::split_wuzhi(f.payload, cmd, data)) this->on_wuzhi_push_(cmd, data);
  }
  if (f.expects_response) this->write_(proto::ack_for(f));  // bare ack (D6), as the PWA does
}

bool WuzhiAmp::write_(const proto::Bytes &bytes) {
  // Outgoing bytes carry no address or ID string (auth challenges are random).
  ESP_LOGD(TAG, "tx %u bytes: %s", static_cast<unsigned>(bytes.size()), proto::to_hex(bytes).c_str());
  for (size_t off = 0; off < bytes.size(); off += CHUNK) {
    size_t n = std::min(CHUNK, bytes.size() - off);
    uint8_t buf[CHUNK];
    memcpy(buf, bytes.data() + off, n);
    auto err = esp_ble_gattc_write_char(this->parent()->get_gattc_if(), this->parent()->get_conn_id(),
                                        this->write_handle_, n, buf, ESP_GATT_WRITE_TYPE_NO_RSP,
                                        ESP_GATT_AUTH_REQ_NONE);
    if (err != ESP_OK) {
      ESP_LOGW(TAG, "write failed: %d", err);
      return false;
    }
  }
  return true;
}

bool WuzhiAmp::request_(uint8_t opcode, const proto::Bytes &payload, ReplyHandler handler) {
  if (this->link_ != Link::READY) return false;
  uint8_t sn = this->sn_++;
  // Registered before the write so a fast reply can't be missed.
  this->pending_.push_back(Pending{opcode, sn, in_ms(REPLY_TIMEOUT_MS), std::move(handler)});
  if (!this->write_(proto::encode_command(opcode, sn, payload))) {
    this->pending_.pop_back();
    return false;
  }
  return true;
}

void WuzhiAmp::query_target_info_now_(std::function<void()> then) {
  ESP_LOGD(TAG, "Sending GetTargetInfo");
  bool sent = this->request_(proto::op::GET_TARGET_INFO, proto::target_info_all_payload(),
                             [this, then](const proto::Frame *reply) {
    if (reply != nullptr) this->apply_target_info_(*reply);
    if (then) then();
  });
  if (!sent && then) then();
}

void WuzhiAmp::query_sys_info_now_(bool retry) {
  ESP_LOGD(TAG, "Sending GetSysInfo");
  this->request_(proto::op::GET_SYS_INFO, proto::sys_info_public_all_payload(), [this, retry](const proto::Frame *reply) {
    if (reply == nullptr) {
      // Without this reply gain, source and EQ stay unusable, so ask once more.
      if (retry) this->query_sys_info_now_(false);
      return;
    }
    if (reply->status != 0) {
      ESP_LOGW(TAG, "GetSysInfo: status 0x%02x", reply->status);
      return;
    }
    proto::SysInfo s;
    if (!proto::parse_sys_info(reply->payload, s)) {
      ESP_LOGW(TAG, "GetSysInfo: bad TLV list (%u bytes)", static_cast<unsigned>(reply->payload.size()));
      return;
    }
    this->apply_sys_info_(s, "read");
  });
}

void WuzhiAmp::apply_sys_info_(const proto::SysInfo &s, const char *source) {
  ESP_LOGI(TAG, "Sys info (%s): %s", source, proto::describe_sys_info(s).c_str());
  if (!s.is_public) {
    // e.g. 03 02 00 01 after switching to AUX: only the function is useful
    this->set_source_(proto::source_from_function(s.function), source);
  } else {
    this->values_expire_at_ = 0;
  }
  // The cable first: AUX priority then acts before the source is shown.
  if (s.has_aux) this->set_aux_cable_(s.aux_inserted);
  if (s.has_current_function) this->set_source_(proto::source_from_function(s.current_function), source);
  if (s.has_eq) this->apply_eq_(s.eq_mode, s.eq_gains);
  if (s.has_volume) {
    this->gain_current_ = s.volume;
    // While stepping, the step replies drive the state and only the end value is published.
    if (this->gain_target_ < 0) {
      if (this->muted_ && s.volume != 0) {
        ESP_LOGI(TAG, "The gain is not 0; mute ended");
        this->muted_ = false;
        this->publish_mute_();
      }
      this->publish_gain_();
    }
  }
}

void WuzhiAmp::publish_gain_() {
#ifdef USE_NUMBER
  publish_number(this->gain_number_, this->gain_current_ >= 0, this->gain_current_);
#endif
}

void WuzhiAmp::request_gain(float value) {
  if (this->link_ != Link::READY || this->gain_current_ < 0) {
    ESP_LOGW(TAG, "Gain change ignored: amp not connected or gain not known yet");
    this->publish_gain_();  // put the entity back
    return;
  }
  if (std::isnan(value)) return;
  int target = static_cast<int>(std::lround(value));
  if (target < 0) target = 0;
  if (target > this->max_gain_) {
    ESP_LOGW(TAG, "Gain %d is above the cap %d, using %d", target, this->max_gain_, this->max_gain_);
    target = this->max_gain_;
  }
  ESP_LOGI(TAG, "Gain %d -> %d", this->gain_current_, target);
  this->gain_direct_ = false;
  this->gain_target_ = target;  // a new value while stepping just moves the target
  if (this->muted_) {  // a new gain ends the mute
    this->muted_ = false;
    this->publish_mute_();
  }
}

void WuzhiAmp::nudge_gain(int delta) {
  if (this->link_ != Link::READY || this->gain_current_ < 0) {
    ESP_LOGW(TAG, "Gain step ignored: amp not connected or gain not known yet");
    return;
  }
  const int from = this->gain_target_ >= 0 ? this->gain_target_ : this->gain_current_;
  const int to = std::max(0, std::min(from + delta, this->max_gain_));
  if (to == from) {
    ESP_LOGI(TAG, "Gain already at %d", from);
    return;
  }
  this->request_gain(static_cast<float>(to));
}

void WuzhiAmp::step_gain_() {
  if (this->gain_target_ < 0 || this->gain_in_flight_) return;
  if (this->gain_target_ == this->gain_current_) {
    this->gain_target_ = -1;
    this->publish_gain_();
    return;
  }
  // Unmute steps without the pause: each step still waits for the amp's reply to the last one.
  if (!this->gain_direct_ && millis() - this->gain_stepped_at_ < GAIN_STEP_MS) return;

  int next = proto::next_gain_step(this->gain_current_, this->gain_target_, this->max_gain_);
  // Mute: lowering is safe, so it goes in one write.
  if (this->gain_direct_ && this->gain_target_ < this->gain_current_) next = this->gain_target_;
  proto::Bytes payload = proto::set_gain_payload(next, this->max_gain_);
  if (payload.empty()) {  // can't happen with a clamped target; never send it anyway
    ESP_LOGE(TAG, "Refusing gain %d (cap %d)", next, this->max_gain_);
    this->gain_target_ = -1;
    return;
  }
  this->gain_in_flight_ = true;
  bool sent = this->request_(proto::op::SET_SYS_INFO, payload, [this, next](const proto::Frame *reply) {
    this->gain_in_flight_ = false;
    this->gain_stepped_at_ = millis();
    if (reply == nullptr || reply->status != 0) {
      ESP_LOGW(TAG, "Gain step to %d not confirmed, stopping", next);
      // The amp may have taken it: read the real gain, so that the next change can't start from a
      // wrong value and jump up. It also ends a mute that failed.
      this->gain_target_ = -1;
      this->gain_current_ = -1;
      this->publish_gain_();
      this->query_sys_info_now_();
      return;
    }
    this->gain_current_ = next;  // published once the target is reached, not per step
  });
  if (!sent) {
    this->gain_in_flight_ = false;
    this->gain_target_ = -1;
    if (this->muted_) {
      this->muted_ = false;
      this->publish_mute_();
    }
    this->publish_gain_();
  }
}

void WuzhiAmp::apply_target_info_(const proto::Frame &reply) {
  if (reply.status != 0) {
    ESP_LOGW(TAG, "GetTargetInfo: status 0x%02x", reply.status);
    return;
  }
  proto::TargetInfo t;
  if (!proto::parse_target_info(reply.payload, t)) {
    ESP_LOGW(TAG, "GetTargetInfo: bad TLV list (%u bytes)", static_cast<unsigned>(reply.payload.size()));
    return;
  }
  if (!this->target_info_seen_) {
    // Once per connection; the periodic re-reads only log the summary.
    this->target_info_seen_ = true;
    ESP_LOGI(TAG, "Target info: %s", proto::describe_target_info(t).c_str());
    for (const auto &line : proto::describe_tlvs(t, this->log_private_)) ESP_LOGI(TAG, "  %s", line.c_str());
#ifdef USE_TEXT_SENSOR
    if (t.has_protocol_version && this->protocol_sensor_ != nullptr) this->protocol_sensor_->publish_state(t.protocol());
#endif
  } else {
    ESP_LOGD(TAG, "Target info: %s", proto::describe_target_info(t).c_str());
  }
  if (t.has_edr) this->set_bt_audio_(t.edr_status == 1);
  if (t.has_current_function) this->set_source_(proto::source_from_function(t.current_function), "target info");
}

void WuzhiAmp::set_source_(proto::Source s, const char *why) {
  if (this->power_off_at_ != 0 || !this->powered_) return;  // going to sleep, or a late message
  if (s == this->source_wanted_) this->source_wanted_ = proto::Source::UNKNOWN;
  if (s == this->source_) return;  // the amp repeats the 0x21 push 2-4 times
  ESP_LOGI(TAG, "Source: %s (%s)", proto::source_name(s), why);
  const bool was_known = this->source_ != proto::Source::UNKNOWN;
  this->source_ = s;
  // A source change often means Bluetooth audio started: worth another EQ try (E1).
  this->retry_eq_("source changed");
  // The first value after connecting counts too: an amp that just got power starts on Bluetooth.
  // Whichever of source and cable is known last triggers that check.
  const char *change = s == proto::Source::IDLE ? "amp went idle" : "Bluetooth took over";
  this->enforce_priority_(was_known ? change : "on connect");
  // While the bridge switches, the source it switches to is already on display.
  if (this->source_wanted_ == proto::Source::UNKNOWN) this->publish_source_();
  if (was_known && this->needs_target_poll_()) {
    // A source change often means Bluetooth audio connected or dropped: re-read it. Not for the
    // first value after connecting, which comes from the reads just made.
    this->query_target_info_now_();
  }
}

void WuzhiAmp::publish_source_() {
  if (this->drop_ == Drop::IDLE) {  // disconnecting the phone goes over Bluetooth, which isn't shown
    switch (this->source_wanted_ != proto::Source::UNKNOWN ? this->source_wanted_ : this->source_) {
      case proto::Source::BLUETOOTH: this->shown_source_ = SOURCE_BLUETOOTH; break;
      case proto::Source::AUX: this->shown_source_ = SOURCE_AUX; break;
      case proto::Source::UNKNOWN: break;  // the last one stays, see forget_values_()
      default: this->shown_source_ = -1; break;  // the amp has no source (idle), or another one
    }
  }
#ifdef USE_SELECT
  publish_select(this->source_select_, this->shown_source_);
#endif
#ifdef USE_NUMBER
  publish_number(this->source_number_, this->shown_source_ >= 0 ? static_cast<float>(this->shown_source_) : NAN);
#endif
}

void WuzhiAmp::set_aux_cable_(bool in) {
  int v = in ? 1 : 0;
  if (v == this->aux_cable_) return;
  ESP_LOGI(TAG, "AUX cable %s", in ? "plugged in" : "unplugged");
  const bool was_known = this->aux_cable_ >= 0;
  this->aux_cable_ = v;
  if (in) {
    this->enforce_priority_(was_known ? "cable plugged in" : "on connect");
  } else if (this->priority_suspended_) {
    // Also when found unplugged on connect: the cable came out while disconnected.
    this->suspend_priority_(false);
    ESP_LOGI(TAG, "AUX priority active again (cable unplugged)");
  }
#ifdef USE_BINARY_SENSOR
  if (this->aux_cable_sensor_ != nullptr) this->aux_cable_sensor_->publish_state(in);
#endif
}

void WuzhiAmp::set_bt_audio_(bool on) {
  on = on && this->powered_;  // a late reply after a power-off
  int v = on ? 1 : 0;
  if (v == this->bt_audio_) return;
  ESP_LOGI(TAG, "Bluetooth audio %s", on ? "connected" : "not connected");
  this->bt_audio_ = v;
  if (on) this->retry_eq_("Bluetooth audio connected");
#ifdef USE_BINARY_SENSOR
  if (this->bt_audio_sensor_ != nullptr) this->bt_audio_sensor_->publish_state(on);
#endif
}

void WuzhiAmp::publish_connected_(bool on) {
#ifdef USE_BINARY_SENSOR
  if (this->connected_sensor_ != nullptr) this->connected_sensor_->publish_state(on);
#endif
}

void WuzhiAmp::request_source(size_t index) {
  if (this->link_ != Link::READY || this->source_in_flight_ || this->power_off_at_ != 0) {
    ESP_LOGW(TAG, "Source change ignored: amp not connected or a change is still running");
    this->publish_source_();
    return;
  }
  const bool to_aux = index == SOURCE_AUX;
  // The user's own choice: Bluetooth pauses AUX priority, AUX resumes it (PWA pickSource).
  if (this->aux_priority_ && this->priority_suspended_ != !to_aux) {
    this->suspend_priority_(!to_aux);
    ESP_LOGI(TAG, "%s", to_aux ? "AUX priority active again" : "AUX priority paused (Bluetooth picked)");
  }
  const proto::Source want = to_aux ? proto::Source::AUX : proto::Source::BLUETOOTH;
  // Switching to Bluetooth while on Bluetooth drops the phone's audio link (S4): skip it.
  if (want == (this->source_wanted_ != proto::Source::UNKNOWN ? this->source_wanted_ : this->source_)) {
    this->publish_source_();
    return;
  }
  this->switch_source_(to_aux, "selected");
}

void WuzhiAmp::switch_source_(bool to_aux, const char *why) {
  if (to_aux && this->aux_cable_ != 1) {
    // The amp ignores the switch without a cable (DECISIONS, "From the EQ test").
    ESP_LOGW(TAG, "No AUX cable plugged in; not switching");
    this->publish_source_();
    return;
  }
  if (this->source_in_flight_) return;
  ESP_LOGI(TAG, "Switching to %s (%s)", to_aux ? "AUX" : "Bluetooth", why);
  this->source_in_flight_ = true;
  // Shown at once; the amp's push confirms it, or the real source comes back.
  this->source_wanted_ = to_aux ? proto::Source::AUX : proto::Source::BLUETOOTH;
  this->source_wanted_until_ = in_ms(SOURCE_SETTLE_MS);
  bool sent = this->request_(proto::op::FUNCTION,
                             proto::function_payload(to_aux ? proto::function_id::AUX : proto::function_id::BLUETOOTH),
                             [this](const proto::Frame *reply) {
                               this->source_in_flight_ = false;
                               if (reply != nullptr && reply->status == 0) return;
                               ESP_LOGW(TAG, "Source switch not confirmed");
                               this->source_wanted_ = proto::Source::UNKNOWN;
                               this->publish_source_();
                             });
  if (!sent) {
    this->source_in_flight_ = false;
    this->source_wanted_ = proto::Source::UNKNOWN;
  }
  this->publish_source_();
}

// ---------------------------------------------------------------------- EQ ---

void WuzhiAmp::apply_eq_(uint8_t mode, const int8_t gains[10]) {
  const bool mode_changed = mode != this->eq_mode_;
  const bool gains_changed = this->eq_mode_ < 0 || memcmp(this->eq_gains_, gains, 10) != 0;
  this->eq_mode_ = mode;
  memcpy(this->eq_gains_, gains, 10);
  const bool answer = this->eq_sent_mode_ >= 0;
  if (gains_changed || answer) this->publish_eq_bands_();
  if (mode_changed || answer) this->publish_eq_();
  // The amp answers an EQ write with the EQ it actually uses; a different mode means refused (E1).
  if (!answer) return;
  if (mode != this->eq_sent_mode_) {
    ESP_LOGW(TAG, "The amp refused EQ %s (stays on %s). After power-on it only accepts EQ once it has "
                  "played Bluetooth audio; it will be retried then.",
             proto::eq_name(this->eq_sent_mode_), proto::eq_name(mode));
    this->eq_pending_mode_ = this->eq_sent_mode_;
    memcpy(this->eq_pending_gains_, this->eq_sent_gains_, 10);
  } else {
    ESP_LOGI(TAG, "EQ set to %s", proto::eq_name(mode));
  }
  this->eq_sent_mode_ = -1;
}

void WuzhiAmp::publish_eq_() {
  // Not known: the last one stays, see forget_values_().
  if (this->eq_mode_ >= 0) this->shown_eq_ = this->eq_mode_ < proto::EQ_MODE_COUNT ? this->eq_mode_ : -1;
#ifdef USE_SELECT
  publish_select(this->eq_select_, this->shown_eq_);
#endif
#ifdef USE_NUMBER
  publish_number(this->eq_number_, this->shown_eq_ >= 0 ? static_cast<float>(this->shown_eq_) : NAN);
#endif
}

void WuzhiAmp::request_eq(size_t mode) {
  if (this->link_ != Link::READY || this->eq_mode_ < 0) {
    ESP_LOGW(TAG, "EQ change ignored: amp not connected or EQ not known yet");
    this->publish_eq_();
    return;
  }
  if (static_cast<int>(mode) == this->eq_mode_ && this->eq_pending_mode_ < 0) {
    this->publish_eq_();
    return;
  }
  // Presets: the amp fills in its own curve. User: the last gains the amp reported.
  this->write_eq_(mode, this->eq_gains_);
}

void WuzhiAmp::write_eq_(uint8_t mode, const int8_t gains[10]) {
  ESP_LOGI(TAG, "EQ %s -> %s", proto::eq_name(this->eq_mode_), proto::eq_name(mode));
  memcpy(this->eq_sent_gains_, gains, 10);
  this->eq_sent_mode_ = mode;
  this->eq_sent_at_ = millis();
  this->eq_pending_mode_ = -1;
  this->request_(proto::op::SET_SYS_INFO, proto::set_eq_payload(mode, gains), [this](const proto::Frame *reply) {
    if (reply != nullptr && reply->status == 0) return;  // the push that follows has the real value
    ESP_LOGW(TAG, "EQ write not confirmed");
    this->eq_sent_mode_ = -1;
    this->publish_eq_();
  });
}

void WuzhiAmp::retry_eq_(const char *why) {
  if (this->eq_pending_mode_ < 0) return;
  ESP_LOGI(TAG, "Retrying EQ %s (%s)", proto::eq_name(this->eq_pending_mode_), why);
  this->write_eq_(this->eq_pending_mode_, this->eq_pending_gains_);
}

// ----------------------------------------------------------- AUX priority ---

void WuzhiAmp::set_aux_priority(bool on) {
  this->aux_priority_ = on;
  this->suspend_priority_(false);
  this->priority_gave_up_ = false;
  this->priority_try_count_ = 0;
  ESP_LOGI(TAG, "AUX priority %s", on ? "on" : "off");
#ifdef USE_SWITCH
  if (this->aux_priority_switch_ != nullptr) this->aux_priority_switch_->publish_state(on);
#endif
  // Turning it on doesn't switch by itself: it reacts to the next change (like the PWA).
}

void WuzhiAmp::suspend_priority_(bool on) {
  this->priority_suspended_ = on;
  this->suspended_pref_.save(&on);
}

// Switch back to AUX when the amp is on Bluetooth or idle while a cable is in: on connect and
// when the amp leaves AUX. A phone connecting often pulls the amp back to Bluetooth a moment
// later, so every attempt is re-checked. At most one try per 2 s and 6 per minute, so it can
// never loop fast. Never disconnects the phone.
// Unlike the PWA this also acts on connect: with a power relay the amp often starts on
// Bluetooth with a cable in, and nothing would change after that. Picking Bluetooth pauses it
// until AUX is picked, the cable is unplugged, AUX priority is toggled or the amp power is
// switched off; that pause survives reconnects and a restart of only the board.
void WuzhiAmp::enforce_priority_(const char *why) {
  // Disconnecting the phone passes through Bluetooth on purpose; end_drop_() checks again.
  if (!this->aux_priority_ || this->priority_suspended_ || this->drop_ != Drop::IDLE) return;
  if (this->power_off_at_ != 0) return;
  if (this->aux_cable_ != 1) return;
  if (this->source_ != proto::Source::BLUETOOTH && this->source_ != proto::Source::IDLE) return;

  const uint32_t now = millis();
  // keep only tries from the last minute
  uint8_t n = 0;
  for (uint8_t i = 0; i < this->priority_try_count_; i++) {
    if (now - this->priority_tries_[i] < 60000) this->priority_tries_[n++] = this->priority_tries_[i];
  }
  this->priority_try_count_ = n;
  if (n >= PRIORITY_MAX_PER_MINUTE) {
    if (!this->priority_gave_up_) {
      ESP_LOGW(TAG, "AUX priority: giving up for a minute (the amp keeps going back to Bluetooth)");
    }
    this->priority_gave_up_ = true;
    this->priority_recheck_at_ = in_ms(60000 - (now - this->priority_tries_[0]));
    return;
  }
  if (n > 0 && now - this->priority_tries_[n - 1] < PRIORITY_GAP_MS) {
    this->priority_recheck_at_ = in_ms(PRIORITY_GAP_MS - (now - this->priority_tries_[n - 1]));
    return;
  }
  this->priority_gave_up_ = false;
  this->priority_tries_[this->priority_try_count_++] = now;
  ESP_LOGI(TAG, "AUX priority: back to AUX (%s)", why);
  this->switch_source_(true, "AUX priority");
  this->priority_recheck_at_ = in_ms(PRIORITY_RECHECK_MS);
}

// --------------------------------------------------------------- auto-find ---

bool WuzhiAmp::parse_device(const espbt::ESPBTDevice &device) {
  if (this->has_address_()) return false;
  // Still busy with a forgotten amp: a new address now would hide that link's events from ble_client.
  if (this->parent()->state() != espbt::ClientState::IDLE) return false;
  StringRef ref = device.get_name();
  if (ref.empty()) return false;
  const std::string name(ref.c_str(), ref.size());  // not NUL-terminated
  if (strncasecmp(name.c_str(), this->name_prefix_.c_str(), this->name_prefix_.size()) != 0) return false;
  uint64_t addr = device.address_uint64();
  this->adopted_address_ = addr;
  this->address_pref_.save(&addr);
  global_preferences->sync();
  this->parent()->set_address(addr);
  this->update_auto_connect_();
  if (this->log_private_) {
    ESP_LOGI(TAG, "Found amp \"%s\" at %s, RSSI %d; stored", name.c_str(), this->parent()->address_str(),
             device.get_rssi());
  } else {
    ESP_LOGI(TAG, "Found amp \"%s\", RSSI %d; stored (address not logged)", name.c_str(), device.get_rssi());
  }
  return false;  // ble_client connects by itself
}

void WuzhiAmp::forget_amp() {
  if (this->configured_address_ != 0) {
    ESP_LOGW(TAG, "Forget amp: the address is set in the config, nothing to forget");
    return;
  }
  ESP_LOGI(TAG, "Forgetting the stored amp; adopting the next one found");
  uint64_t zero = 0;
  this->address_pref_.save(&zero);
  global_preferences->sync();
  this->adopted_address_ = 0;
  this->backoff_ms_ = 0;
  this->reconnect_at_ = 0;
  this->update_auto_connect_();
  this->close_link_();
}

void WuzhiAmp::publish_eq_bands_() {
#ifdef USE_NUMBER
  for (int i = 0; i < 10; i++) publish_number(this->eq_band_numbers_[i], this->eq_mode_ >= 0, this->eq_gains_[i]);
#endif
}

void WuzhiAmp::request_eq_band(int band, float db) {
  if (std::isnan(db)) return;
  if (this->link_ != Link::READY || this->eq_mode_ < 0) {
    ESP_LOGW(TAG, "EQ change ignored: amp not connected or EQ not known yet");
    this->publish_eq_bands_();
    return;
  }
  int8_t gains[10];
  memcpy(gains, this->eq_gains_, 10);
  gains[band] = static_cast<int8_t>(std::lround(db));
  // Band gains only apply to the User EQ; changing one switches to it (as in the PWA).
  this->write_eq_(proto::EQ_MODE_USER, gains);
}

// ------------------------------------------------------------------- beep ---

void WuzhiAmp::query_wuzhi_(uint8_t cmd) {
  this->request_(proto::op::CUSTOM, proto::wuzhi_frame(cmd), [cmd](const proto::Frame *reply) {
    if (reply != nullptr && reply->status != 0) ESP_LOGW(TAG, "Wuzhi query 0x%02x: status 0x%02x", cmd, reply->status);
  });
}

void WuzhiAmp::on_wuzhi_push_(uint8_t cmd, const proto::Bytes &data) {
  if (cmd == proto::wuzhi_cmd::SOURCE_PUSH && data.size() == 1) {
    this->set_source_(proto::source_from_push(data[0]), "push");
  } else if (cmd == proto::wuzhi_cmd::STANDBY && this->power_off_at_ != 0) {
    ESP_LOGI(TAG, "The amp is in standby");
    this->power_off_at_ = in_ms(STANDBY_SETTLE_MS);
  } else if (cmd == proto::wuzhi_cmd::BEEP_READ && data.size() == 2) {
    this->beep_volume_ = data[1];
    ESP_LOGI(TAG, "Beep %s, volume %d", data[0] ? "on" : "off", this->beep_volume_);
    this->publish_beep_();
  } else if (cmd == proto::wuzhi_cmd::MODEL_QUERY) {
    proto::ModelInfo m;
    if (proto::parse_model_reply(data, m)) {
      ESP_LOGI(TAG, "Model: product %s, firmware %s, build %s", m.product.c_str(), m.firmware().c_str(),
               m.build.c_str());
#ifdef USE_TEXT_SENSOR
      if (this->firmware_sensor_ != nullptr) this->firmware_sensor_->publish_state(m.firmware());
#endif
    }
  }
}

void WuzhiAmp::publish_beep_() {
#ifdef USE_NUMBER
  publish_number(this->beep_volume_number_, this->beep_volume_ >= 0, this->beep_volume_);
#endif
}

void WuzhiAmp::request_beep(int volume) {
  if (this->link_ != Link::READY || this->beep_volume_ < 0) {
    ESP_LOGW(TAG, "Beep ignored: amp not connected or beep volume not known yet");
    this->publish_beep_();
    return;
  }
  const int limit = std::min(this->max_gain_, proto::BEEP_VOLUME_MAX);
  if (volume > limit) {
    ESP_LOGW(TAG, "Beep volume %d is above the limit %d, using %d", volume, limit, limit);
    volume = limit;
  }
  // Always "on", also if the vendor app turned the beep off: volume 0 is the off setting here.
  proto::Bytes frame = proto::beep_set_frame(true, volume, this->max_gain_);
  if (frame.empty()) {
    this->publish_beep_();
    return;
  }
  ESP_LOGI(TAG, "Beep, volume %d", volume);
  this->request_(proto::op::CUSTOM, frame, [this, volume](const proto::Frame *reply) {
    if (reply != nullptr && reply->status == 0) {
      // The amp only acknowledges (AA 02 02 80 55); take the volume as sent, like the PWA.
      this->beep_volume_ = volume;
    } else {
      ESP_LOGW(TAG, "Beep not confirmed");
    }
    this->publish_beep_();
  });
}

// -------------------------------------------------- disconnect phone audio ---
// Port of dropPhone() in web/src/app/amp.ts: re-read Bluetooth audio; if a phone is connected
// and the amp isn't on Bluetooth, switch to Bluetooth first (the command only works there);
// send opcode 0x06; then check until it is gone. The amp returns to AUX by itself if a cable is
// in, and AUX priority gets a chance afterwards.

void WuzhiAmp::disconnect_phone() {
  if (this->link_ != Link::READY || this->drop_ != Drop::IDLE) {
    ESP_LOGW(TAG, "Disconnect phone audio ignored: amp not connected or already running");
    return;
  }
  this->drop_ = Drop::READ;
  this->drop_waiting_ = true;
  this->query_target_info_now_([this]() { this->drop_waiting_ = false; });
}

void WuzhiAmp::drop_phone_step_() {
  if (this->drop_waiting_) return;
  switch (this->drop_) {
    case Drop::IDLE:
      return;
    case Drop::READ:
      if (this->bt_audio_ != 1) {
        ESP_LOGW(TAG, "No phone or computer is connected for audio");
        this->end_drop_();
        return;
      }
      if (this->source_ != proto::Source::BLUETOOTH) this->switch_source_(false, "to disconnect the phone");
      this->drop_ = Drop::TO_BLUETOOTH;
      this->drop_deadline_ = in_ms(2000);
      return;
    case Drop::TO_BLUETOOTH:
      if (this->source_ != proto::Source::BLUETOOTH && !due(this->drop_deadline_)) return;
      ESP_LOGI(TAG, "Disconnecting Bluetooth audio");
      this->drop_ = Drop::VERIFY;
      this->drop_checks_ = 0;
      this->drop_waiting_ = true;
      if (!this->request_(proto::op::DISCONNECT_CLASSIC, proto::Bytes{}, [this](const proto::Frame *reply) {
            this->drop_waiting_ = false;
            this->drop_deadline_ = in_ms(DROP_CHECK_MS);
            if (reply == nullptr || reply->status != 0) ESP_LOGW(TAG, "Disconnect command not confirmed");
          })) {
        this->end_drop_();
      }
      return;
    case Drop::VERIFY:
      if (!due(this->drop_deadline_)) return;
      if (this->bt_audio_ == 0) {
        ESP_LOGI(TAG, "Bluetooth audio disconnected");
        this->end_drop_();
        return;
      }
      if (this->drop_checks_ >= 4) {
        ESP_LOGW(TAG, "Asked the amp to disconnect Bluetooth audio, but it is still connected");
        this->end_drop_();
        return;
      }
      this->drop_checks_++;
      this->drop_waiting_ = true;
      this->query_target_info_now_([this]() {
        this->drop_waiting_ = false;
        this->drop_deadline_ = in_ms(DROP_CHECK_MS);
      });
      return;
  }
}

void WuzhiAmp::end_drop_() {
  this->drop_ = Drop::IDLE;
  this->drop_waiting_ = false;
  if (this->shown_source_ == SOURCE_AUX && this->source_ == proto::Source::BLUETOOTH) {
    // The amp is about to go back to AUX by itself.
    this->source_wanted_ = proto::Source::AUX;
    this->source_wanted_until_ = in_ms(SOURCE_SETTLE_MS);
  }
  this->enforce_priority_("after disconnecting the phone");
  this->publish_source_();
}

// --------------------------------------------------------------- mute ---

void WuzhiAmp::publish_mute_() {
#ifdef USE_SWITCH
  if (this->mute_switch_ != nullptr) this->mute_switch_->publish_state(this->muted_);
#endif
}

void WuzhiAmp::set_mute(bool on) {
  if (on == this->muted_) {
    this->publish_mute_();
    return;
  }
  if (this->link_ != Link::READY || this->gain_current_ < 0) {
    ESP_LOGW(TAG, "Mute ignored: amp not connected or gain not known yet");
#ifdef USE_SWITCH
    // A switch doesn't send a state it already has, and Zigbee2MQTT would go on showing the refused one.
    if (this->mute_switch_ != nullptr) this->mute_switch_->publish_state(on);
#endif
    this->publish_mute_();
    return;
  }
  if (on) {
    // Remember where it was (or where it was heading).
    this->gain_before_mute_ = this->gain_target_ >= 0 ? this->gain_target_ : this->gain_current_;
    this->muted_ = true;
    ESP_LOGI(TAG, "Mute (gain %d -> 0)", this->gain_before_mute_);
    this->gain_target_ = 0;
  } else {
    this->muted_ = false;
    this->gain_target_ = std::min(this->gain_before_mute_, this->max_gain_);
    ESP_LOGI(TAG, "Unmute (gain -> %d, fast steps)", this->gain_target_);
  }
  this->gain_direct_ = true;
  this->publish_mute_();
}

// ------------------------------------------------ connection and power ---

void WuzhiAmp::update_auto_connect_() {
  this->parent()->set_auto_connect(this->has_address_() && this->powered_ && this->reconnect_at_ == 0 &&
                                   this->auto_connect_);
}

void WuzhiAmp::set_scanning_(bool on) {
  auto *tracker = espbt::global_esp32_ble_tracker;
  if (tracker == nullptr) return;
  tracker->set_scan_continuous(on);
  if (on) {
    tracker->start_scan();
  } else {
    tracker->stop_scan();
  }
}

void WuzhiAmp::set_auto_connect_enabled(bool on) {
  this->auto_connect_ = on;
#ifdef USE_SWITCH
  if (this->auto_connect_switch_ != nullptr) this->auto_connect_switch_->publish_state(on);
#endif
  ESP_LOGI(TAG, "Auto-connect: %s", on ? "on" : "off");
  if (on) {
    this->backoff_ms_ = 0;
    this->reconnect_at_ = 0;
  }
  if (this->link_ != Link::READY) this->expect_values_();
  this->update_auto_connect_();
}

// Undoes Disconnect. Connecting only once left the bridge without a connection after the next
// power-on: AUX priority and every command did nothing.
void WuzhiAmp::connect_now() { this->set_auto_connect_enabled(true); }

void WuzhiAmp::disconnect_now() {
  ESP_LOGI(TAG, "Disconnect: auto-connect off, staying disconnected until Connect");
  this->reconnect_at_ = 0;
  this->set_auto_connect_enabled(false);  // publishes the switch and tells ble_client
  this->close_link_();
}

void WuzhiAmp::request_amp_power(bool on) {
#ifdef USE_SWITCH
  const bool busy = this->power_off_at_ != 0 || this->rest_until_ != 0;
  this->power_on_waiting_ = on && busy;
  if (busy) {
    // power_step_() finishes the power-off first
  } else if (on) {
    this->power_relay_->turn_on();
  } else if (this->link_ == Link::READY) {
    ESP_LOGI(TAG, "Sending the amp to standby before the power goes off");
    this->drop_ = Drop::IDLE;
    this->power_off_at_ = in_ms(STANDBY_TIMEOUT_MS);
    this->query_wuzhi_(proto::wuzhi_cmd::STANDBY);
  } else if (this->power_relay_->state) {
    this->cut_power_();
  }
  this->publish_power_();
#endif
}

void WuzhiAmp::power_step_() {
#ifdef USE_SWITCH
  if (due(this->power_off_at_)) this->cut_power_();
  if (due(this->rest_until_)) {
    this->rest_until_ = 0;
    if (this->power_on_waiting_) this->power_relay_->turn_on();
    this->power_on_waiting_ = false;
  }
#endif
}

void WuzhiAmp::cut_power_() {
#ifdef USE_SWITCH
  this->power_off_at_ = 0;
  this->rest_until_ = in_ms(MIN_OFF_MS);
  this->power_relay_->turn_off();
#endif
}

// Amp power shows what the relay does. A power-on that has to wait already shows as on.
void WuzhiAmp::publish_power_() {
#ifdef USE_SWITCH
  this->power_switch_->publish_state(this->power_relay_->state || this->power_on_waiting_);
#endif
}

void WuzhiAmp::set_amp_power(bool on) {
  if (on == this->powered_) return;
  this->powered_ = on;
  ESP_LOGI(TAG, "Amp power %s", on ? "on: scanning again" : "off: disconnecting, not scanning");
  this->backoff_ms_ = 0;
  this->reconnect_at_ = 0;
  this->update_auto_connect_();
  if (!on) {
    this->suspend_priority_(false);     // the amp starts fresh on the next power-on
    this->set_bt_audio_(false);         // the last value can't be true any more
    this->close_link_();
  }
  this->expect_values_();
  this->set_scanning_(on);
}

}  // namespace wuzhi_amp
}  // namespace esphome

#endif  // USE_ESP32
