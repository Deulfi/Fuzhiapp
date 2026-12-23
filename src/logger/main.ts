import { isAuthPass } from '../protocol/auth';
import { BleTransport, bluetoothAvailable, canReconnectSilently, knownDevice, pickDevice, rememberDevice, type ScanFilter, type WriteMode } from '../ble/transport';
import { RcspClient } from '../protocol/client';
import type { Frame } from '../protocol/codec';
import { FLAG_COMMAND, HEADER_LEN, Op, Payload, concat, encodeRaw, tlv } from '../protocol/frame';
import { beepSet, btNameFrame, describeWuzhi, pairingSet, sourceSelect, wuzhiRead, WuzhiCmd } from '../protocol/wuzhi';
import { runHandshake } from '../protocol/handshake';
import { fromHex, hexByte, toHex } from '../protocol/hex';
import {
  FunctionId,
  describeSysInfo,
  describeTargetInfo,
  eqName,
  functionName,
  parseSysInfo,
  parseTargetInfo,
  scanTlvs,
  type Tlv,
} from '../protocol/info';
import { checkOutgoing } from '../protocol/safety';
import { mountIdentityPanel } from '../identity/panel';
import { scrub } from '../identity/identity';
import { applyPush, applySysInfo, applyTargetInfo, wantsAux, type AmpState } from '../app/state';
import { clampTiming, DEFAULT_TIMING, loadTiming, saveTiming, TIMING_LIMITS, type Timing } from '../app/timing';
import { errText, loadJson, saveJson, sleep } from '../util';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const CAP_KEY = 'rcsp-logger.volumeCap';
const CONN_KEY = 'rcsp-logger.connection';

// ---------- state ----------
let transport: BleTransport | null = null;
let client: RcspClient | null = null;
let authed = false;
/** The user's limit for gain and beep volume. The amp's own maximum is only shown: other models may go higher. */
let volumeCap = loadJson<number>(CAP_KEY);
/** What the amp last reported. */
let ampState: AmpState = {};
let t0 = performance.now();
/**
 * sn of the watch poll in flight, or null. Only that poll's own TX/RX/DEC lines are hidden (only
 * changes are logged); anything else sent or received meanwhile is logged as usual.
 */
let quietSn: number | null = null;
/** Raw bytes of the watch poll's own command or reply (GetSysInfo with its sn). */
const isQuietBytes = (b: Uint8Array) =>
  quietSn !== null &&
  b.length >= 9 &&
  b[0] === 0xfe &&
  b[1] === 0xdc &&
  b[2] === 0xba &&
  b[4] === Op.GetSysInfo &&
  (b[3]! & FLAG_COMMAND ? b[7] : b[8]) === quietSn;
const isQuietFrame = (f: Frame) => quietSn !== null && !f.isCommand && f.opcode === Op.GetSysInfo && f.sn === quietSn;
const lines: string[] = [];

// ---------- log ----------
type Kind = 'TX' | 'RX' | 'DEC' | 'PUSH' | 'INFO' | 'ERR' | 'NOTE';
function log(kind: Kind, text: string, sub?: string) {
  const ms = Math.round(performance.now() - t0);
  lines.push(`+${String(ms).padStart(7)}ms  ${kind.padEnd(4)}  ${text}${sub ? `   [${sub}]` : ''}`);
  const li = document.createElement('li');
  li.className = kind;
  li.innerHTML = `<span class="t">+${ms}</span><span class="m">${kind}</span><span class="d"></span>`;
  const d = li.querySelector('.d')!;
  d.textContent = text;
  if (sub) {
    const s = document.createElement('span');
    s.className = 'sub';
    s.textContent = sub;
    d.appendChild(s);
  }
  const ol = $('log');
  const stick = ol.scrollTop + ol.clientHeight >= ol.scrollHeight - 4;
  ol.appendChild(li);
  if (stick) ol.scrollTop = ol.scrollHeight;
}

/** Structural description of raw bytes (used for TX and raw RX lines). */
function describeRaw(b: Uint8Array): string {
  if (b.length === 17 && b[0] === 0x00) return 'auth: challenge';
  if (b.length === 17 && b[0] === 0x01) return 'auth: response';
  if (isAuthPass(b)) return 'auth: pass';
  if (b.length >= HEADER_LEN && b[0] === 0xfe && b[1] === 0xdc && b[2] === 0xba) {
    const flags = b[3]!;
    const len = (b[5]! << 8) | b[6]!;
    const total = HEADER_LEN + len + 1;
    const kind = flags & FLAG_COMMAND ? 'command' : 'response';
    const parts = [kind, `op ${hexByte(b[4]!)}`];
    const params = Math.min(len, b.length - HEADER_LEN); // those in this piece; the rest may follow in the next
    if (kind === 'response' && params >= 2) parts.push(`status ${hexByte(b[7]!)}`, `sn ${hexByte(b[8]!)}`);
    if (kind === 'command' && params >= 1) parts.push(`sn ${hexByte(b[7]!)}`);
    if (b.length < total) parts.push(`(continues: ${b.length}/${total} B)`);
    else if (b.length > total) parts.push(`(+${b.length - total} B after EF)`);
    return parts.join(', ');
  }
  return `${b.length} B (continuation or unframed)`;
}

