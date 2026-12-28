// Zigbee2MQTT converter for wuzhi-amp-c6-zigbee.yaml: gives Home Assistant the same entities as
// the Wi-Fi bridge. ESPHome's Zigbee has no selects or buttons, so the board only has switches
// and numbers for them. How to install it: bridge/docs/zigbee.md
import {access as ea, presets as e} from 'zigbee-herdsman-converters/lib/exposes';
import {onOff, setupAttributes} from 'zigbee-herdsman-converters/lib/modernExtend';
import {getFromLookup, getFromLookupByValue, toNumber} from 'zigbee-herdsman-converters/lib/utils';

const ON_OFF = {ON: 1, OFF: 0};

// values: what the board has for each option; none for a plain number.
// The label is passed twice: Zigbee2MQTT leaves it out for Home Assistant where there is a device class.
const entity = (endpoint, cluster, label, makeExpose, values, ha) => {
    const name = label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const expose = makeExpose(name).withLabel(label).withHomeAssistant({name: label, ...ha});
    return {endpoint, cluster, name, values, expose};
};
const toggle = (endpoint, label, ha) =>
    entity(endpoint, 'genBinaryOutput', label, (name) => e.binary(name, ea.ALL, 'ON', 'OFF'), ON_OFF, ha);
// Zigbee2MQTT makes a button of an enum with one value.
const button = (endpoint, label, ha) => ({
    ...entity(endpoint, 'genBinaryOutput', label, (name) => e.enum(name, ea.SET, ['Press']), {Press: 1}, ha),
    isButton: true,
});
const select = (endpoint, label, options, ha) =>
    entity(endpoint, 'genAnalogOutput', label, (name) => e.enum(name, ea.ALL, options), Object.fromEntries(options.map((o, i) => [o, i])), ha);
const number = (endpoint, label, max, ha) =>
    entity(endpoint, 'genAnalogOutput', label, (name) => e.numeric(name, ea.ALL).withValueMin(0).withValueMax(max).withValueStep(1), undefined, ha);
const sensor = (endpoint, cluster, label, ha) =>
    entity(endpoint, cluster, label, (name) => e.binary(name, ea.STATE_GET, 'ON', 'OFF'), ON_OFF, ha);

const pins = (...numbers) => ['None', ...numbers.map((n) => `GPIO${n}`)];
// Only read, not reported: the board's binding table has no room for these.
const setting = (endpoint, label, options, icon) => ({
    ...select(endpoint, label, options, {icon, entityCategory: 'config', enabledByDefault: false}),
    isSetting: true,
});

