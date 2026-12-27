#pragma once

#ifdef USE_ESP32

#include <cmath>
#include <functional>
#include <string>
#include <vector>

#include "esphome/components/ble_client/ble_client.h"
#include "esphome/components/esp32_ble_tracker/esp32_ble_tracker.h"
#include "esphome/core/component.h"
#include "esphome/core/helpers.h"
#include "esphome/core/preferences.h"
#ifdef USE_NUMBER
#include "esphome/components/number/number.h"
#endif
#ifdef USE_SELECT
#include "esphome/components/select/select.h"
#endif
#ifdef USE_BINARY_SENSOR
#include "esphome/components/binary_sensor/binary_sensor.h"
#endif
#ifdef USE_SWITCH
#include "esphome/components/switch/switch.h"
#endif
#ifdef USE_BUTTON
#include "esphome/components/button/button.h"
#endif
#ifdef USE_TEXT_SENSOR
#include "esphome/components/text_sensor/text_sensor.h"
#endif

#include "wuzhi_protocol.h"

namespace esphome {
namespace wuzhi_amp {

namespace espbt = esphome::esp32_ble_tracker;

// BLE bridge to a Wuzhi ZK-502MT amp (Jieli RCSP over GATT service AE00). Connects, runs the
// 5-step auth, reads what the configured entities need, then follows the amp's pushes and sends
// what the user changes. "PWA" in the comments is the web app on the main branch.
class WuzhiAmp : public Component, public ble_client::BLEClientNode, public espbt::ESPBTDeviceListener {
 public:
  void setup() override;
  void loop() override;
  void dump_config() override;
  void on_shutdown() override;
  float get_setup_priority() const override { return setup_priority::DATA; }

  void gattc_event_handler(esp_gattc_cb_event_t event, esp_gatt_if_t gattc_if,
                           esp_ble_gattc_cb_param_t *param) override;
  void gap_event_handler(esp_gap_ble_cb_event_t event, esp_ble_gap_cb_param_t *param) override;
  // Scan results: adopts the first amp whose name matches, when no address is configured.
  bool parse_device(const espbt::ESPBTDevice &device) override;

  // ---- options and entities from the YAML
  void set_name_prefix(const std::string &p) { this->name_prefix_ = p; }
  void set_log_private(bool v) { this->log_private_ = v; }
  void set_query_target_info(bool v) { this->query_target_info_ = v; }
  void set_auth_delay(uint32_t ms) { this->auth_delay_ms_ = ms; }
  void set_pair(bool v) { this->pair_ = v; }
  void set_max_gain(int v) { this->max_gain_ = v; }
  void set_gain_buttons(bool v) { this->gain_buttons_ = v; }
  void set_beep_button(bool v) { this->beep_button_ = v; }
#ifdef USE_NUMBER
  void set_gain_number(number::Number *n) { this->gain_number_ = n; }
  void set_beep_volume_number(number::Number *n) { this->beep_volume_number_ = n; }
  void set_eq_band_number(int band, number::Number *n) { this->eq_band_numbers_[band] = n; }
  // Source and EQ for Zigbee, where ESPHome has no selects: the option's position in the select.
  void set_source_number(number::Number *n) { this->source_number_ = n; }
  void set_eq_number(number::Number *n) { this->eq_number_ = n; }
#endif
#ifdef USE_SELECT
  void set_source_select(select::Select *s) { this->source_select_ = s; }
  void set_eq_select(select::Select *s) { this->eq_select_ = s; }
#endif
#ifdef USE_BINARY_SENSOR
  void set_aux_cable_sensor(binary_sensor::BinarySensor *s) { this->aux_cable_sensor_ = s; }
  void set_bt_audio_sensor(binary_sensor::BinarySensor *s) { this->bt_audio_sensor_ = s; }
  void set_connected_sensor(binary_sensor::BinarySensor *s) { this->connected_sensor_ = s; }
#endif
#ifdef USE_SWITCH
  void set_mute_switch(switch_::Switch *s) { this->mute_switch_ = s; }
  void set_aux_priority_switch(switch_::Switch *s) { this->aux_priority_switch_ = s; }
  void set_auto_connect_switch(switch_::Switch *s) { this->auto_connect_switch_ = s; }
  // Relay that powers the amp. Off: no connecting and no BLE scanning; on: connect again.
  void set_power_switch(switch_::Switch *s) { this->power_switch_ = s; }
  // The relay behind AmpPowerSwitch, which is the power switch then.
  void set_power_relay(switch_::Switch *s) { this->power_relay_ = s; }
#endif
#ifdef USE_TEXT_SENSOR
  void set_firmware_sensor(text_sensor::TextSensor *s) { this->firmware_sensor_ = s; }
  void set_protocol_sensor(text_sensor::TextSensor *s) { this->protocol_sensor_ = s; }
#endif