/** Meaning of a decoded frame's payload, where we know it. */
function describePayload(f: Frame): string {
  try {
    if (f.opcode === Op.GetTargetInfo && !f.isCommand) return describeTargetInfo(parseTargetInfo(f.payload));
    if (f.opcode === Op.GetSysInfo && !f.isCommand) return describeSysInfo(parseSysInfo(f.payload));
    if (f.opcode === Op.SysInfoPush && f.isCommand) return 'SysInfo update: ' + describeSysInfo(parseSysInfo(f.payload));
  } catch (e) {
    return `could not parse: ${errText(e)}`;
  }
  if (f.opcode === Op.Custom) {
    const wuzhi = describeWuzhi(f.payload);
    if (wuzhi) return wuzhi;
  }
  return f.payload.length ? `payload [${toHex(f.payload)}]` : 'empty payload';
}

// ---------- guard ----------
/** Every write passes here: throws on OTA commands, volume above the cap and malformed frames. */
function guard(bytes: Uint8Array) {
  const v = checkOutgoing(bytes, volumeCap);
  if (v.action === 'block') throw new Error(`blocked: ${v.reason}`);
}

// ---------- UI state ----------
let deviceName = '';
function setConn(state: 'disconnected' | 'connecting' | 'connected') {
  $('st-amp').textContent = state === 'connected' ? deviceName || '(no name)' : state === 'connecting' ? 'Connecting…' : 'Not connected';
  $('tile-amp').className = 'tile' + (state === 'connected' ? ' ok' : state === 'connecting' ? ' busy' : '');
  const on = state === 'connected';
  $<HTMLButtonElement>('btn-connect').disabled = state !== 'disconnected';
  // A second connect would build a second transport + client on the same GATT link.
  $<HTMLButtonElement>('btn-reconnect').disabled = state !== 'disconnected';
  $<HTMLButtonElement>('btn-disconnect').disabled = state === 'disconnected';
  $<HTMLButtonElement>('btn-auth').disabled = !on;
  document.querySelectorAll<HTMLButtonElement>('.needs-conn').forEach((b) => (b.disabled = !on));
  if (!on) ampState = {};
  renderStatus();
  renderGain();
}

const SOURCE_TEXT: Record<string, string> = { bluetooth: 'Bluetooth', aux: 'AUX', idle: 'Idle', other: 'Other (Music/USB?)' };

/** Everything that shows what the amp last reported. */
function renderStatus() {
  const s = ampState;
  const src = s.source;
  $('st-source').textContent = src ? SOURCE_TEXT[src]! : '–';
  $('tile-source').className = 'tile wide' + (src ? ` src-${src}` : '');
  $('st-phone').textContent = s.a2dp === undefined ? '–' : s.a2dp ? 'Connected' : 'Not connected';
  $('tile-phone').className = 'tile' + (s.a2dp ? ' ok' : '');
  $('st-aux').textContent = s.auxInserted === undefined ? '–' : s.auxInserted ? 'Plugged in' : 'Not plugged in';
  $('tile-aux').className = 'tile' + (s.auxInserted ? ' ok' : '');
  $('st-gain').textContent = String(s.volume ?? '–');
  $('st-cap').textContent = `cap ${volumeCap ?? 'none'}${s.reportedMax !== undefined ? `, amp max ${s.reportedMax}` : ''}`;
  $('st-eq').textContent = s.eq ? eqName(s.eq.mode) : '–';
  $('last-vol').textContent = String(s.volume ?? '?');
  $('last-eq').textContent = s.eq ? `${eqName(s.eq.mode)}, gains [${s.eq.gains.join(' ')}]` : '?';
  document.querySelectorAll<HTMLButtonElement>('button.src').forEach((b) => b.classList.toggle('active', b.dataset.src === src));
}
function setAuth(state: 'none' | 'running' | 'ok' | 'failed') {
  authed = state === 'ok';
  $('st-auth').textContent = { none: 'not authenticated', running: 'authenticating…', ok: 'authenticated', failed: 'auth failed' }[state];
  if (state === 'failed') $('tile-amp').className = 'tile bad';
}
function renderCap() {
  $<HTMLInputElement>('cap').value = String(volumeCap ?? '');
  renderStatus();
  renderGain();
  updatePreview();
}
function setCap(cap: number | null) {
  volumeCap = cap;
  saveJson(CAP_KEY, cap);
  log('NOTE', cap === null ? 'volume cap cleared (volume writes blocked)' : `volume cap set to ${cap}`);
  renderCap();
}
/** Device filter and name prefixes survive reloads (the amp's name can change via rename). */
function loadConnSettings() {
  const s = loadJson<{ filter?: string; prefixes?: string }>(CONN_KEY);
  if (s?.filter) $<HTMLSelectElement>('filter').value = s.filter;
  if (s?.prefixes) $<HTMLInputElement>('prefixes').value = s.prefixes;
}
function saveConnSettings() {
  saveJson(CONN_KEY, { filter: $<HTMLSelectElement>('filter').value, prefixes: $<HTMLInputElement>('prefixes').value });
}