// Endpoints as in the YAML. Names, options, icons and categories as in bridge/components/wuzhi_amp/*.py,
// bridge/configs/power-relay.yaml and bridge/configs/pin-settings.yaml.
const entities = [
    toggle(2, 'Mute', {icon: 'mdi:volume-off'}),
    toggle(3, 'AUX priority', {icon: 'mdi:priority-high'}),
    button(4, 'Beep', {icon: 'mdi:bell-ring', entityCategory: 'config'}),
    select(5, 'Source', ['Bluetooth', 'AUX'], {icon: 'mdi:import'}),
    toggle(6, 'Auto-connect', {icon: 'mdi:bluetooth-connect', entityCategory: 'config'}),
    button(7, 'Disconnect phone audio', {icon: 'mdi:bluetooth-off'}),
    button(8, 'Connect', {icon: 'mdi:bluetooth-connect', entityCategory: 'config'}),
    button(9, 'Disconnect', {icon: 'mdi:link-off', entityCategory: 'config'}),
    button(10, 'Apply pins', {icon: 'mdi:restart', entityCategory: 'config', enabledByDefault: false}),
    number(11, 'Gain', 30, {icon: 'mdi:volume-high'}),
    number(12, 'Beep volume', 30, {icon: 'mdi:volume-low', entityCategory: 'config'}),
    select(13, 'EQ', ['Normal', 'Rock', 'Pop', 'Classical', 'Jazz', 'Country', 'User'], {icon: 'mdi:equalizer'}),
    select(14, 'Amp power after restart', ['Last state', 'On', 'Off'], {
        icon: 'mdi:power-settings',
        entityCategory: 'config',
        enabledByDefault: false,
    }),
    setting(15, 'Relay pin', pins(0, 1, 2, 3, 7, 14), 'mdi:electric-switch'),
    setting(16, 'Relay on at', ['High', 'Low'], 'mdi:electric-switch'),
    setting(17, 'Button pin', pins(0, 1, 2, 3, 6, 7, 14, 18, 19, 20, 21, 22, 23), 'mdi:gesture-tap-button'),
    setting(18, 'Button type', ['Push button to GND', 'Touch module'], 'mdi:gesture-tap-button'),
    sensor(21, 'genBinaryInput', 'Amp connected', {deviceClass: 'connectivity'}),
    sensor(22, 'genAnalogInput', 'AUX cable', {deviceClass: 'plug', icon: 'mdi:audio-input-rca'}),
    sensor(23, 'genAnalogInput', 'Bluetooth audio', {deviceClass: 'connectivity', icon: 'mdi:bluetooth-audio'}),
];
const byName = (name) => entities.find((x) => x.name === name);

const bridge = {
    isModernExtend: true,
    exposes: entities.map((x) => x.expose),
    fromZigbee: ['genBinaryOutput', 'genAnalogOutput', 'genBinaryInput', 'genAnalogInput'].map((cluster) => ({
        cluster,
        type: ['attributeReport', 'readResponse'],
        convert: (model, msg) => {
            const x = entities.find((x) => x.endpoint === msg.endpoint.ID);
            const raw = msg.data.presentValue;
            if (!x || x.isButton || raw === undefined) return;
            // null (unknown in Home Assistant): the board sends NaN while it doesn't know the value.
            if (Number.isNaN(raw)) return {[x.name]: null};
            return {[x.name]: x.values ? getFromLookupByValue(raw, x.values) : raw};
        },
    })),
    toZigbee: [
        {
            key: entities.map((x) => x.name),
            convertSet: async (_, key, value, meta) => {
                const x = byName(key);
                const raw = x.values ? getFromLookup(value, x.values) : toNumber(value, key);
                await meta.device.getEndpoint(x.endpoint).write(x.cluster, {presentValue: raw});
                if (!x.isButton) return {state: {[key]: x.values ? getFromLookupByValue(raw, x.values) : raw}};
            },
            convertGet: async (_, key, meta) => {
                const x = byName(key);
                await meta.device.getEndpoint(x.endpoint).read(x.cluster, ['presentValue']);
            },
        },
    ],
    configure: [
        async (device, coordinator) => {
            for (const x of entities.filter((x) => !x.isButton && !x.isSetting)) {
                await setupAttributes(device.getEndpoint(x.endpoint), coordinator, x.cluster, [
                    {attribute: 'presentValue', min: 'MIN', max: 'MAX', change: 1},
                ]);
            }
            // "?": a board with an older version doesn't have them.
            for (const x of entities.filter((x) => x.isSetting)) {
                await device.getEndpoint(x.endpoint)?.read(x.cluster, ['presentValue']);
            }
        },
    ],
};

export default {
    zigbeeModel: ['wuzhi-amp'],
    model: 'wuzhi-amp-c6-zigbee',
    vendor: 'ESPHome',
    description: 'Bluetooth bridge for Wuzhi amplifiers',
    // Raise this when an entity is added or changes its cluster: Zigbee2MQTT then sets the board up again by itself.
    version: '0.0.5',
    extend: [onOff({powerOnBehavior: false, homeassistant: {name: 'Amp power', icon: 'mdi:power'}}), bridge],
    ota: true,
};
