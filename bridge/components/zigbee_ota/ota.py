import re

import esphome.codegen as cg
from esphome.components.ota import (
    BASE_OTA_SCHEMA,
    OTAComponent,
    ota_to_code,
    request_ota_component_state_listeners,
)
from esphome.components.zigbee.const import CONF_ZIGBEE_ID, ZigbeeComponent
import esphome.config_validation as cv
from esphome.const import CONF_ESPHOME, CONF_ID, CONF_PROJECT, CONF_VERSION
from esphome.core import CORE, coroutine_with_priority
from esphome.coroutine import CoroPriority
import esphome.final_validate as fv

DEPENDENCIES = ["zigbee"]

ZigbeeOta = cg.esphome_ns.namespace("zigbee_ota").class_("ZigbeeOta", OTAComponent)

CONFIG_SCHEMA = cv.All(
    BASE_OTA_SCHEMA.extend(
        {
            cv.GenerateID(): cv.declare_id(ZigbeeOta),
            cv.GenerateID(CONF_ZIGBEE_ID): cv.use_id(ZigbeeComponent),
        }
    ).extend(cv.COMPONENT_SCHEMA),
    cv.only_on_esp32,
)


def file_version(config):
    """Zigbee compares versions as one number: 0.2.1 is 201."""
    version = str(config[CONF_ESPHOME].get(CONF_PROJECT, {}).get(CONF_VERSION, ""))
    if not (match := re.fullmatch(r"(\d+)\.(\d\d?)\.(\d\d?)", version)):
        raise cv.Invalid(
            "zigbee_ota needs a version like 1.2.3 under 'esphome: project:', the last two parts up to 99"
        )
    major, minor, patch = map(int, match.groups())
    return major * 10000 + minor * 100 + patch


def _final_validate(config):
    file_version(fv.full_config.get())
    return config


FINAL_VALIDATE_SCHEMA = _final_validate


@coroutine_with_priority(CoroPriority.OTA_UPDATES)
async def to_code(config):
    cg.add_define("ZIGBEE_OTA_VERSION", file_version(CORE.config))
    # ESPHome's Zigbee can't be extended with a cluster, so the linker puts our functions in
    # front of these three of the Zigbee library.
    cg.add_build_flag("-Wl,--wrap=ezb_af_device_desc_register")
    cg.add_build_flag("-Wl,--wrap=ezb_zcl_core_action_handler_register")
    cg.add_build_flag("-Wl,--wrap=ezb_zcl_report_attr_cmd_req")
    request_ota_component_state_listeners()
    var = cg.new_Pvariable(config[CONF_ID])
    await ota_to_code(var, config)
    await cg.register_component(var, config)
    cg.add(var.set_zigbee(await cg.get_variable(config[CONF_ZIGBEE_ID])))