// ---------- connection ----------
async function connect(known?: BluetoothDevice) {
  if (transport) return log('INFO', 'already connected; disconnect first');
  setConn('connecting');
  try {
    const filter = $<HTMLSelectElement>('filter').value as ScanFilter;
    const prefixes = $<HTMLInputElement>('prefixes').value.split(',').map((s) => s.trim()).filter(Boolean);
    const device = known ?? (await pickDevice(filter, prefixes));
    deviceName = device.name ?? '';
    if (!known) t0 = performance.now();
    log('INFO', `picked "${device.name ?? '(no name)'}"`, `filter=${filter}`);
    const t = new BleTransport(device, {
      onRx: (b) => !isQuietBytes(b) && log('RX', toHex(b), describeRaw(b)),
      onTx: (b, chunks) => !isQuietBytes(b) && log('TX', toHex(b), describeRaw(b) + (chunks > 1 ? `; sent in ${chunks} chunks` : '')),
      onInfo: (m) => log('INFO', m),
      onDisconnect: () => {
        const since = lastGood ? ` ${Math.round(performance.now() - lastGood)} ms after the last good reply` : '';
        log('ERR', `GATT disconnected${watchTimer ? ` while watching,${since}` : ''}`);
        if (watchTimer) void watchReconnect(device);
        lastOnline = null;
        lastSourceSeen = undefined;
        client?.stop();
        client = null;
        transport = null;
        setConn('disconnected');
        setAuth('none');
      },
    });
    t.chunkSize = Math.max(20, Number($<HTMLInputElement>('chunk').value) || 20);
    t.writeMode = $<HTMLSelectElement>('writemode').value as WriteMode;
    t.guard = guard;
    transport = t;
    client = new RcspClient(
      t,
      {
        onFrame: (f, matched, rtt) => {
          if (f.isCommand) return; // pushes are logged by onPush
          if (isQuietFrame(f)) return onReply(f); // watch poll: only changes are logged
          const how = matched ? (rtt !== undefined ? ` (${rtt} ms)` : '') : ' (unmatched)';
          log('DEC', `reply op ${hexByte(f.opcode)} sn ${hexByte(f.sn)} status ${hexByte(f.status!)}${how}`, describePayload(f));
          onReply(f);
        },
        onPush: (f) => {
          log(
            'PUSH',
            `device command op ${hexByte(f.opcode)} sn ${hexByte(f.sn)}${f.expectsResponse ? ', wants reply' : ''}`,
            describePayload(f) + (f.expectsResponse ? (client?.autoAck ? '; acking' : '; NOT acked (option off)') : ''),
          );
          for (const l of pushListeners) l(f.opcode, f.payload);
          const before = ampState;
          ampState = applyPush(ampState, f).state;
          const cableIn = !before.auxInserted && ampState.auxInserted;
          if (f.opcode === Op.SysInfoPush) trackOnline(f.payload);
          trackSource();
          renderStatus();
          if (ampState.source !== before.source || cableIn) void loggerPriority();
        },
        onDiscard: (b) => log('INFO', `discarded ${b.length} B outside frames`, toHex(b)),
        onError: (e) => log('ERR', `ack failed: ${errText(e)}`),
      },
      { autoAck: $<HTMLInputElement>('auto-ack').checked },
    );
    await t.connect();
    setConn('connected');
    rememberDevice(device);
    await handshake();
  } catch (e) {
    log('ERR', errText(e));
    if (!transport?.connected) {
      transport?.disconnect();
      transport = null;
      client?.stop();
      client = null;
      setConn('disconnected');
    }
  }
}

async function handshake() {
  if (!transport || !client) return;
  client.stop(); // raw auth messages must not go through the frame parser
  setAuth('running');
  const answer = $<HTMLInputElement>('answer-dev').checked;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await runHandshake(transport, {
        random16: () => crypto.getRandomValues(new Uint8Array(16)),
        log: (m) => log('INFO', m),
        answerDeviceChallenge: answer,
      });
      setAuth('ok');
      client.start();
      if ($<HTMLInputElement>('auto-run').checked) {
        await request(Op.GetTargetInfo, Payload.targetInfoAll());
        await request(Op.GetSysInfo, Payload.sysInfoPublicAll());
        compareAfterDrop();
      }
      lastGood = performance.now();
      return;
    } catch (e) {
      log('ERR', `handshake attempt ${attempt}/3: ${errText(e)}`);
    }
  }
  setAuth('failed');
  client.start(); // still parse whatever arrives
}

// ---------- commands ----------
/** Request through the client; logs timing. Errors are logged, not thrown. */
async function request(opcode: number, payload: Uint8Array): Promise<Frame | null> {
  if (!client) {
    log('ERR', 'not connected');
    return null;
  }
  if (!authed) log('INFO', 'note: sending before authentication completed');
  try {
    return await client.request(opcode, payload);
  } catch (e) {
    log('ERR', errText(e));
    return null;
  }
}

/** Every distinct address (type 2) and ID string (type 3) TLV seen, to redact them in exports. */
const privateTlvs = new Map<string, Tlv>();

/**
 * The log as text for copy/download. Unless the box is ticked, the Bluetooth address, the
 * serial-like ID string and pairing-code digits are replaced with xx.
 */
function exportText(): string {
  const text = lines.join('\n');
  if ($<HTMLInputElement>('export-private').checked) return text;
  const pin = /(aa 06 (?:03|13) 0[01])((?: [0-9a-f]{2}){4})/g;
  return `${scrub(text, [...privateTlvs.values()]).replace(pin, '$1 xx xx xx xx')}\n(Bluetooth address, ID string and pairing code redacted.)`;
}

