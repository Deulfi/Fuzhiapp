/**
 * Device identity report: the fields an amp reports about itself (docs/DEVICE_ID_AND_FIRMWARE.md),
 * as table rows and as text. Whatever identifies one physical amp can be redacted.
 */
import { hexByte, toAscii, toHex } from '../protocol/hex';
import type { Tlv } from '../protocol/info';
import type { ModelReply } from '../protocol/wuzhi';

export interface IdentityReport {
  /** raw GetTargetInfo response frame */
  targetInfoFrame: Uint8Array | null;
  tlvs: Tlv[];
  /** set when the target-info payload could not be fully parsed */
  tlvError?: string;
  /** raw model-query reply, `AA len 01 … 55` */
  modelFrame: Uint8Array | null;
  model: ModelReply | null;
}

/** Types that get a "not reported" row when missing. */
const WANTED_TYPES = [3, 5, 6, 7, 10, 11, 12];

const TYPE_NAMES: Record<number, string> = {
  0: 'protocol version',
  1: 'power / volume',
  2: 'EDR address + status',
  3: 'platform',
  4: 'function mask',
  5: 'firmware version',
  6: 'SDK type',
  7: 'bootloader version',
  8: 'OTA backup flags',
  9: 'upgrade flags',
  10: 'VID / PID',
  11: 'auth key',
  12: 'project code',
  13: 'MTU',
};

/** SDK chip-flag table (DEVICE_ID_AND_FIRMWARE.md §2.1) [D]. What the SDK table says, not a confirmed chip. */
const SDK_TYPES: Record<number, string> = {
  0: 'AC692x, AI soundbox',
  1: 'AC692x, standard soundbox',
  2: 'AC693x, TWS headset',
  3: 'AC695x, charging case',
  4: 'AC697x, TWS headset',
  5: 'AC696x, soundbox',
  6: 'AC696x, TWS soundbox',
  7: 'AC695x, sound card',
  8: 'AC695x, watch',
};

const JIELI_VID = '05d6';

/** toAscii, but '' when nothing is printable. */
const ascii = (b: Uint8Array) => (b.some((x) => x >= 0x20 && x <= 0x7e) ? toAscii(b) : '');

/** Short meaning of a TLV, where one is known. */
export function describeTlv(t: Tlv): string {
  const d = t.data;
  const hex16 = (o: number) => toHex(d.subarray(o, o + 2), '');
  switch (t.type) {
    case 0:
      return d.length ? `protocol version ${d[0]! >> 4}.${d[0]! & 0x0f}` : 'protocol version';
    case 5:
      return d.length >= 2 ? `firmware version, code 0x${hex16(0)}${d.length > 2 ? `, name "${ascii(d.subarray(2))}"` : ''}` : 'firmware version';
    case 6:
      return d.length ? `SDK type ${d[0]}${SDK_TYPES[d[0]!] ? ` (SDK table: ${SDK_TYPES[d[0]!]}; a hint, not a confirmed chip)` : ' (not in the SDK table)'}` : 'SDK type';
    case 7:
      return d.length === 2 && !ascii(d).match(/^[ -~]{2}$/) ? `bootloader version, 2 bytes ${toHex(d)}` : `bootloader version "${ascii(d)}"`;
    case 10:
      return d.length >= 4 ? `VID 0x${hex16(0)}${hex16(0) === JIELI_VID ? ' (Jieli)' : ''}, PID 0x${hex16(2)}` : 'VID / PID';
    default:
      return TYPE_NAMES[t.type] ?? 'unknown type';
  }
}

export interface Row {
  type: number;
  name: string;
  hex: string;
  ascii: string;
  meaning: string;
  reported: boolean;
}

