"""ESPHome external component: BLE bridge to a Wuzhi ZK-502MT amp.

Protocol: Jieli RCSP over BLE (docs/PROTOCOL.md on the main branch).
"""

import esphome.codegen as cg
from esphome.components import ble_client, esp32_ble_tracker, switch
import esphome.config_validation as cv
from esphome.const import CONF_ID

DEPENDENCIES = ["ble_client"]

CONF_WUZHI_AMP_ID = "wuzhi_amp_id"
CONF_LOG_PRIVATE = "log_private"
CONF_QUERY_TARGET_INFO = "query_target_info"
CONF_AUTH_DELAY = "auth_delay"
CONF_PAIR = "pair"
CONF_NAME_PREFIX = "name_prefix"
CONF_POWER_SWITCH = "power_switch"

wuzhi_amp_ns = cg.esphome_ns.namespace("wuzhi_amp")
WuzhiAmp = wuzhi_amp_ns.class_("WuzhiAmp", cg.Component, ble_client.BLEClientNode)

CONFIG_SCHEMA = cv.All(
    cv.Schema(
        {
            cv.GenerateID(): cv.declare_id(WuzhiAmp),
            # Read-only GetTargetInfo (opcode 0x03) after auth. Logs the decoded reply.
            cv.Optional(CONF_QUERY_TARGET_INFO, default=True): cv.boolean,
            # Log the amp's Bluetooth address, ID string and raw frames unredacted.
            cv.Optional(CONF_LOG_PRIVATE, default=False): cv.boolean,
            # Wait between enabling notifications and sending the auth challenge.
            cv.Optional(
                CONF_AUTH_DELAY, default="1s"
            ): cv.positive_time_period_milliseconds,
            # Pair with the amp and encrypt the link before auth. Not needed on the
            # ZK-502MT (tested both ways); kept for other models.
            cv.Optional(CONF_PAIR, default=False): cv.boolean,
            # With ble_client mac_address 00:00:00:00:00:00, the first device whose BLE
            # name starts with this (any case) is adopted and stored.
            cv.Optional(CONF_NAME_PREFIX, default="wuzhi"): cv.string_strict,
            # A switch (usually a GPIO relay) that powers the amp. While it is off the
            # bridge doesn't connect and stops BLE scanning; turning it on connects.
            cv.Optional(CONF_POWER_SWITCH): cv.use_id(switch.Switch),
        }
    )
    .extend(ble_client.BLE_CLIENT_SCHEMA)
    .extend(esp32_ble_tracker.ESP_BLE_DEVICE_SCHEMA)
    .extend(cv.COMPONENT_SCHEMA),
    # Older versions lack functions the C++ code calls, which only shows as compile errors.
    cv.require_esphome_version(2026, 9, 0),
)

async def to_code(config):
    var = cg.new_Pvariable(config[CONF_ID])
    await cg.register_component(var, config)
    await ble_client.register_ble_node(var, config)
    await esp32_ble_tracker.register_ble_device(var, config)
    cg.add(var.set_query_target_info(config[CONF_QUERY_TARGET_INFO]))
    cg.add(var.set_log_private(config[CONF_LOG_PRIVATE]))
    cg.add(var.set_auth_delay(config[CONF_AUTH_DELAY]))
    cg.add(var.set_pair(config[CONF_PAIR]))
    cg.add(var.set_name_prefix(config[CONF_NAME_PREFIX]))
    if CONF_POWER_SWITCH in config:
        sw = await cg.get_variable(config[CONF_POWER_SWITCH])
        cg.add(var.set_power_switch(sw))