// ---------- SDK probes (docs/SDK_EXTRAS.md §2), all read-only ----------
interface Probe {
  name: string;
  opcode: number;
  payload: number[];
}
const PROBES: Probe[] = [
  { name: 'Feature map (02)', opcode: 0x02, payload: [] },
  { name: 'Device MD5 (D4)', opcode: 0xd4, payload: [] },
  { name: 'Low-latency settings (D5)', opcode: 0xd5, payload: [] },
  { name: 'Headset-style settings (C1)', opcode: 0xc1, payload: [0xff, 0xff, 0xff, 0xff] },
  ...[0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x16].map((fn) => ({
    name: `Attributes of function ${hexByte(fn)} (07)`,
    opcode: Op.GetSysInfo,
    payload: [fn, 0xff, 0xff, 0xff, 0xff],
  })),
  { name: 'Device online status (07, attr 2)', opcode: Op.GetSysInfo, payload: [0xff, 0x00, 0x00, 0x00, 0x04] },
  { name: 'EQ preset table (07, attr 0C)', opcode: Op.GetSysInfo, payload: [0xff, 0x00, 0x00, 0x10, 0x00] },
  { name: 'Phone status (07, attr 0F)', opcode: Op.GetSysInfo, payload: [0xff, 0x00, 0x00, 0x80, 0x00] },
  { name: '7-band L/R EQ read (FF 00 01 00 00)', opcode: Op.Custom, payload: [0x00, 0x01, 0x00, 0x00] },
  { name: 'Reverb / limiter state (07, attr 10)', opcode: Op.GetSysInfo, payload: [0xff, 0x00, 0x01, 0x00, 0x00] },
];

/** Send one probe; returns a one-line result for the summary. Errors are caught, never thrown. */
async function runProbe(p: Probe): Promise<string> {
  log('NOTE', `probe: ${p.name}`);
  if (!client) return `${p.name}: not connected`;
  try {
    const f = await client.request(p.opcode, Uint8Array.from(p.payload));
    return `${p.name}: status ${hexByte(f.status!)}, ${f.payload.length ? `${f.payload.length} B: ${toHex(f.payload)}` : 'empty reply'}`;
  } catch (e) {
    return `${p.name}: ${errText(e)}`;
  }
}

function renderProbes() {
  const box = $('probe-buttons');
  const all = document.createElement('button');
  all.textContent = 'Run all';
  all.className = 'needs-conn primary';
  all.disabled = true;
  all.addEventListener('click', async () => {
    all.disabled = true;
    const results: string[] = [];
    for (const p of PROBES) results.push(await runProbe(p));
    log('NOTE', 'probe summary', results.join(' | '));
    all.disabled = !client;
  });
  box.append(all);
  for (const p of PROBES) {
    const b = document.createElement('button');
    b.textContent = p.name;
    b.className = 'needs-conn';
    b.disabled = true;
    b.addEventListener('click', async () => log('NOTE', 'probe result', await runProbe(p)));
    box.append(b);
  }
}

const pushListeners = new Set<(opcode: number, payload: Uint8Array) => void>();

// ---------- AUX priority test (same rule as the app: src/app/state.ts wantsAux) ----------
let priorityLast = 0;
let priorityRecheck: ReturnType<typeof setTimeout> | undefined;

async function loggerPriority(delayed = false) {
  if (!$<HTMLInputElement>('prio-aux').checked || !client) return;
  if (!wantsAux(ampState)) return;
  clearTimeout(priorityRecheck);
  if (!delayed && timing.priorityDelayMs > 0) {
    priorityRecheck = setTimeout(() => void loggerPriority(true), timing.priorityDelayMs);
    return;
  }
  const wait = timing.priorityGapMs - (Date.now() - priorityLast);
  if (wait > 0) {
    priorityRecheck = setTimeout(() => void loggerPriority(true), wait);
    return;
  }
  priorityLast = Date.now();
  log('NOTE', 'AUX priority: switch back to AUX (phone stays connected)');
  await request(Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Aux));
  priorityRecheck = setTimeout(() => void loggerPriority(true), timing.priorityRecheckMs);
}

const TIMING_LABELS: Record<keyof Timing, string> = {
  priorityDelayMs: 'AUX priority: wait before switching back (ms)',
  priorityGapMs: 'AUX priority: minimum time between switches (ms)',
  priorityRecheckMs: 'AUX priority: check again after a switch (ms)',
  priorityMaxPerMinute: 'AUX priority: max switches per minute',
  dropWaitMs: 'After "disconnect phone": wait for AUX (ms)',
  gainStepMs: 'Gain: delay between steps (ms)',
  pollMs: 'App: re-read "phone connected" every (ms)',
};

function renderTiming() {
  const box = $('timing-fields');
  box.replaceChildren();
  for (const k of Object.keys(DEFAULT_TIMING) as (keyof Timing)[]) {
    const label = document.createElement('label');
    label.textContent = `${TIMING_LABELS[k]} (default ${DEFAULT_TIMING[k]})`;
    const input = document.createElement('input');
    input.id = `timing-${k}`;
    input.type = 'number';
    input.min = String(TIMING_LIMITS[k][0]);
    input.max = String(TIMING_LIMITS[k][1]);
    input.value = String(timing[k]);
    label.appendChild(input);
    box.appendChild(label);
  }
}

// ---------- USB / online-device debugging ----------
/** Last raw bytes of public attr 2 (online devices). Bit 4 of byte 0 is the AUX cable [obs]; the rest are unknown. */
let lastOnline: Uint8Array | null = null;
let lastSourceSeen: string | undefined;
let watchTimer: ReturnType<typeof setInterval> | undefined;