/** One row per TLV found, plus "not reported" rows for wanted types that were missing. Sorted by type. */
export function rows(tlvs: Tlv[]): Row[] {
  const out: Row[] = tlvs.map((t) => ({
    type: t.type,
    name: TYPE_NAMES[t.type] ?? 'unknown',
    hex: t.data.length ? toHex(t.data) : '(empty)',
    ascii: ascii(t.data),
    meaning: describeTlv(t),
    reported: true,
  }));
  for (const w of WANTED_TYPES) {
    if (!tlvs.some((t) => t.type === w)) out.push({ type: w, name: TYPE_NAMES[w]!, hex: '', ascii: '', meaning: 'not reported', reported: false });
  }
  return out.sort((a, b) => a.type - b.type);
}

/** Start of a line with received bytes in the logger's log. */
const RX_LINE = '\\+ *\\d+ms +RX +';
/**
 * What can stand between two bytes: a space or, if the amp split a message, the break between one RX line
 * of a log and the next one. Other lines (a sent frame, a note) may stand between those two; 50 is plenty,
 * and without a limit a long log can take seconds.
 */
const BYTE_GAP = `( |(?: {3}\\[.*)?\\n(?:(?!${RX_LINE}).*\\n){0,50}${RX_LINE})`;

/**
 * Replace what identifies one physical amp in `text`, as hex and as ASCII: the Bluetooth address
 * (type 2) and the serial-like part of the ID string (type 3).
 */
export function scrub(text: string, tlvs: Tlv[]): string {
  let s = text;
  for (const t of tlvs) {
    const secret = t.type === 2 && t.data.length >= 6 ? t.data.subarray(0, 6) : t.type === 3 ? t.data.subarray(6) : null;
    if (!secret?.length) continue;
    const bytes = Array.from(secret, hexByte);
    const hex = new RegExp(bytes.join(BYTE_GAP), 'g');
    s = s.replace(hex, (_, ...gaps: string[]) => 'xx' + gaps.slice(0, secret.length - 1).map((g) => `${g}xx`).join(''));
    // If the rest got lost, or another message came in between, a piece is left on its own. One or two bytes tell nothing.
    for (let n = bytes.length - 1; n >= 3; n--) {
      for (let i = 0; i + n <= bytes.length; i++) s = s.replaceAll(bytes.slice(i, i + n).join(' '), Array(n).fill('xx').join(' '));
    }
    const a = ascii(secret);
    if (a.length >= 4) s = s.split(a).join('x'.repeat(a.length));
  }
  return s;
}

/** Plain-text report. Private fields are redacted unless `includePrivate`. */
export function reportText(r: IdentityReport, includePrivate = false): string {
  const text = reportTextRaw(r);
  return includePrivate ? text : `${scrub(text, r.tlvs)}\n\n(Bluetooth address and serial-like ID redacted.)`;
}

function reportTextRaw(r: IdentityReport): string {
  const lines: string[] = ['Device identity report', ''];
  lines.push('GetTargetInfo TLVs:');
  if (!r.targetInfoFrame) lines.push('  no GetTargetInfo reply');
  for (const row of rows(r.tlvs)) {
    if (!row.reported) {
      lines.push(`type ${row.type}: not reported (${row.name})`);
      continue;
    }
    const asc = row.ascii ? ` "${row.ascii}"` : '';
    lines.push(`type ${row.type}: ${row.hex}${asc} (${row.meaning})`);
  }
  if (r.tlvError) lines.push(`parse note: ${r.tlvError}`);
  lines.push('', 'Model query (AA 01 01 55 in opcode 0xFF):');
  if (r.model) {
    lines.push(`product code "${r.model.productCode}"`, `field 2 "${r.model.field2}"`, `field 3 "${r.model.field3}"`, `6 raw bytes: ${r.model.raw6}`);
  } else {
    lines.push(r.modelFrame ? 'reply not in the expected layout' : 'no reply');
  }
  lines.push('', 'Raw frames:');
  lines.push(`GetTargetInfo response: ${r.targetInfoFrame ? toHex(r.targetInfoFrame) : '(none)'}`);
  lines.push(`Model query reply: ${r.modelFrame ? toHex(r.modelFrame) : '(none)'}`);
  return lines.join('\n');
}