  // ---- user actions, called by the entities below
  // Steps toward the value, capped.
  void request_gain(float value);
  // One step from the current (or pending) gain.
  void nudge_gain(int delta);
  // On: gain to 0 in one write. Off: back to the old gain, stepped, capped.
  void set_mute(bool on);
  // Index in the source select: 0 Bluetooth, 1 AUX.
  void request_source(size_t index);
  void set_aux_priority(bool on);
  // Mode 0-6 (Normal .. User).
  void request_eq(size_t mode);
  // EQ band 0-9 (31 Hz .. 16 kHz) in dB: switches to the User EQ with that band changed.
  void request_eq_band(int band, float db);
  void request_beep(int volume);  // sets the volume (0 = off); the amp then plays the beep
  void play_beep() { this->request_beep(this->beep_volume_); }
  // Drops the phone's or computer's Bluetooth audio link.
  void disconnect_phone();
  // "Auto-connect" (switch, kept across reboots): connect by itself, also after a drop or a reboot.
  // "Disconnect" (button): disconnect and turn auto-connect off, freeing the amp's single control
  // connection for the PWA or vendor app. "Connect" (button): turn auto-connect back on.
  void set_auto_connect_enabled(bool on);
  void connect_now();
  void disconnect_now();
  // Off: amp to standby, then relay off. On: relay on, but not right after an off (MIN_OFF_MS).
  void request_amp_power(bool on);
  // The amp got or lost its power.
  void set_amp_power(bool on);
  // Drops the stored amp and adopts the next one found.
  void forget_amp();

 protected:
  // FAILED: given up on this link, waiting for the disconnect.
  enum class Link { DISCONNECTED, PAIRING, DISCOVERED, AUTHENTICATING, READY, FAILED };

  using ReplyHandler = std::function<void(const wuzhi_proto::Frame *reply)>;  // nullptr = timeout
  struct Pending {
    uint8_t opcode;
    uint8_t sn;
    uint32_t deadline;
    ReplyHandler handler;
  };

  void reset_link_();
  void close_link_();
  void enable_notifications_();
  void fail_and_back_off_();
  void schedule_auth_();
  void start_auth_();
  void handle_auth_step_(const wuzhi_proto::AuthSession::Step &step);
  void on_authenticated_();
  void on_notify_(const uint8_t *data, size_t len);
  void on_frame_(const wuzhi_proto::Frame &f);
  void on_wuzhi_push_(uint8_t cmd, const wuzhi_proto::Bytes &data);
  bool has_address_() const { return this->configured_address_ != 0 || this->adopted_address_ != 0; }
  // Tells ble_client whether to connect by itself: an amp is known, it has power, no back-off is
  // running, and auto-connect is on.
  void update_auto_connect_();
  void set_scanning_(bool on);
  void power_step_();
  void cut_power_();
  void publish_power_();
  // Starts the wait for the amp's values, with the last ones on display.
  void expect_values_();
  void forget_values_();

  bool write_(const wuzhi_proto::Bytes &bytes);
  // Sends a command that expects a reply. handler gets the reply, or nullptr on timeout.
  bool request_(uint8_t opcode, const wuzhi_proto::Bytes &payload, ReplyHandler handler);
  // then: called after the reply has been applied (or on timeout/error)
  void query_target_info_now_(std::function<void()> then = nullptr);
  void query_sys_info_now_(bool retry = true);
  void query_wuzhi_(uint8_t cmd);
  bool needs_sys_info_() const;
  bool needs_target_poll_() const;
  bool needs_beep_() const;

  void apply_target_info_(const wuzhi_proto::Frame &reply);
  void apply_sys_info_(const wuzhi_proto::SysInfo &s, const char *source);
  void apply_eq_(uint8_t mode, const int8_t gains[10]);
  void set_source_(wuzhi_proto::Source s, const char *why);
  void set_aux_cable_(bool in);
  void set_bt_audio_(bool on);

  void step_gain_();
  void switch_source_(bool to_aux, const char *why);
  void suspend_priority_(bool on);
  void enforce_priority_(const char *why);
  void write_eq_(uint8_t mode, const int8_t gains[10]);
  void retry_eq_(const char *why);
  void drop_phone_step_();
  void end_drop_();