const bitList = (b: Uint8Array) => {
  const out: string[] = [];
  b.forEach((v, i) => {
    for (let k = 0; k < 8; k++) if (v & (1 << k)) out.push(`${i}.${k}`);
  });
  return out;
};

/** Log which online bits changed (byte.bit), from any SysInfo reply or push. */
function trackOnline(payload: Uint8Array) {
  let info;
  try {
    info = parseSysInfo(payload);
  } catch {
    return;
  }
  if (info.function === FunctionId.Music) log('NOTE', 'Music function answered', toHex(payload));
  const t = info.pub?.tlvs.find((x) => x.type === 2);
  if (!t) return;
  const now = Uint8Array.from(t.data);
  $('online-bits').textContent = `${toHex(now)}  (set: ${bitList(now).join(' ') || 'none'})`;
  if (lastOnline) {
    const changes: string[] = [];
    for (let i = 0; i < Math.max(now.length, lastOnline.length); i++) {
      const a = lastOnline[i] ?? 0;
      const b = now[i] ?? 0;
      for (let k = 0; k < 8; k++) {
        const m = 1 << k;
        if ((a & m) !== (b & m)) changes.push(`${i}.${k} ${b & m ? 'on' : 'off'}${i === 0 && k === 4 ? ' (AUX cable)' : ''}`);
      }
    }
    if (changes.length) log('NOTE', `online bits changed: ${changes.join(', ')}`, toHex(now));
  } else {
    log('INFO', `online bits: ${bitList(now).join(' ') || 'none'}`, toHex(now));
  }
  lastOnline = now;
}

function trackSource() {
  const s = ampState.source;
  if (s !== undefined && s !== lastSourceSeen) {
    if (lastSourceSeen !== undefined) log('NOTE', `source changed: ${lastSourceSeen} → ${s}`);
    lastSourceSeen = s;
  }
}

let lastGood = 0;
/** What the amp reported just before the link dropped while watching. */
let beforeDrop: { at: number; state: AmpState } | null = null;
let reconnecting = false;

/** Reconnect after a drop while watching, then compare the amp's state before and after. */
async function watchReconnect(device: BluetoothDevice) {
  if (reconnecting) return;
  reconnecting = true;
  beforeDrop = { at: performance.now(), state: { ...ampState } };
  log('INFO', 'watch: reconnecting every 3 s for up to 60 s');
  try {
    const end = performance.now() + 60_000;
    await sleep(2000);
    while (watchTimer && !client && performance.now() < end) {
      await connect(device);
      if (!client) await sleep(3000);
    }
    if (!client) log('ERR', 'watch: could not reconnect within 60 s (amp off or still booting?)');
  } finally {
    reconnecting = false;
  }
}

/** Called after the post-auth reads: log what changed across the drop. */
function compareAfterDrop() {
  if (!beforeDrop) return;
  const a = beforeDrop.state;
  const b = ampState;
  const fmt = (v: unknown) => (v === undefined ? '?' : String(v));
  const secs = ((performance.now() - beforeDrop.at) / 1000).toFixed(1);
  log(
    'NOTE',
    `back after ${secs} s: source ${fmt(a.source)} → ${fmt(b.source)}, phone audio ${fmt(a.a2dp)} → ${fmt(b.a2dp)}, gain ${fmt(a.volume)} → ${fmt(b.volume)}, EQ ${a.eq ? eqName(a.eq.mode) : '?'} → ${b.eq ? eqName(b.eq.mode) : '?'}`,
    'after a real power-on the amp starts on Bluetooth with the phone disconnected; a source still on AUX points to a link drop or partial reset, not a full restart',
  );
  beforeDrop = null;
}

function setWatch(on: boolean) {
  clearInterval(watchTimer);
  watchTimer = undefined;
  if (!on) return;
  watchTimer = setInterval(() => {
    if (!client || !authed || quietSn !== null) return;
    quietSn = client.nextSn; // request() takes this sn synchronously
    client
      .request(Op.GetSysInfo, Uint8Array.of(0xff, 0x00, 0x00, 0x00, 0x44))
      .then(
        () => (lastGood = performance.now()),
        (e) => log('ERR', `watch: ${errText(e)}${lastGood ? ` (last good reply ${Math.round(performance.now() - lastGood)} ms ago)` : ''}`),
      )
      .finally(() => (quietSn = null));
  }, 1000);
}

function onReply(f: Frame) {
  if (f.status !== 0) return;
  const before = ampState;
  try {
    if (f.opcode === Op.GetTargetInfo) {
      for (const t of scanTlvs(f.payload).tlvs) if (t.type === 2 || t.type === 3) privateTlvs.set(`${t.type}:${toHex(t.data)}`, t);
      ampState = applyTargetInfo(ampState, f.payload);
      trackFunctions(before.functions, ampState.functions);
    }
    if (f.opcode === Op.GetSysInfo) {
      trackOnline(f.payload);
      // A reply about one function (SDK probes) doesn't mean that function is the current source.
      if (f.payload[0] === FunctionId.Public) ampState = applySysInfo(ampState, f.payload);
    }
  } catch {
    /* parse errors are already shown in the DEC line */
  }
  trackSource();
  renderStatus();
  // only on a change: the slider must not jump back while it is being dragged
  if (ampState.volume !== before.volume) renderGain();
}

