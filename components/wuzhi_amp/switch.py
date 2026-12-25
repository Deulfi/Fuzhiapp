"""AUX priority, mute, auto-connect, beep and amp power as Home Assistant switches."""

import esphome.codegen as cg
from esphome.components import switch
import esphome.config_validation as cv
from esphome.const import ENTITY_CATEGORY_CONFIG

from . import CONF_WUZHI_AMP_ID, WuzhiAmp, wuzhi_amp_ns

DEPENDENCIES = ["wuzhi_amp"]

CONF_AUX_PRIORITY = "aux_priority"
CONF_BEEP = "beep"
CONF_MUTE = "mute"
CONF_AUTO_CONNECT = "auto_connect"
CONF_AMP_POWER = "amp_power"
CONF_RELAY = "relay"

AuxPrioritySwitch = wuzhi_amp_ns.class_("AuxPrioritySwitch", switch.Switch)
BeepSwitch = wuzhi_amp_ns.class_("BeepSwitch", switch.Switch)
MuteSwitch = wuzhi_amp_ns.class_("MuteSwitch", switch.Switch)
AutoConnectSwitch = wuzhi_amp_ns.class_("AutoConnectSwitch", switch.Switch)
AmpPowerSwitch = wuzhi_amp_ns.class_("AmpPowerSwitch", switch.Switch)

CONFIG_SCHEMA = cv.Schema(
    {
        cv.GenerateID(CONF_WUZHI_AMP_ID): cv.use_id(WuzhiAmp),
        # Switch back to AUX when the amp leaves it while a cable is in. Off by default;
        # the setting is kept across reboots.
        cv.Optional(CONF_AUX_PRIORITY): switch.switch_schema(
            AuxPrioritySwitch,
            default_restore_mode="RESTORE_DEFAULT_OFF",
            icon="mdi:priority-high",
        ),
        # Gain to 0 in one write; off goes back to the old gain, stepped and capped.
        cv.Optional(CONF_MUTE): switch.switch_schema(MuteSwitch, icon="mdi:volume-off"),
        # Reconnect by itself after a drop or reboot (kept across reboots). Off: only the
        # Connect button connects. The Disconnect button turns it off.
        cv.Optional(CONF_AUTO_CONNECT): switch.switch_schema(
            AutoConnectSwitch,
            default_restore_mode="RESTORE_DEFAULT_ON",
            icon="mdi:bluetooth-connect",
            entity_category=ENTITY_CATEGORY_CONFIG,
        ),
        # The amp's beep (prompt tones). State comes from the amp, nothing is restored.
        cv.Optional(CONF_BEEP): switch.switch_schema(
            BeepSwitch, icon="mdi:bell-ring", entity_category=ENTITY_CATEGORY_CONFIG
        ),
        # The amp's power, through another switch. Also serves as power_switch. Off moves the
        # amp to Bluetooth first, because it pops loudly if it loses power on AUX.
        cv.Optional(CONF_AMP_POWER): switch.switch_schema(
            AmpPowerSwitch, icon="mdi:power"
        ).extend({cv.Required(CONF_RELAY): cv.use_id(switch.Switch)}),
    }
)


async def to_code(config):
    amp = await cg.get_variable(config[CONF_WUZHI_AMP_ID])
    for key, setter in (
        (CONF_AUX_PRIORITY, amp.set_aux_priority_switch),
        (CONF_MUTE, amp.set_mute_switch),
        (CONF_AUTO_CONNECT, amp.set_auto_connect_switch),
        (CONF_BEEP, amp.set_beep_switch),
        (CONF_AMP_POWER, amp.set_power_switch),
    ):
        if conf := config.get(key):
            sw = await switch.new_switch(conf)
            await cg.register_parented(sw, amp)
            cg.add(setter(sw))
    if conf := config.get(CONF_AMP_POWER):
        cg.add(amp.set_power_relay(await cg.get_variable(conf[CONF_RELAY])))