  void publish_values_();
  void publish_gain_();
  void publish_mute_();
  void publish_source_();
  void publish_eq_();
  void publish_eq_bands_();
  void publish_beep_();
  void publish_connected_(bool on);

#ifdef USE_NUMBER
  number::Number *gain_number_{nullptr};
  number::Number *beep_volume_number_{nullptr};
  number::Number *eq_band_numbers_[10]{};
  number::Number *source_number_{nullptr};
  number::Number *eq_number_{nullptr};
#endif
#ifdef USE_SELECT
  select::Select *source_select_{nullptr};
  select::Select *eq_select_{nullptr};
#endif
#ifdef USE_BINARY_SENSOR
  binary_sensor::BinarySensor *aux_cable_sensor_{nullptr};
  binary_sensor::BinarySensor *bt_audio_sensor_{nullptr};
  binary_sensor::BinarySensor *connected_sensor_{nullptr};
#endif
#ifdef USE_SWITCH
  switch_::Switch *mute_switch_{nullptr};
  switch_::Switch *aux_priority_switch_{nullptr};
  switch_::Switch *auto_connect_switch_{nullptr};
  switch_::Switch *power_switch_{nullptr};
  switch_::Switch *power_relay_{nullptr};
#endif
#ifdef USE_TEXT_SENSOR
  text_sensor::TextSensor *firmware_sensor_{nullptr};
  text_sensor::TextSensor *protocol_sensor_{nullptr};
#endif

  // options
  bool log_private_{false};
  bool query_target_info_{true};
  bool pair_{false};
  uint32_t auth_delay_ms_{1000};
  int max_gain_{40};
  bool gain_buttons_{false};
  bool beep_button_{false};

  // Timers (*_at_, *_deadline_) hold the millis() value they fire at; 0 = not set.

  // link
  Link link_{Link::DISCONNECTED};
  uint16_t write_handle_{0};
  uint16_t notify_handle_{0};
  uint32_t pair_deadline_{0};
  uint32_t cccd_fallback_at_{0};
  uint32_t auth_start_at_{0};
  uint32_t auth_step_deadline_{0};
  wuzhi_proto::AuthSession auth_;
  wuzhi_proto::FrameReassembler reassembler_;
  uint8_t sn_{0};
  std::vector<Pending> pending_;

  // when to connect
  bool auto_connect_{true};
  bool powered_{true};
  uint32_t backoff_ms_{0};
  uint32_t reconnect_at_{0};

  // amp power
  bool power_on_waiting_{false};  // turned on during one of these two
  uint32_t power_off_at_{0};  // the amp is going to standby: the relay opens then
  uint32_t rest_until_{0};    // the relay has just opened and stays open until then

  // auto-find
  std::string name_prefix_{"wuzhi"};
  uint64_t configured_address_{0};  // from ble_client mac_address; 0 = find automatically
  uint64_t adopted_address_{0};
  ESPPreferenceObject address_pref_;

  // gain (attr 1) and mute. -1 = not known / no change running.
  int gain_current_{-1};
  int gain_target_{-1};
  bool gain_in_flight_{false};
  uint32_t gain_stepped_at_{0};  // millis() of the last answered step
  bool gain_direct_{false};      // mute/unmute: down in one write, up in steps of 1 without pauses
  bool muted_{false};
  int gain_before_mute_{0};

  // source, AUX cable, Bluetooth audio
  wuzhi_proto::Source source_{wuzhi_proto::Source::UNKNOWN};
  int aux_cable_{-1};  // -1 unknown
  int bt_audio_{-1};
  bool source_in_flight_{false};
  // A switch the bridge has sent. It counts as done until the amp reports it or the time is up.
  wuzhi_proto::Source source_wanted_{wuzhi_proto::Source::UNKNOWN};
  uint32_t source_wanted_until_{0};
  bool target_info_seen_{false};
  uint32_t next_target_poll_at_{0};

  // what Source and EQ show (position of the option, -1 = unknown), and when the last values are too old
  int shown_source_{-1};
  int shown_eq_{-1};
  uint32_t values_expire_at_{0};

  // EQ (attr 4)
  int eq_mode_{-1};
  int8_t eq_gains_[10]{};
  int eq_sent_mode_{-1};
  int8_t eq_sent_gains_[10]{};
  uint32_t eq_sent_at_{0};
  int eq_pending_mode_{-1};  // refused after power-on (E1), retried when Bluetooth audio starts
  int8_t eq_pending_gains_[10]{};