/**
 * The function list from target info: log it once per connection and whenever it changes, and
 * rebuild the extra source buttons only then (every poll repeats the same list).
 */
function trackFunctions(before: number[] | undefined, now: number[] | undefined) {
  if (!now || (before && before.join() === now.join())) return;
  const names = (fns: number[]) => fns.map(functionName).join(', ');
  if (before) log('NOTE', `functions changed: [${names(before)}] → [${names(now)}]`);
  else log('INFO', `functions listed by the amp: [${names(now)}]`);
  renderSources(now);
}

function renderSources(fns: number[]) {
  const box = $('source-other');
  box.replaceChildren();
  for (const fn of fns) {
    // Bluetooth and AUX have their own buttons; source switch is defined for 0–4 (spec §6.5)
    if (fn > 4 || fn === FunctionId.Bluetooth || fn === FunctionId.Aux) continue;
    const b = document.createElement('button');
    b.textContent = `${functionName(fn)} (listed by the amp)`;
    b.className = 'needs-conn';
    b.addEventListener('click', () => writeTest(`switch source to ${functionName(fn)}`, Op.Function, Uint8Array.of(FunctionId.Public, fn)));
    box.appendChild(b);
  }
}

/**
 * Send a Wuzhi `AA … 55` command (opcode 0xFF) without waiting for a response frame: the amp
 * answers these with a pushed 0xFF frame (§12.2), shown as a PUSH line. If a response frame does
 * come, it shows as an unmatched DEC line. Returns false if the send failed.
 */
async function sendWuzhi(payload: Uint8Array): Promise<boolean> {
  if (!client) {
    log('ERR', 'not connected');
    return false;
  }
  if (!authed) log('INFO', 'note: sending before authentication completed');
  try {
    await client.send(Op.Custom, payload);
    return true;
  } catch (e) {
    log('ERR', errText(e));
    return false;
  }
}

async function writeTest(what: string, opcode: number, payload: Uint8Array) {
  log('NOTE', `write test: ${what}`);
  const ok = opcode === Op.Custom ? await sendWuzhi(payload) : !!(await request(opcode, payload));
  if (!ok) return;
  await sleep(500);
  await request(Op.GetSysInfo, Payload.sysInfoPublicAll());
}

// ---------- gain slider ----------
let timing: Timing = loadTiming();
let gainTarget: number | null = null;
let gainRunning = false;

function renderGain() {
  if (gainRunning) return;
  const slider = $<HTMLInputElement>('gain');
  if (ampState.volume !== undefined) slider.value = String(ampState.volume);
  $('gain-val').textContent = ampState.volume === undefined ? '?' : slider.value;
}

/** Slider released: walk toward the target one step at a time. */
async function setGain(target: number) {
  if (volumeCap === null) {
    log('ERR', 'set a volume cap first');
    return renderGain();
  }
  let current = ampState.volume;
  if (current === undefined) {
    log('ERR', 'read the volume first (GetSysInfo)');
    return renderGain();
  }
  if (target > volumeCap) {
    log('INFO', `gain ${target} is above the cap ${volumeCap}; stopping at ${volumeCap}`);
    target = volumeCap;
  }
  if (gainRunning) {
    gainTarget = target; // the running loop picks it up
    return;
  }
  if (target === current) return renderGain();
  gainTarget = target;
  gainRunning = true;
  log('NOTE', `gain run ${current} → ${target}`);
  try {
    while (gainTarget !== null && current !== gainTarget) {
      // From above the cap (gain set elsewhere) straight down to it: the guard blocks every value up there.
      const next: number = current > volumeCap ? volumeCap : current + Math.sign(gainTarget - current);
      const payload = concat(Uint8Array.of(FunctionId.Public), tlv(1, Uint8Array.of(next)));
      if (!(await request(Op.SetSysInfo, payload))) {
        // blocked, timed out or disconnected: stop. The amp may have taken it, so the gain is unknown until the read below.
        ampState = { ...ampState, volume: undefined };
        break;
      }
      current = next;
      ampState = { ...ampState, volume: next };
      $('gain-val').textContent = String(next);
      renderStatus();
      await sleep(timing.gainStepMs);
    }
  } finally {
    gainRunning = false;
    gainTarget = null;
  }
  await request(Op.GetSysInfo, Payload.sysInfoPublicAll());
  renderGain();
}

async function setEqMode() {
  if (!ampState.eq) return log('ERR', 'read the EQ first (GetSysInfo)');
  const mode = Number($<HTMLSelectElement>('eq-mode').value);
  // Mode plus the gains we last read back, unchanged: only the mode byte differs.
  const payload = concat(Uint8Array.of(FunctionId.Public), tlv(4, Uint8Array.of(mode, ...ampState.eq.gains)));
  await writeTest(`EQ → ${eqName(mode)} (gains kept as last read)`, Op.SetSysInfo, payload);
  // obs (E1): after power-on the amp answers every EQ write with Normal until it has played BT audio once.
  if (ampState.eq && ampState.eq.mode !== mode) {
    log('ERR', `amp refused the EQ (answered ${eqName(ampState.eq.mode)}). After power-on, play audio over Bluetooth once; then EQ works on any source.`);
  }
}

// ---------- free send ----------
interface FormFrame {
  raw: boolean;
  bytes: Uint8Array;
  opcode: number;
  payload: Uint8Array;
  expect: boolean;
}

