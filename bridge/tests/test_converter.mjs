// Checks the converter against bridge/configs/wuzhi-amp-c6-zigbee.yaml: the same names on the same
// endpoints and clusters, and every value gets to the board and back. How to run it: bridge/docs/development.md
import assert from 'node:assert';
import {readFileSync} from 'node:fs';
import {addExternalDefinition, findByDevice} from 'zigbee-herdsman-converters';
import converter from '../zigbee2mqtt/wuzhi-amp.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

// Name -> endpoint and cluster on the board. Endpoint 1 (Amp power) uses the library's own on/off converter.
const CLUSTERS = {switch: 'genBinaryOutput', number: 'genAnalogOutput', sensor: 'genAnalogInput', binary_sensor: 'genBinaryInput'};
const board = new Map();
for (const [, section, body] of read('configs/wuzhi-amp-c6-zigbee.yaml').matchAll(/^(\w+):\n((?:[ #].*\n|\n)*)/gm)) {
    for (const [, name, id] of body.matchAll(/name: (.+)\n +endpoint: (\d+)/g)) {
        board.set(name, {id: Number(id), cluster: CLUSTERS[section]});
    }
}
assert.equal(board.get('Amp power').id, 1);
board.delete('Amp power');

// The library checks these class names.
class Endpoint {
    constructor(ID) {
        this.ID = ID;
        this.calls = [];
    }
    getInputClusters = () => (this.ID === 1 ? [{name: 'genOnOff'}] : []);
    supportsInputCluster = (cluster) => this.ID === 1 && cluster === 'genOnOff';
    bind = async (cluster) => this.calls.push(['bind', cluster]);
    configureReporting = async (cluster) => this.calls.push(['report', cluster]);
    read = async (cluster) => this.calls.push(['read', cluster]);
    write = async (cluster, {presentValue}) => this.calls.push(['write', cluster, presentValue]);
}
class Device {
    modelID = 'wuzhi-amp';
    manufacturerName = 'esphome';
    powerSource = 'DC Source';
    endpoints = [{id: 1}, ...board.values()].map(({id}) => new Endpoint(id));
    getEndpoint = (id) => this.endpoints.find((x) => x.ID === id);
}

const device = new Device();
addExternalDefinition(converter);
const definition = await findByDevice(device);
assert.equal(definition.model, converter.model);
assert.ok(definition.ota);

const exposes = definition.exposes.filter((x) => x.type !== 'switch' && x.name !== 'linkquality');
assert.deepEqual(exposes.map((x) => x.label).sort(), [...board.keys()].sort());

const report = (cluster, endpoint, presentValue) =>
    Object.assign({}, ...definition.fromZigbee.filter((x) => x.cluster === cluster).map((x) => x.convert(definition, {cluster, endpoint, data: {presentValue}}, () => {}, {}, {device})));

for (const expose of exposes) {
    assert.equal(expose.homeassistant.name, expose.label);
    const {id, cluster} = board.get(expose.label);
    const endpoint = device.getEndpoint(id);
    const isButton = expose.values?.length === 1;
    if (!isButton) assert.deepEqual(report(cluster, endpoint, Number.NaN), {[expose.name]: null});
    if (!(expose.access & 2)) {
        assert.deepEqual(report(cluster, endpoint, 1), {[expose.name]: 'ON'});
        assert.deepEqual(report(cluster, endpoint, 0), {[expose.name]: 'OFF'});
        continue;
    }
    const set = definition.toZigbee.find((x) => x.key.includes(expose.name)).convertSet;
    for (const value of expose.values ?? (expose.type === 'binary' ? ['ON', 'OFF'] : [expose.value_min, expose.value_max])) {
        const result = await set(null, expose.name, value, {device});
        const [, written, raw] = endpoint.calls.at(-1);
        assert.equal(written, cluster);
        assert.deepEqual(report(cluster, endpoint, raw), isButton ? {} : {[expose.name]: value});
        assert.deepEqual(result, isButton ? undefined : {state: {[expose.name]: value}});
        if (isButton) assert.equal(raw, 1);
    }
}

// Several values in one message: Zigbee2MQTT uses each converter only once.
const settable = exposes.filter((x) => x.access & 2).map((x) => definition.toZigbee.find((y) => y.key.includes(x.name)));
assert.equal(new Set(settable).size, settable.length);

// Option order as on the board.
const optionsOf = (label) => exposes.find((x) => x.label === label).values;
for (const [label, list] of [['Source', 'SOURCE_OPTIONS'], ['EQ', 'EQ_OPTIONS']]) {
    const options = JSON.parse(read('components/wuzhi_amp/select.py').match(new RegExp(`^${list} = (\\[.+\\])`, 'm'))[1]);
    assert.deepEqual(optionsOf(label), options);
}
const list = (text) => text.split(', ');
for (const [label, name] of [['Relay pin', 'relay_pins'], ['Button pin', 'button_pins']]) {
    assert.deepEqual(optionsOf(label), list(read('configs/wuzhi-amp-c6-zigbee.yaml').match(new RegExp(`^  ${name}: \\[(.+)\\]`, 'm'))[1]));
}
for (const label of ['Relay on at', 'Button type']) {
    assert.deepEqual(optionsOf(label), list(read('configs/pin-settings.yaml').match(new RegExp(`name: ${label}\n(?:    .+\n)*?    options: \\[(.+)\\]`))[1]));
}

// Pairing: a first read for everything that has a value, and reporting for all but the pin settings.
// The board's binding table has 16 places.
const SETTINGS = ['Relay pin', 'Relay on at', 'Button pin', 'Button type'];
for (const endpoint of device.endpoints) endpoint.calls = [];
await definition.configure(device, new Endpoint(1), definition);
for (const expose of exposes) {
    const {id, cluster} = board.get(expose.label);
    const calls = expose.values?.length === 1 ? [] : SETTINGS.includes(expose.label) ? ['read'] : ['bind', 'report', 'read'];
    assert.deepEqual(device.getEndpoint(id).calls, calls.map((call) => [call, cluster]), expose.label);
}
assert.ok(device.endpoints.flatMap((x) => x.calls).filter(([call]) => call === 'bind').length <= 16);

// A board with an older version, without the pin settings, can still be set up.
device.endpoints = device.endpoints.filter((x) => ![10, 15, 16, 17, 18].includes(x.ID));
await definition.configure(device, new Endpoint(1), definition);

console.log(`Converter OK: ${exposes.length + 1} entities`);
