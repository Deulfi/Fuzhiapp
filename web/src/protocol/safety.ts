/**
 * Outgoing-bytes guard. Every byte sent to the amp goes through `checkOutgoing`.
 *
 * - block: gain, product volume or beep volume above the cap (or with no cap set), OTA opcodes (risk of bricking),
 *   and anything that isn't an auth message or complete, well-formed frames, so a frame can't be
 *   smuggled past the guard in pieces.
 * - allow: auth messages, bare acks and the known read-only commands.
 * - write: everything else. It is sent; `reason` says what it changes, for the logger's preview.
 */
import { isAuthPass } from './auth';
import { FLAG_COMMAND, Op, splitExactFrames, type RawFrame } from './frame';
import { hexByte } from './hex';
import { FunctionId, scanTlvs } from './info';
import { splitWuzhi, WUZHI_READS, WuzhiCmd } from './wuzhi';

export type Verdict =
  | { action: 'allow' }
  | { action: 'write'; reason: string }
  | { action: 'block'; reason: string };

const ALLOW: Verdict = { action: 'allow' };
const rank = { allow: 0, write: 1, block: 2 } as const;

const VOLUME_ATTR = 0x01;

function isAuthMessage(b: Uint8Array): boolean {
  return (b.length === 17 && (b[0] === 0x00 || b[0] === 0x01)) || isAuthPass(b);
}

export function checkOutgoing(bytes: Uint8Array, volumeCap: number | null): Verdict {
  if (bytes.length === 0) return { action: 'block', reason: 'nothing to send' };
  if (isAuthMessage(bytes)) return ALLOW;
  const frames = splitExactFrames(bytes);
  if (!frames) {
    return { action: 'block', reason: 'raw sends must be one or more complete FE DC BA … EF frames (or an auth message)' };
  }
  let worst: Verdict = ALLOW;
  for (const f of frames) {
    const v = checkFrame(f, volumeCap);
    if (rank[v.action] > rank[worst.action]) worst = v;
  }
  return worst;
}

function checkFrame(f: RawFrame, cap: number | null): Verdict {
  const op = f.opcode;
  if (op === Op.Reboot && (f.flags & FLAG_COMMAND) !== 0 && f.params.length === 2 && f.params[1] === 0) {
    return { action: 'write', reason: 'reboot the amp (opcode 0xE7 00)' };
  }
  if (op >= 0xe1 && op <= 0xe8) return { action: 'block', reason: `opcode 0x${hexByte(op)} is OTA (firmware update)` };
  if ((f.flags & FLAG_COMMAND) === 0) {
    // A bare ack [status 0][sn] carries no settings: allowed (used to answer device pushes).
    if (f.params.length === 2 && f.params[0] === 0) return ALLOW;
    return { action: 'write', reason: 'this is a response frame with a payload (host → device reply)' };
  }

  // params[0] is sn for host commands
  const payload = f.params.subarray(1);
  if (op === Op.GetTargetInfo || op === Op.GetSysInfo) return ALLOW;
  if (op === Op.Custom) return checkCustom(payload, cap);
  if (op === Op.DisconnectClassic) return { action: 'write', reason: "disconnect the phone's Bluetooth audio (opcode 0x06)" };
  if (op === Op.SetSysInfo) return checkSetSysInfo(payload, cap);
  return { action: 'write', reason: `opcode 0x${hexByte(op)} may change device state` };
}

/** Why a gain or volume must not be sent, or null if it is within the cap. */
function capProblem(what: string, vol: number, cap: number | null): string | null {
  if (cap === null) return `${what} ${vol}: no volume cap set`;
  return vol > cap ? `${what} ${vol} is above the cap ${cap}` : null;
}

/** Wuzhi `AA len cmd data 55` frames inside opcode 0xFF (docs/PROTOCOL.md §7, §12.2). */
function checkCustom(payload: Uint8Array, cap: number | null): Verdict {
  // 7-band L/R EQ read (SDK_EXTRAS.md §7); its Set form has another length and gets the 'write' below.
  if (payload.length === 4 && payload[0] === 0x00 && payload[1] === 0x01 && payload[2] === 0x00 && payload[3] === 0x00) return ALLOW;
  const w = splitWuzhi(payload);
  if (!w) return { action: 'write', reason: 'custom opcode 0xFF with an unknown payload' };
  if (w.data.length === 0 && WUZHI_READS.includes(w.cmd)) return ALLOW;
  switch (w.cmd) {
    case WuzhiCmd.BeepSet: {
      // Beep volume uses the same 0–30 scale and plays at once (OPEN_QUESTIONS A6), so it gets the same cap.
      if (w.data.length !== 2) return { action: 'block', reason: 'beep setting with unexpected length' };
      const vol = w.data[1]!;
      const problem = capProblem('beep volume', vol, cap);
      if (problem) return { action: 'block', reason: problem };
      return { action: 'write', reason: `set beep ${w.data[0] ? 'on' : 'off'}, volume ${vol} (cap ${cap})` };
    }
    case WuzhiCmd.VolumeSet: {
      if (w.data.length !== 1) return { action: 'block', reason: 'product volume with unexpected length' };
      const vol = w.data[0]!;
      const problem = capProblem('product volume', vol, cap);
      if (problem) return { action: 'block', reason: problem };
      return { action: 'write', reason: `set product volume to ${vol} (cap ${cap})` };
    }
    case WuzhiCmd.SleepOrOff:
      return { action: 'write', reason: 'standby: the amp stops switching sources until it is power-cycled' };
    case WuzhiCmd.PairingSet:
      return { action: 'write', reason: 'change the Bluetooth pairing code (phones may need the code to pair afterwards)' };
    case WuzhiCmd.BtName:
      return { action: 'write', reason: "rename the amp's Bluetooth name" };
    case WuzhiCmd.Tws:
      return { action: 'write', reason: 'TWS button: meaning unknown [I]' };
  }
  return { action: 'write', reason: `Wuzhi cmd 0x${hexByte(w.cmd)} may change device state` };
}

function checkSetSysInfo(payload: Uint8Array, cap: number | null): Verdict {
  if (payload.length < 1) return { action: 'block', reason: 'SetSysInfo without function byte' };
  const fn = payload[0]!;
  if (fn !== FunctionId.Public) return { action: 'write', reason: `SetSysInfo for function 0x${hexByte(fn)}` };
  const { tlvs, error } = scanTlvs(payload.subarray(1));
  if (error) return { action: 'block', reason: 'SetSysInfo TLVs are malformed (could hide a volume write)' };
  const changes: string[] = [];
  for (const { type, data } of tlvs) {
    if (type !== VOLUME_ATTR) {
      changes.push(`set public attr 0x${hexByte(type)}`);
      continue;
    }
    if (data.length !== 1) return { action: 'block', reason: 'volume TLV with unexpected length' };
    const vol = data[0]!;
    const problem = capProblem('volume', vol, cap);
    if (problem) return { action: 'block', reason: problem };
    changes.push(`set volume to ${vol} (cap ${cap})`);
  }
  return { action: 'write', reason: changes.join(', ') || 'empty SetSysInfo' };
}