/** Reads the send form. In opcode mode the preview uses the client's next sn. */
function readForm(): FormFrame {
  const data = fromHex($<HTMLInputElement>('send-hex').value);
  if ($<HTMLSelectElement>('send-mode').value === 'raw') return { raw: true, bytes: data, opcode: 0, payload: data, expect: false };
  const opText = $<HTMLInputElement>('send-op').value.trim();
  if (!/^(0x)?[0-9a-f]{1,2}$/i.test(opText)) throw new SyntaxError('opcode must be one hex byte');
  const opcode = parseInt(opText, 16);
  const expect = $<HTMLInputElement>('send-expect').checked;
  const sn = client?.nextSn ?? 0;
  const bytes = encodeRaw(FLAG_COMMAND | (expect ? 0x40 : 0), opcode, Uint8Array.of(sn, ...data));
  return { raw: false, bytes, opcode, payload: data, expect };
}

function updatePreview() {
  const isRaw = $<HTMLSelectElement>('send-mode').value === 'raw';
  document.querySelectorAll<HTMLElement>('.op-only').forEach((e) => (e.hidden = isRaw));
  $('send-label').textContent = isRaw ? 'Bytes (hex, sent exactly as typed)' : 'Payload (hex, after sn)';
  $('next-sn').textContent = String(client?.nextSn ?? 0);
  const out = $('send-verdict');
  try {
    const { bytes } = readForm();
    $('send-preview').textContent = toHex(bytes);
    const v = checkOutgoing(bytes, volumeCap);
    out.textContent = v.action === 'allow' ? 'allowed (read-only)' : `${v.action}: ${v.reason}`;
    out.className = `verdict-${v.action}`;
  } catch (e) {
    $('send-preview').textContent = '—';
    out.textContent = errText(e);
    out.className = 'verdict-block';
  }
}

async function sendForm() {
  let form: FormFrame;
  try {
    form = readForm();
  } catch (e) {
    return log('ERR', errText(e));
  }
  const v = checkOutgoing(form.bytes, volumeCap);
  if (v.action === 'block') return log('ERR', `blocked: ${v.reason}`);
  if (!client || !transport) return log('ERR', 'not connected');
  if (form.raw) {
    try {
      await transport.write(form.bytes);
    } catch (e) {
      log('ERR', errText(e));
    }
  } else if (form.expect) {
    await request(form.opcode, form.payload);
  } else {
    try {
      await client.send(form.opcode, form.payload);
    } catch (e) {
      log('ERR', errText(e));
    }
  }
  updatePreview();
}

