"""Connection, gain step, beep, Forget amp and Disconnect phone audio as Home Assistant buttons."""

import esphome.codegen as cg
from esphome.components import button
import esphome.config_validation as cv
from esphome.const import ENTITY_CATEGORY_CONFIG

from . import CONF_WUZHI_AMP_ID, WuzhiAmp, wuzhi_amp_ns

DEPENDENCIES = ["wuzhi_amp"]

CONF_FORGET_AMP = "forget_amp"
CONF_DISCONNECT_PHONE = "disconnect_phone"
CONF_CONNECT = "connect"
CONF_DISCONNECT = "disconnect"
CONF_GAIN_UP = "gain_up"
CONF_GAIN_DOWN = "gain_down"
CONF_BEEP = "beep"

ForgetAmpButton = wuzhi_amp_ns.class_("ForgetAmpButton", button.Button)
DisconnectPhoneButton = wuzhi_amp_ns.class_("DisconnectPhoneButton", button.Button)
ConnectButton = wuzhi_amp_ns.class_("ConnectButton", button.Button)
DisconnectButton = wuzhi_amp_ns.class_("DisconnectButton", button.Button)
GainStepButton = wuzhi_amp_ns.class_("GainStepButton", button.Button)
BeepButton = wuzhi_amp_ns.class_("BeepButton", button.Button)

CONFIG_SCHEMA = cv.Schema(
    {
        cv.GenerateID(CONF_WUZHI_AMP_ID): cv.use_id(WuzhiAmp),
        # Drops the stored amp; the next amp found by name is adopted. Only with
        # ble_client mac_address 00:00:00:00:00:00.
        cv.Optional(CONF_FORGET_AMP): button.button_schema(
            ForgetAmpButton,
            icon="mdi:link-variant-off",
            entity_category=ENTITY_CATEGORY_CONFIG,
        ),
        # Drops the phone's or computer's Bluetooth audio link (switches to Bluetooth
        # first if needed). The amp goes back to AUX by itself when a cable is in.
        cv.Optional(CONF_DISCONNECT_PHONE): button.button_schema(
            DisconnectPhoneButton, icon="mdi:bluetooth-off"
        ),
        # Turn auto-connect back on, which connects now or at the next power-on.
        cv.Optional(CONF_CONNECT): button.button_schema(
            ConnectButton, icon="mdi:bluetooth-connect", entity_category=ENTITY_CATEGORY_CONFIG
        ),
        # Disconnect and turn auto-connect off, freeing the amp for the PWA or vendor app.
        cv.Optional(CONF_DISCONNECT): button.button_schema(
            DisconnectButton, icon="mdi:link-off", entity_category=ENTITY_CATEGORY_CONFIG
        ),
        # One gain step up / down, capped like the gain number. Easier than the slider on a phone.
        cv.Optional(CONF_GAIN_UP): button.button_schema(GainStepButton, icon="mdi:volume-plus"),
        cv.Optional(CONF_GAIN_DOWN): button.button_schema(GainStepButton, icon="mdi:volume-minus"),
        # Plays the amp's connection sound at the set beep volume.
        cv.Optional(CONF_BEEP): button.button_schema(
            BeepButton, icon="mdi:bell-ring", entity_category=ENTITY_CATEGORY_CONFIG
        ),
    }
)


async def to_code(config):
    amp = await cg.get_variable(config[CONF_WUZHI_AMP_ID])
    for key in (CONF_FORGET_AMP, CONF_DISCONNECT_PHONE, CONF_CONNECT, CONF_DISCONNECT, CONF_BEEP):
        if conf := config.get(key):
            b = await button.new_button(conf)
            await cg.register_parented(b, amp)
    for key, delta in ((CONF_GAIN_UP, 1), (CONF_GAIN_DOWN, -1)):
        if conf := config.get(key):
            b = await button.new_button(conf)
            await cg.register_parented(b, amp)
            cg.add(b.set_delta(delta))
            cg.add(amp.set_gain_buttons(True))
    if CONF_BEEP in config:
        cg.add(amp.set_beep_button(True))