  // beep
  int beep_volume_{-1};

  // disconnect phone audio (PWA dropPhone), a small state machine run from loop()
  enum class Drop : uint8_t { IDLE, READ, TO_BLUETOOTH, VERIFY };
  Drop drop_{Drop::IDLE};
  uint32_t drop_deadline_{0};
  uint8_t drop_checks_{0};
  bool drop_waiting_{false};

  // AUX priority (PWA amp.ts enforcePriority), but also acts on connect (see enforce_priority_).
  static constexpr uint8_t PRIORITY_MAX_PER_MINUTE = 6;
  bool aux_priority_{false};
  bool priority_suspended_{false};  // the user picked Bluetooth; kept across reconnects and restarts
  ESPPreferenceObject suspended_pref_;
  bool priority_gave_up_{false};
  uint32_t priority_tries_[PRIORITY_MAX_PER_MINUTE]{};
  uint8_t priority_try_count_{0};
  uint32_t priority_recheck_at_{0};
};

#ifdef USE_NUMBER
class GainNumber : public number::Number, public Parented<WuzhiAmp> {
 protected:
  void control(float value) override { this->parent_->request_gain(value); }
};

class BeepVolumeNumber : public number::Number, public Parented<WuzhiAmp> {
 protected:
  void control(float value) override { this->parent_->request_beep(static_cast<int>(std::lround(value))); }
};

class SourceNumber : public number::Number, public Parented<WuzhiAmp> {
 protected:
  void control(float value) override { this->parent_->request_source(static_cast<size_t>(value)); }
};

class EqNumber : public number::Number, public Parented<WuzhiAmp> {
 protected:
  void control(float value) override { this->parent_->request_eq(static_cast<size_t>(value)); }
};

class EqBandNumber : public number::Number, public Parented<WuzhiAmp> {
 public:
  void set_band(int band) { this->band_ = band; }

 protected:
  void control(float value) override { this->parent_->request_eq_band(this->band_, value); }
  int band_{0};
};
#endif

#ifdef USE_SELECT
class SourceSelect : public select::Select, public Parented<WuzhiAmp> {
 protected:
  void control(size_t index) override { this->parent_->request_source(index); }
};

class EqSelect : public select::Select, public Parented<WuzhiAmp> {
 protected:
  void control(size_t index) override { this->parent_->request_eq(index); }
};
#endif

#ifdef USE_SWITCH
class MuteSwitch : public switch_::Switch, public Parented<WuzhiAmp> {
 protected:
  void write_state(bool state) override { this->parent_->set_mute(state); }
};

class AuxPrioritySwitch : public switch_::Switch, public Parented<WuzhiAmp> {
 protected:
  void write_state(bool state) override { this->parent_->set_aux_priority(state); }
};

class AutoConnectSwitch : public switch_::Switch, public Parented<WuzhiAmp> {
 protected:
  void write_state(bool state) override { this->parent_->set_auto_connect_enabled(state); }
};

class AmpPowerSwitch : public switch_::Switch, public Parented<WuzhiAmp> {
 protected:
  void write_state(bool state) override { this->parent_->request_amp_power(state); }
};
#endif

#ifdef USE_BUTTON
class GainStepButton : public button::Button, public Parented<WuzhiAmp> {
 public:
  void set_delta(int d) { this->delta_ = d; }

 protected:
  void press_action() override { this->parent_->nudge_gain(this->delta_); }
  int delta_{1};
};

class BeepButton : public button::Button, public Parented<WuzhiAmp> {
 protected:
  void press_action() override { this->parent_->play_beep(); }
};

class DisconnectPhoneButton : public button::Button, public Parented<WuzhiAmp> {
 protected:
  void press_action() override { this->parent_->disconnect_phone(); }
};

class ConnectButton : public button::Button, public Parented<WuzhiAmp> {
 protected:
  void press_action() override { this->parent_->connect_now(); }
};

class DisconnectButton : public button::Button, public Parented<WuzhiAmp> {
 protected:
  void press_action() override { this->parent_->disconnect_now(); }
};

class ForgetAmpButton : public button::Button, public Parented<WuzhiAmp> {
 protected:
  void press_action() override { this->parent_->forget_amp(); }
};
#endif

}  // namespace wuzhi_amp
}  // namespace esphome

#endif  // USE_ESP32