// ---------- wiring ----------
function init() {
  if (!bluetoothAvailable()) {
    $('no-bt').hidden = false;
    $<HTMLButtonElement>('btn-connect').disabled = true;
  }
  $('btn-connect').addEventListener('click', () => void connect());
  $('btn-reconnect').addEventListener('click', async () => {
    const d = await knownDevice();
    if (!d)
      return log(
        'ERR',
        canReconnectSilently()
          ? "the remembered amp is not in this browser's allowed list; use Connect once"
          : 'this Chrome cannot reconnect without the chooser. Turn on chrome://flags/#enable-web-bluetooth-new-permissions-backend and restart Chrome',
      );
    void connect(d);
  });
  $('btn-src-bt').addEventListener('click', () => void writeTest('switch source to Bluetooth (0E)', Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Bluetooth)));
  $('btn-src-aux').addEventListener('click', () => void writeTest('switch source to AUX (0E)', Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Aux)));
  $('btn-src-usb').addEventListener('click', () => void writeTest('switch source to Music/USB (0E)', Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Music)));
  $('btn-sel-usb').addEventListener('click', () => void writeTest('USB via vendor source command (AA 02 08 02 55)', Op.Custom, sourceSelect(2)));
  $('btn-usb-read').addEventListener('click', () => void request(Op.GetSysInfo, Uint8Array.of(FunctionId.Music, 0xff, 0xff, 0xff, 0xff)));
  $('btn-online-read').addEventListener('click', () => void request(Op.GetSysInfo, Uint8Array.of(0xff, 0x00, 0x00, 0x00, 0x04)));
  $('usb-watch').addEventListener('change', () => {
    const on = $<HTMLInputElement>('usb-watch').checked;
    log('NOTE', `watch ${on ? 'on' : 'off'}`);
    setWatch(on);
  });
  $('btn-refresh').addEventListener('click', async () => {
    await request(Op.GetTargetInfo, Payload.targetInfoAll());
    await request(Op.GetSysInfo, Payload.sysInfoPublicAll());
  });
  new ResizeObserver(() => document.documentElement.style.setProperty('--hdr', `${$('top').offsetHeight}px`)).observe($('top'));
  $('btn-sel-aux').addEventListener('click', () => void writeTest('AUX via vendor source command (AA 02 08 03 55)', Op.Custom, sourceSelect(3)));
  $('btn-sel-bt').addEventListener('click', () => void writeTest('Bluetooth via vendor source command (AA 02 08 01 55)', Op.Custom, sourceSelect(1)));
  renderTiming();
  renderProbes();
  mountIdentityPanel($('identity'), {
    request,
    sendWuzhi,
    onPush: (cb) => {
      pushListeners.add(cb);
      return () => pushListeners.delete(cb);
    },
  });
  $('btn-timing-save').addEventListener('click', () => {
    const raw: Partial<Record<keyof Timing, unknown>> = {};
    for (const k of Object.keys(DEFAULT_TIMING) as (keyof Timing)[]) raw[k] = $<HTMLInputElement>(`timing-${k}`).value;
    timing = clampTiming(raw);
    saveTiming(timing);
    renderTiming();
    log('NOTE', `timing saved: ${JSON.stringify(timing)}`);
  });
  $('btn-timing-reset').addEventListener('click', () => {
    timing = { ...DEFAULT_TIMING };
    saveTiming(timing);
    renderTiming();
    log('NOTE', 'timing reset to defaults');
  });
  $('prio-aux').addEventListener('change', () => {
    log('NOTE', `AUX priority test ${$<HTMLInputElement>('prio-aux').checked ? 'on' : 'off'}`);
    void loggerPriority();
  });
  $('btn-pin').addEventListener('click', () => {
    try {
      const on = $<HTMLInputElement>('pin-on').checked;
      void writeTest(`pairing code ${on ? 'on' : 'off'} (code not logged here)`, Op.Custom, pairingSet(on, $<HTMLInputElement>('pin-code').value.trim()));
    } catch (e) {
      log('ERR', errText(e));
    }
  });
  $('btn-disconnect').addEventListener('click', () => transport?.disconnect());
  $('btn-auth').addEventListener('click', handshake);
  $('auto-ack').addEventListener('change', () => {
    if (client) client.autoAck = $<HTMLInputElement>('auto-ack').checked;
  });
  document.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) =>
    b.addEventListener('click', () => {
      const c = b.dataset.cmd;
      if (c === 'targetinfo') void request(Op.GetTargetInfo, Payload.targetInfoAll());
      if (c === 'sysinfo') void request(Op.GetSysInfo, Payload.sysInfoPublicAll());
      if (c === 'dspinfo') void request(Op.Custom, Payload.dspReadInfo());
    }),
  );
  $('gain').addEventListener('input', () => {
    if (!gainRunning) $('gain-val').textContent = $<HTMLInputElement>('gain').value;
  });
  $('gain').addEventListener('change', () => void setGain(Number($<HTMLInputElement>('gain').value)));
  $('btn-rename').addEventListener('click', () => {
    const name = $<HTMLInputElement>('bt-name').value.trim();
    try {
      void writeTest(`rename Bluetooth to "${name}"`, Op.Custom, btNameFrame(name));
    } catch (e) {
      log('ERR', errText(e));
    }
  });
  loadConnSettings();
  for (const id of ['filter', 'prefixes']) $(id).addEventListener('change', saveConnSettings);
  $('btn-reboot').addEventListener('click', () => void writeTest('reboot (opcode E7 00)', Op.Reboot, Uint8Array.of(0)));
  $('btn-power-off').addEventListener('click', () => void writeTest('power off / standby (AA 01 04 55)', Op.Custom, wuzhiRead(WuzhiCmd.SleepOrOff)));
  $('btn-eq-mode').addEventListener('click', () => void setEqMode());
  document.querySelectorAll<HTMLButtonElement>('[data-wuzhi]').forEach((b) =>
    b.addEventListener('click', () => void sendWuzhi(wuzhiRead(parseInt(b.dataset.wuzhi!, 16)))),
  );
  $('btn-beep').addEventListener('click', () => {
    const vol = Number($<HTMLInputElement>('beep-vol').value);
    try {
      const on = $<HTMLInputElement>('beep-on').checked;
      void writeTest(`beep ${on ? 'on' : 'off'}, volume ${vol}`, Op.Custom, beepSet(on, vol));
    } catch (e) {
      log('ERR', errText(e));
    }
  });
  $('btn-disc-classic').addEventListener('click', async () => {
    await writeTest('disconnect classic BT (opcode 06)', Op.DisconnectClassic, new Uint8Array());
    // the phone tile comes from GetTargetInfo; read it again once the link has had time to drop
    await sleep(timing.dropWaitMs);
    if (client) await request(Op.GetTargetInfo, Payload.targetInfoAll());
  });
  for (const id of ['send-mode', 'send-op', 'send-hex', 'send-expect']) {
    $(id).addEventListener('input', updatePreview);
  }
  $('btn-send').addEventListener('click', () => void sendForm());
  $('btn-cap').addEventListener('click', () => {
    const v = $<HTMLInputElement>('cap').valueAsNumber; // NaN when empty
    if (!Number.isInteger(v) || v < 0 || v > 255) return log('ERR', 'cap must be an integer 0–255');
    setCap(v);
  });
  $('btn-cap-clear').addEventListener('click', () => setCap(null));
  const addNote = () => {
    const i = $<HTMLInputElement>('note');
    if (i.value.trim()) log('NOTE', i.value.trim());
    i.value = '';
  };
  $('btn-note').addEventListener('click', addNote);
  $('note').addEventListener('keydown', (e) => e.key === 'Enter' && addNote());
  $('btn-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(exportText());
      log('INFO', `copied ${lines.length} lines`);
    } catch (e) {
      log('ERR', `copy failed: ${errText(e)}`);
    }
  });
  $('btn-download').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([exportText() + '\n'], { type: 'text/plain' }));
    a.download = `rcsp-log-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('btn-clear').addEventListener('click', () => {
    lines.length = 0;
    $('log').replaceChildren();
    t0 = performance.now();
  });
  setConn('disconnected');
  setAuth('none');
  renderCap();
}

init();
